#!/usr/bin/env node
// `batcave import` on Windows: the saved passwords come from the file the owner exports from Chrome (chrome://password-manager/settings,
// Export passwords: columns name,url,username,password,note). Never from Chrome's own files: on Windows Chrome seals its
// passwords with app-bound encryption, and Batcave doesn't get past that (no reading Login Data, no debugging protocol, no DPAPI).
// The sites are sorted by the same rules as on a Mac (cli/sites.mjs), and what goes in is the same stream the Mac's
// import-chrome.mjs makes, so the rest of the path is shared: JSON lines { origin, username, secret } into `batcave-admin import`.
//   node cli/import-csv.mjs list <file> [--all]      where each site goes, one a line ("in " or "out"); never a password
//   node cli/import-csv.mjs summary <file>           the groups and their counts, as JSON (as cli/sites.mjs --summary)
//   node cli/import-csv.mjs export <file> [--all]    JSON lines with the passwords, to stdout, which must be a pipe
//   node cli/import-csv.mjs wipe <file>              overwrites the file and deletes it (after an import that worked)
// The file holds every password in plain text: nothing here prints, logs or passes one on a command line; the passwords
// leave only down the pipe of export. Counts and site addresses go to stderr or stdout, nothing else.
import { closeSync, fstatSync, fsyncSync, openSync, readFileSync, rmSync, statSync, writeSync } from 'node:fs';
import { randomFillSync } from 'node:crypto';
import { isatty } from 'node:tty';
import { pathToFileURL } from 'node:url';
import { GROUP_INFO, goesIn, groupOf, pick } from './sites.mjs';

export const HEADER = ['name', 'url', 'username', 'password', 'note'];
export const EXPORT_HOW = 'In Chrome open chrome://password-manager/settings, press Export passwords and save the file. Then run: batcave import <that file>';
const MAX_BYTES = 64 << 20;   // a Chrome export with tens of thousands of logins is a few MB

// RFC 4180, as Chrome writes it: fields split by commas, a field in double quotes may hold commas, line breaks and "" for
// a quote; lines end in \n or \r\n; a byte order mark at the start is dropped. Returns an array of rows (arrays of strings).
export function parseCsv(text) {
  if (text.charCodeAt(0) === 0xfeff) text = text.slice(1);
  const rows = []; let row = [], field = '', quoted = false, i = 0, was = false;   // was: this field began with a quote
  const end = () => { row.push(field); field = ''; was = false; };
  while (i < text.length) {
    const c = text[i];
    if (quoted) {
      if (c === '"') { if (text[i + 1] === '"') { field += '"'; i += 2; continue; } quoted = false; i++; continue; }
      field += c; i++; continue;
    }
    if (c === '"' && !field && !was) { quoted = was = true; i++; continue; }
    if (c === ',') { end(); i++; continue; }
    if (c === '\r' && text[i + 1] === '\n') { i++; continue; }
    if (c === '\n') { end(); rows.push(row); row = []; i++; continue; }
    field += c; i++;
  }
  if (quoted) throw new Error('the file ends inside a quoted field, so it is cut short or not a Chrome export');
  if (field || was || row.length) { end(); rows.push(row); }
  return rows;
}

// A site address Batcave can type on: the url's origin, http(s) only (android:// apps and the like are left out).
const originOf = url => { try { const u = new URL(url); return /^https?:$/.test(u.protocol) && u.hostname ? { origin: u.origin, path: u.pathname } : null; } catch { return null; } };

// Reads the export: { logins: [{ origin, path, user, secret }], skipped }. Refuses a file that isn't Chrome's export, without
// saying what is in it (its first line could be someone's password).
export function readExport(file) {
  let st; try { st = statSync(file); } catch { throw new Error(`there is no file at ${file}`); }
  if (!st.isFile()) throw new Error(`${file} is not a file`);
  if (st.size > MAX_BYTES) throw new Error(`${file} is too big to be a Chrome passwords export`);
  const text = readFileSync(file, 'utf8');
  let rows; try { rows = parseCsv(text); } catch (e) { throw new Error(`${file} can't be read: ${e.message}`); }
  const head = (rows.shift() || []).map(h => h.trim().toLowerCase());
  const ok = head.length >= 4 && head.length <= HEADER.length && head.every((h, i) => h === HEADER[i]);
  if (!ok) throw new Error(`${file} is not a passwords file exported from Chrome: its first line must be ${HEADER.join(',')}. Nothing was read from it. ${EXPORT_HOW}`);
  const logins = []; let skipped = 0;
  for (const r of rows) {
    if (r.length === 1 && r[0] === '') continue;   // a blank line
    const at = r.length >= 4 && originOf(r[1]);
    if (!at || !r[3]) { skipped++; continue; }
    logins.push({ ...at, user: r[2], secret: r[3] });
  }
  return { logins, skipped };
}

// The sites, as cli/sites.mjs sites() gives them for Chrome's own files: { origin, group, usernames, used }.
export function sitesOf(logins) {
  const out = new Map();
  for (const l of logins) {
    const s = out.get(l.origin) || { origin: l.origin, group: groupOf(l.origin, l.path), usernames: new Set(), used: 0 };
    if (l.user) s.usernames.add(l.user); out.set(l.origin, s);
  }
  return [...out.values()];
}

export function summaryOf(logins) {
  const groups = {};
  for (const s of sitesOf(logins)) {
    const g = groups[s.group] || (groups[s.group] = { ...GROUP_INFO[s.group], sites: 0, logins: 0 });
    g.sites++; g.logins += s.usernames.size;
  }
  return groups;
}

// Which logins go in: the Mac's own pick(), with the password itself in the place of Chrome's encrypted value. So the
// same rules hold: by default a password also saved for a site that stays out stays out everywhere.
export function selected(logins, all = false) {
  const keep = new Set(sitesOf(logins).filter(s => goesIn(s.group, all)).map(s => s.origin));
  const { logins: out, held } = pick(logins.map(l => ({ origin: l.origin, user: l.user, blob: l.secret })), keep, all);
  return { logins: out.map(({ origin, username, blob }) => ({ origin, username, secret: blob })), sites: keep.size, held };
}

// Overwrites the file with random bytes, to disk, then deletes it. On an SSD the old blocks may survive the overwrite
// until the drive reuses them: what is certain is that no program can open the file any more.
export function wipe(file) {
  const size = statSync(file).size, fd = openSync(file, 'r+'), buf = Buffer.alloc(Math.min(size, 1 << 20) || 1);
  try { for (let at = 0; at < size; at += buf.length) { randomFillSync(buf); writeSync(fd, buf, 0, Math.min(buf.length, size - at), at); } fsyncSync(fd); }
  finally { closeSync(fd); }
  rmSync(file);
}

// `batcave import <file> [--list | --all] [--yes]` on Windows, as the owner sees it: as cli/setup.mjs importFlow on a Mac, with
// the export in the place of Chrome's own files. run(args) is the owner command (elevated): it must run
// `import-csv.mjs export <file> [--all]` piped into `batcave-admin import`, and return 0 only if both worked. Then the file
// is overwritten and deleted here, as the owner, and the owner is told.
export async function importFlow({ file, list = false, all = false, yes = false, run, ask = null }) {
  const { Ask, line, watching, DIM, BOLD } = await import('./ui.mjs');
  const { groupRows } = await import('./setup.mjs');
  const plural = (n, one) => `${n} ${n === 1 ? one : one + 's'}`;
  if (!file) { console.log(`Batcave brings in your Chrome passwords from a file you export from Chrome.\n${EXPORT_HOW}\nThe file holds every password in plain text: Batcave deletes it after the import.`); return 1; }
  let ex; try { ex = readExport(file); } catch (e) { console.error('batcave: ' + e.message); return 1; }
  const groups = summaryOf(ex.logins);
  if (!Object.keys(groups).length) { console.log(`No saved passwords for websites in ${file}.`); return 0; }
  if (list) {
    for (const s of sitesOf(ex.logins).sort((a, b) => a.group.localeCompare(b.group) || a.origin.localeCompare(b.origin)))
      console.log(`${goesIn(s.group, all) ? 'in ' : 'out'}  ${s.origin}  (${GROUP_INFO[s.group].name})`);
    return 0;
  }
  const asks = 'Windows asks once: Windows Hello or your password';
  const go = async (rows, question, choices, again) => {
    if (yes) return true;
    let q = ask; const own = !q && watching(); if (!q && own) q = new Ask();
    if (!q) { for (const r of rows) line(r); console.log(`Run ${again} --yes to bring them in now.`); return false; }
    try { q.say(rows); return (await q.choose(question, choices)) === 0; } finally { if (own) q.close(); }
  };
  const quoted = /[\s"]/.test(file) ? `"${file}"` : file;
  let yesNow;
  if (all) {
    const n = selected(ex.logins, true);
    if (!n.logins.length) { console.log('No saved passwords on secure (https) sites in that file.'); return 0; }
    yesNow = await go([[['  Bringing in every saved Chrome password: ', BOLD], [`${plural(n.logins.length, 'login')} from ${plural(n.sites, 'site')}`, ''], [', banks, email, Microsoft, Google and social included.', DIM]],
      [['  Agents still never see a password; Batcave types each one only on its own site.', DIM]],
      [['  Nothing is held back, so a password planted in the file under another site comes in too. batcave add skips that risk.', DIM]]],
    'Bring in everything?', [['Yes, bring in everything', asks], ['Not now', 'batcave import <file> --all any time']], `batcave import ${quoted} --all`);
  } else {
    const everyday = groups.everyday || { sites: 0, logins: 0 };
    if (!everyday.sites) { console.log('Every site in that file is a kind that stays out. Add one with batcave add.'); return 0; }
    yesNow = await go([[['  Your saved Chrome passwords, sorted', BOLD]], [], ...groupRows(groups), [],
      [['  Risky kinds stay out. batcave import <file> --list shows every site,', DIM]], [['  and batcave add puts one in by hand.', DIM]], []],
    `Bring in ${plural(everyday.logins, 'login')} from ${plural(everyday.sites, 'everyday site')}?`, [['Yes, bring them in', asks], ['Not now', 'batcave import <file> any time']], `batcave import ${quoted}`);
  }
  if (!yesNow) return 0;
  const code = await run(['import', file, ...(all ? ['--all'] : [])]);
  if (code !== 0) { console.error(`batcave: the import did not finish, so ${file} is kept. It holds your passwords in plain text: try again, or delete it yourself.`); return code || 1; }
  try { wipe(file); console.log(`The exported file ${file} was overwritten and deleted: it held your passwords in plain text. Your passwords stay in Chrome too.`); return 0; }
  catch (e) { console.error(`batcave: could not delete ${file} (${e.code || e.message}). Delete it yourself now: it holds your passwords in plain text.`); return 1; }
}

// stdout must be a pipe (into batcave-admin import): never a terminal or a file. Windows' fstat calls a pipe 0x1000.
function isPipe(fd) { if (isatty(fd)) return false; const st = fstatSync(fd); return st.isFIFO() || st.isSocket() || (process.platform === 'win32' && (st.mode & 0xf000) === 0x1000); }

function main(argv) {
  const [mode, file] = argv, all = argv.includes('--all');
  const say = t => process.stderr.write('batcave: ' + t + '\n');
  if (!['list', 'summary', 'export', 'wipe'].includes(mode) || !file || file.startsWith('--')) { say('usage: import-csv.mjs list|summary|export|wipe <file> [--all]'); return 2; }
  if (mode === 'wipe') {
    try { wipe(file); } catch (e) { say(`could not delete ${file} (${e.code || e.message}). Delete it yourself: it holds your passwords in plain text.`); return 1; }
    process.stdout.write(`The exported file ${file} was overwritten and deleted.\n`); return 0;
  }
  if (mode === 'export' && !isPipe(1)) { say('the passwords go only into a pipe to batcave-admin import, never a terminal or a file'); return 1; }
  let ex; try { ex = readExport(file); } catch (e) { say(e.message); return 1; }
  if (mode === 'summary') { process.stdout.write(JSON.stringify(summaryOf(ex.logins)) + '\n'); return 0; }
  if (mode === 'list') {
    for (const s of sitesOf(ex.logins).sort((a, b) => a.group.localeCompare(b.group) || a.origin.localeCompare(b.origin)))
      process.stdout.write(`${goesIn(s.group, all) ? 'in ' : 'out'}  ${s.origin}  (${GROUP_INFO[s.group].name})\n`);
    return 0;
  }
  const { logins, sites, held } = selected(ex.logins, all);
  for (const l of logins) process.stdout.write(JSON.stringify(l) + '\n');
  process.stderr.write(`${logins.length} saved login${logins.length === 1 ? '' : 's'} selected from ${sites} site${sites === 1 ? '' : 's'}` + (held ? `; ${held} left out because the same password is saved for a site that stays out (give each site its own password, or add it with batcave add)` : '') + (ex.skipped ? `; ${ex.skipped} rows with no web address or no password skipped` : '') + '\n');
  return 0;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const code = main(process.argv.slice(2));
  process.stdout.write('', () => process.exit(code));   // a pipe: wait until it is all out
}
