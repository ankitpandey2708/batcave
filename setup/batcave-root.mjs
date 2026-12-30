#!/usr/bin/env node
// Batcave's owner commands on Windows, run as administrator: the Windows side of setup/batcave-root.sh. `batcave add | how |
// 2fa | codes | share | browser | docs | items | categories | frames | import | list | remove | unlock | update | updates on|off | repair | uninstall`
// start it through Windows' administrator prompt (cli/owner-win.mjs), and then, where the PC has Windows Hello, it asks
// for the owner's face, finger or PIN before anything else (setup/hello-win.mjs). Installed in %ProgramFiles%\Batcave\setup,
// which only administrators can change.
//
// It talks to the gateway at its owner door (DATA\admin.sock, a pipe only administrators and the service may open) through
// cli/batcave-admin.mjs, as batcave-root.sh does. What the owner types for it (a password, an authenticator key, a
// document's number, a pairing code) is typed into this program's own console window, which programs of the owner's
// account can't read or type into, and goes from here to batcave-admin.mjs on its standard input: never on a command line,
// never in a log, never back to the program that started it.
//
//   batcave-root.mjs --request <base64url of { args, relay, asked }>   from `batcave`, through the administrator prompt
//   batcave-root.mjs <args>                                             the same arguments as batcave-root.sh (the tests, and
//                                                                       Windows' own scheduled self-update: update --background)
import { spawn, spawnSync } from 'node:child_process';
import net from 'node:net';
import { existsSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { testCopy } from '../cli/owner-win.mjs';

const APP = resolve(dirname(fileURLToPath(import.meta.url)), '..');
// A test copy only (cli/owner-win.mjs testCopy): never the installed Batcave, whatever the environment says.
const TEST = process.env.BATCAVE_ROOT_TEST === '1' && testCopy(APP);
const SYS = TEST ? process.env.SystemRoot || 'C:\\Windows' : 'C:\\Windows';
const clean = t => String(t ?? '').replace(/[\p{Cc}\p{Cf}\p{Cn}\p{Co}\p{Cs}\p{Zl}\p{Zp}\p{Default_Ignorable_Code_Point}\u2800\ufffc]|(?! )\p{Zs}/gu, '?');
const ascii = t => String(t ?? '').replace(/[\x00-\x1f\x7f]/g, '');

// --- What it was asked, and the relay back to `batcave` ---------------------------------------------------------------
let args = process.argv.slice(2), relayName = '', ASKED = false;
if (args[0] === '--request') {
  let r = null; try { r = JSON.parse(Buffer.from(String(args[1] || ''), 'base64url').toString('utf8')); } catch {}
  if (!r || !Array.isArray(r.args) || !r.args.every(a => typeof a === 'string') || (r.relay !== undefined && typeof r.relay !== 'string')) { console.error('batcave: that is not a request from batcave'); process.exit(1); }
  // Only a relay pipe `batcave` made: a name of this PC's own pipes, never a path to another machine or a file.
  if (r.relay && !/^\\\\\.\\pipe\\batcave-owner-[0-9a-f]{32}$/.test(r.relay)) { console.error('batcave: that is not a request from batcave'); process.exit(1); }
  args = r.args; relayName = r.relay || '';
}
let relay = null; const inbox = []; let waiting = null;
if (relayName) {
  relay = await new Promise(done => {
    const c = net.createConnection(relayName, () => done(c)); c.on('error', () => done(null));
  });
  if (relay) {
    let buf = '';
    relay.on('data', d => { buf += d; let nl; while ((nl = buf.indexOf('\n')) >= 0) { let m = null; try { m = JSON.parse(buf.slice(0, nl)); } catch {} buf = buf.slice(nl + 1); if (waiting) { const w = waiting; waiting = null; w(m); } else inbox.push(m); } });
    relay.on('error', () => {}); relay.on('close', () => { relay = null; if (waiting) { const w = waiting; waiting = null; w(null); } });
  }
}
const send = m => { if (relay) relay.write(JSON.stringify(m) + '\n'); };
const answer = () => inbox.length ? Promise.resolve(inbox.shift()) : relay ? new Promise(w => waiting = w) : Promise.resolve(null);
// What it says goes to its own window and to the terminal that started it (in tests, where both are one, there only).
const out = t => { t = String(t); if (!t) return; if (!(TEST && relay)) process.stdout.write(t); send({ say: t }); };
const err = t => { t = String(t); if (!t) return; if (!(TEST && relay)) process.stderr.write(t); send({ warn: t }); };
const say = t => out(t.endsWith('\n') ? t : t + '\n');
async function end(code) { if (relay) await new Promise(r => relay.end(r)); process.exit(code); }
async function fail(m, code = 1) { err(`batcave: ${m}\n`); await end(code); }

// --- Where Batcave is, and that this runs as administrator --------------------------------------------------------------
// config.json, written by the installer beside the program: { "data": DATA, "state": STATE, "downloads": DOWNLOADS }.
let cfg = null; try { cfg = JSON.parse(readFileSync(join(APP, 'config.json'), 'utf8')); } catch {}
if (!cfg || typeof cfg !== 'object') await fail(`${APP} is not an installed batcave (no config.json)`);
const PD = TEST ? process.env.ProgramData || 'C:\\ProgramData' : 'C:\\ProgramData';
const DATA = cfg.data || join(PD, 'Batcave', 'data'), STATE = cfg.state || join(PD, 'Batcave', 'state');
// Administrator, as Windows says it: its high (or system) level, never a setting anything else can give.
function elevated() {
  const r = spawnSync(join(SYS, 'System32', 'whoami.exe'), ['/groups', '/fo', 'csv', '/nh'], { encoding: 'utf8', windowsHide: true });
  return /"S-1-16-(12288|16384)"/.test(r.stdout || '');
}
if (!TEST && !elevated()) await fail('this is the owner\'s side of Batcave: run it as batcave <command>, which asks Windows for an administrator\'s approval');

// What programs it starts get, and nothing else: none of the owner's own settings (HKCU\Environment), which programs of the
// owner's account can change. A .NET program, PowerShell included, would load a profiler named there; Node, a module.
const KEEP = ['SystemRoot', 'windir', 'SystemDrive', 'ComSpec', 'USERPROFILE', 'APPDATA', 'LOCALAPPDATA', 'TEMP', 'TMP', 'ProgramData', 'ProgramFiles', 'ProgramW6432', 'COMPUTERNAME', 'USERNAME', 'NUMBER_OF_PROCESSORS', 'PROCESSOR_ARCHITECTURE'];
// BATCAVE_ASKED ("an agent started it") is said only by this command's own --owner-asked, never by what came in.
const CLEAN = TEST ? Object.fromEntries(Object.entries(process.env).filter(([k]) => k !== 'BATCAVE_ASKED')) : Object.fromEntries([...KEEP.filter(k => process.env[k] !== undefined).map(k => [k, process.env[k]]),
  ['SystemRoot', SYS], ['windir', SYS], ['PATH', `${SYS}\\System32;${SYS};${SYS}\\System32\\WindowsPowerShell\\v1.0`], ['PSModulePath', `${SYS}\\System32\\WindowsPowerShell\\v1.0\\Modules`]]);

// cli/batcave-admin.mjs with this batcave's folder; input on its standard input. Gives back { code, out, err }; what it says
// is passed on unless keep is set (then the caller reads it).
function admin(a, input = '', keep = false) {
  return new Promise(done => {
    const p = spawn(process.execPath, [join(APP, 'cli', 'batcave-admin.mjs'), ...a], { env: { ...CLEAN, BATCAVE_DIR: DATA, BATCAVE_APP: APP, ...(ASKED ? { BATCAVE_ASKED: '1' } : {}) }, stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true });
    const o = [], e = []; p.stdout.on('data', d => o.push(d)); p.stderr.on('data', d => e.push(d));
    p.on('error', x => done({ code: 1, out: '', err: `batcave: could not start the owner's tool (${x.code})\n` }));
    p.on('close', code => {
      const r = { code: code ?? 1, out: Buffer.concat(o).toString('utf8'), err: Buffer.concat(e).toString('utf8') };
      if (!keep) { out(r.out); err(r.err); }
      done(r);
    });
    p.stdin.on('error', () => {}); p.stdin.end(input);
  });
}

// --- What the owner types, in this window ---------------------------------------------------------------------------
// A line typed in this program's own console. hidden: nothing of it shows. Only a console counts (the window Windows
// opened with the administrator prompt); the tests type into a pipe, in a test copy only.
const typedLines = []; let typedWait = null, typedBuf = '', typedEnded = false;
function onTyped(d) { typedBuf += d; let nl; while ((nl = typedBuf.search(/\r?\n/)) >= 0) { const l = typedBuf.slice(0, nl); typedBuf = typedBuf.slice(typedBuf[nl] === '\r' ? nl + 2 : nl + 1); if (typedWait) { const w = typedWait; typedWait = null; w(l); } else typedLines.push(l); } }
async function typed(prompt, hidden = false) {
  process.stdout.write(prompt);
  if (process.stdin.isTTY) {
    return new Promise(done => {
      let s = ''; process.stdin.setRawMode(true); process.stdin.setEncoding('utf8'); process.stdin.resume();
      const on = d => {
        for (const ch of d) {
          if (ch === '\r' || ch === '\n') { process.stdin.setRawMode(false); process.stdin.pause(); process.stdin.off('data', on); process.stdout.write('\n'); done(s); return; }
          if (ch === '\u0003') { process.stdin.setRawMode(false); process.stdout.write('\n'); fail('stopped; nothing changed'); return; }
          if (ch === '\b' || ch === '\x7f') { if (s) { s = [...s].slice(0, -1).join(''); process.stdout.write('\b \b'); } continue; }
          if (ch < ' ') continue;
          // hidden: a star a character, so a paste shows it landed (once), and the text itself never shows
          s += ch; process.stdout.write(hidden ? '*' : ch);
        }
      };
      process.stdin.on('data', on);
    });
  }
  if (!TEST) { await fail('no console to type in: run batcave from your own terminal'); }
  if (!typedEnded && !process.stdin.listenerCount('data')) { process.stdin.setEncoding('utf8'); process.stdin.on('data', onTyped); process.stdin.on('end', () => { typedEnded = true; if (typedWait) { const w = typedWait; typedWait = null; w(''); } }); }
  if (typedLines.length) return typedLines.shift();
  if (typedEnded) return '';
  return new Promise(w => typedWait = w);
}

// --- Windows Hello, after the administrator prompt ---------------------------------------------------------------------
async function hello(what) {
  if (TEST) {
    const said = process.env.BATCAVE_HELLO_TEST;   // a stand-in, in tests: what Windows Hello answered
    if (!said || said === 'Verified') return;
    await fail(`Windows Hello did not confirm it was you (${said}). Nothing changed.`);
  }
  const { helloAvailable, helloAsk } = await import('./hello-win.mjs');
  const can = await helloAvailable(CLEAN);
  if (can !== 'Available') return;   // no Windows Hello set up on this PC: the administrator prompt alone decides
  const r = await helloAsk(`Batcave: ${what}`, CLEAN);
  if (r !== 'Verified') await fail(`Windows Hello did not confirm it was you (${r}). Nothing changed.`);
}

// --- The commands -----------------------------------------------------------------------------------------------------
const cmd = args[0] || '', rest = args.slice(1);
const OWNER = ['add', 'how', '2fa', 'codes', 'share', 'browser', 'docs', 'categories', 'frames', 'import', 'list', 'remove', 'unlock', 'update', 'updates', 'repair', 'uninstall'];
if (!OWNER.includes(cmd)) await fail('owner commands: add, how, 2fa, codes, share, browser, docs, categories, frames, import, list, remove, unlock, update, updates on|off, repair, uninstall');
const background = cmd === 'update' && rest[0] === '--background';
if (TEST || process.stdin.isTTY) process.stdout.write(`Batcave, as administrator: batcave ${clean(args.slice(0, 3).join(' ')).slice(0, 200)}${args.length > 3 ? ' ...' : ''}\n`);
if (!background) await hello(`batcave ${clean([cmd, ...rest.slice(0, 2)].join(' ')).slice(0, 120)}`);

async function applyWin() {
  const f = join(APP, 'setup', 'apply-win.mjs');
  if (!existsSync(f)) await fail('this Batcave has no Windows updater yet (setup/apply-win.mjs is missing). Nothing changed.');
  return import(pathToFileURL(f).href);
}
// One update, repair or uninstall at a time. A lock older than an hour was left by one that was cut off.
async function takeLock(quietly) {
  mkdirSync(STATE, { recursive: true });
  const lock = join(STATE, 'lock');
  try { mkdirSync(lock); }
  catch {
    let old = false; try { old = Date.now() - statSync(lock).mtimeMs > 3600_000; } catch {}
    if (!old) { say('Another update or repair is running; try again in a few minutes.'); await end(quietly ? 0 : 1); }
  }
  process.on('exit', () => { try { rmSync(lock, { recursive: true, force: true }); } catch {} });
}
const applyOpts = mode => ({ app: APP, data: DATA, state: STATE, downloads: cfg.downloads, mode, say, warn: t => err(t.endsWith('\n') ? t : t + '\n'), test: TEST });

switch (cmd) {
  case 'add': {
    if (!rest.length) await fail('usage: batcave add https://site.example [you@example.com] [label]');
    if (rest[1] === '--same-as') { if (rest.length !== 3) await fail('usage: batcave add https://new.site.example --same-as https://old.site.example'); await end((await admin(['same', rest[0], rest[2]])).code); }
    let user = rest[1] || '';
    if (!user) { user = (await typed(`Username or email for ${ascii(rest[0])}: `)).trim(); if (!user) await fail('no username typed; nothing saved'); }
    let secret = await typed(`Password for ${ascii(user)} on ${ascii(rest[0])} (not shown): `, true);
    if (!secret) await fail('no password typed; nothing saved');
    const r = await admin(['add', rest[0], user, ...(rest[2] ? [rest[2]] : [])], secret); secret = '';
    await end(r.code);
  }
  case 'how': {
    if (rest.length % 3) await fail('usage: batcave how [https://site.example <way> [account]]');
    await end((await admin(['how', ...rest])).code);
  }
  case '2fa': {
    if (!(rest.length === 2 || (rest.length === 3 && rest[2] === 'off'))) await fail('usage: batcave 2fa https://site.example you@example.com [off]');
    if (rest[2] === 'off') await end((await admin(['2fa', rest[0], rest[1], 'off'])).code);
    let key = await typed(`Authenticator key for ${ascii(rest[1])} on ${ascii(rest[0])}\n(the code the site shows next to its QR code, or an otpauth:// link; not shown): `, true);
    if (!key) await fail('nothing typed; nothing saved');
    const r = await admin(['2fa', rest[0], rest[1]], key); key = '';
    await end(r.code);
  }
  case 'list': case 'unlock': await end((await admin([cmd])).code);
  case 'codes': {
    const [action, ...more] = rest;
    if (!action) await end((await admin(['codes'])).code);
    if (action === 'serve') { if (more.length !== 2) await fail('usage: batcave codes serve'); await end((await admin(['codes', 'serve', ...more])).code); }
    if (action === 'from') {
      if (more.length !== 3) await fail('usage: batcave codes from <the other machine\'s Tailscale name>');
      let code = (await typed(`Pairing code shown on ${ascii(more[2])} by batcave codes serve: `)).trim();
      if (!code) await fail('no pairing code typed; nothing changed');
      const r = await admin(['codes', 'from', more[0], more[1]], code); code = '';
      await end(r.code);
    }
    if (action === 'stop') await end((await admin(['codes', 'stop'])).code);
    await fail('usage: batcave codes [serve | from <the other machine> | stop]');
  }
  case 'share': if (rest.length !== 2) await fail('usage: batcave share https://site.example <debugging port | off>'); await end((await admin(['share', ...rest])).code);
  case 'browser': if (!(rest.length === 1 || (rest.length === 2 && rest[1] === 'off'))) await fail('usage: batcave browser <debugging port, or chrome> [off]'); await end((await admin(['browser', ...rest])).code);
  case 'remove': if (rest.length !== 2) await fail('usage: batcave remove https://site.example you@example.com'); await end((await admin(['remove', ...rest])).code);
  case 'docs': await docs(rest);
  case 'frames': {   // frames add|remove <https://frame> <https://shop|->: a payment company's form frame Batcave may type into in the owner's Chrome, on one shop
    if (!(rest.length === 3 && ['add', 'remove'].includes(rest[0]))) await fail('usage: batcave frames add https://pay.example --on https://shop.example   (or: remove https://pay.example)');
    if (rest[0] === 'add') {
      // An agent may have handed the owner this line, with an address a page chose. So after the administrator prompt
      // Batcave itself shows them the shop and the frame's address, as they will be saved, and waits for their Allow.
      const c = await admin(['frames', 'add-check', rest[1], rest[2]], '', true);
      if (c.code) { err(c.err); await end(2); }
      const saved = c.out.replace(/\n$/, '');
      if (saved !== 'known') {
        const [shop, frame] = saved.split('\n'), said = await window('frame', [shop, frame]);
        if (said === "Don't allow") await fail('Don\'t allow was pressed in Batcave\'s window. Nothing was added.', 3);
        if (said !== 'Allow') await fail('Batcave\'s window got no Allow. Nothing was added.', 4);
      }
    }
    await end((await admin(['frames', ...rest])).code);
  }
  case 'categories': {   // categories add <pays|cannot|-> <name> <field>... | remove <name>
    if (!(rest.length >= 2 && (rest[0] === 'remove' || rest.length >= 3))) await fail('usage: batcave categories add "<name>" <field>... [--pays | --cannot-pay]   (or: remove "<name>")');
    if (rest[0] === 'add' && rest[1] === 'cannot') {
      // Saying that a category cannot pay takes a guard off (the stop before paying, the short time in the owner's Chrome),
      // and a program with a console of its own can type this line. So after the administrator prompt Batcave itself
      // shows the owner the category by name and waits for their Allow.
      const said = await window('cannot', [ascii(rest[2])]);
      if (said === "Don't allow") await fail('Don\'t allow was pressed in Batcave\'s window. Nothing was changed.', 3);
      if (said !== 'Allow') await fail('Batcave\'s window got no Allow. Nothing was changed.', 4);
    }
    await end((await admin(['categories', ...rest])).code);
  }
  case 'import': {   // import <the file Chrome exported> [--all]: read here, sorted by cli/import-csv.mjs, straight down a pipe
    // (Chrome's cards and addresses stay out on Windows: Chrome keeps them under its app-bound encryption. cli/batcave.mjs says so.)
    if (['cards', 'addresses'].includes(rest[0])) await fail(`on Windows, Chrome keeps the ${rest[0]} it saved under its own app-bound encryption, and Batcave never goes past it. Nothing changed.`);
    const file = rest[0], all = rest.includes('--all');
    if (!file || file.startsWith('--') || rest.length > 2 || (rest.length === 2 && !all)) await fail('usage: batcave import <the file Chrome exported> [--all]');
    await end(await importFile(file, all));
  }
  case 'updates': {
    mkdirSync(STATE, { recursive: true });
    if (rest[0] === 'on') { rmSync(join(STATE, 'updates-off'), { force: true }); say('Self-updates are on.'); await end(0); }
    if (rest[0] === 'off') { writeFileSync(join(STATE, 'updates-off'), new Date().toISOString() + '\n'); say('Self-updates are off. batcave update still updates when you ask.'); await end(0); }
    await fail('usage: batcave updates on|off');
  }
  case 'update': case 'repair': {
    if (background && existsSync(join(STATE, 'updates-off'))) await end(0);
    const m = await applyWin(); await takeLock(background);
    await end(Number(await m.apply(applyOpts(cmd === 'repair' ? 'repair' : background ? 'background' : 'update'))) || 0);
  }
  case 'uninstall': {
    const ok = TEST && rest[0] === '--yes' ? 'DELETE' : (await typed('This deletes Batcave and every password in it. Type DELETE to go on: ')).trim();
    if (ok !== 'DELETE') await fail('stopped; nothing changed');
    const m = await applyWin(); await takeLock(false);
    await end(Number(await m.uninstall(applyOpts('uninstall'))) || 0);
  }
}

// The passwords go from cli/import-csv.mjs export to batcave-admin import down a pipe between the two, and nowhere else;
// only the file's path is on a command line. 0 only if both sides worked.
function importFile(file, all) {
  return new Promise(done => {
    const env = { ...CLEAN, BATCAVE_DIR: DATA, BATCAVE_APP: APP };
    const from = spawn(process.execPath, [join(APP, 'cli', 'import-csv.mjs'), 'export', file, ...(all ? ['--all'] : [])], { env, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
    const to = spawn(process.execPath, [join(APP, 'cli', 'batcave-admin.mjs'), 'import'], { env, stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true });
    from.stdout.pipe(to.stdin); to.stdin.on('error', () => {});
    for (const p of [from, to]) { p.stdout !== from.stdout && p.stdout.on('data', d => out(String(d))); p.stderr.on('data', d => err(String(d))); }
    const codes = [];
    const one = c => { codes.push(c ?? 1); if (codes.length === 2) done(codes.every(x => x === 0) ? 0 : 1); };
    from.on('error', () => one(1)); to.on('error', () => one(1)); from.on('close', one); to.on('close', one);
  });
}

// batcave docs add | open | number | remove | allow, as administrator. The owner's files are read by `batcave`, as the
// owner, and come over the relay; an opened document goes back over it, to be written and opened as the owner.
async function docs([action, ...a]) {
  switch (action) {
    case 'new': {   // docs new <name> <whose|me> <until|-> <category> <new|replace>: batcave items add --category, at the owner's terminal; files over the relay
      if (a.length !== 5) await fail('usage: batcave items add "Main card" --category Card [files] [--for <company>] [--until YYYY-MM-DD] [--replace]');
      const [name, whose, until, kind] = a, mode = a[4] === 'replace' ? 'replace' : 'new';   // a name that is there is replaced only with --replace; the batcave refuses it otherwise
      // Its scans come from `batcave` over the relay; run with none (its own console, or a test), there are none to come.
      let m = { files: [] }; if (relay) { send({ want: 'files' }); m = await answer(); }
      if (!m || !Array.isArray(m.files)) await fail('no files came through, so nothing was saved');
      const r = await admin(['docs', 'add', name, whose, until, kind, mode], '\n' + JSON.stringify({ files: m.files }) + '\n');
      if (r.code) await end(r.code);
      await end(await fillFields(name, whose));
    }
    case 'set': {   // docs set <whose|-> <name> [field]: one field of an item, or every field of it that has nothing saved yet
      if (!(a.length === 2 || a.length === 3)) await fail('usage: batcave items set "Main card" [field] [--for <company>]');
      await end(await fillFields(a[1], a[0], a[2]));
    }
    case 'propose': {   // docs propose <id>: what an agent proposed (batcave items add ... --owner-asked), shown to the owner whole before anything is saved
      if (a.length !== 1) await fail('usage: batcave items add "<name>" --category <category> --owner-asked   (an agent\'s; the details come on its standard input)');
      // Started by an agent, as an allow can be. So after the administrator prompt Batcave itself shows the owner
      // everything that would be saved, every value in full (the one place a value is shown, on their own screen: they
      // have to be able to compare it with what they were sent), and nothing is kept unless they press Save.
      ASKED = true;
      const c = await admin(['docs', 'propose-check', a[0]], '', true);
      if (c.code) { err(c.err); await end(2); }
      const drop = () => admin(['docs', 'propose-drop', a[0]], '', true);
      const [left, ...got] = c.out.replace(/\n$/, '').split('\n');
      if (!/^\d+$/.test(left || '')) { await drop(); await fail('the batcave gave no proposal to show. Nothing was saved.', 4); }
      const said = await window('propose', got, Number(left));
      if (said === 'Save' || said === 'Save and allow') await end((await admin(['docs', 'propose', a[0]])).code);
      await drop();
      if (said === "Don't save") await fail('Don\'t save was pressed in Batcave\'s window. Nothing was saved.', 3);
      if (said === 'timed out') await fail('Batcave\'s window got no answer in time. Nothing was saved.', 4);
      await fail('Batcave\'s window could not be shown. Nothing was saved.', 4);
    }
    case 'add': {   // docs add <name> <whose|me> <until|-> <ask for the number: 0|1>
      if (a.length < 4) await fail('usage: batcave docs add "PAN card" <file> [more files] [--for <company>] [--until YYYY-MM-DD] [--number] [--replace]');
      const [name, whose, until, ask] = a;
      send({ want: 'files' }); const m = await answer();
      if (!m || !Array.isArray(m.files)) await fail('no files came through, so nothing was saved');
      let number = '';
      if (ask === '1') number = (await typed(`Number on ${ascii(name)} (not shown; Enter to skip): `, true)).replace(/[\x00-\x1f\x7f]/g, '');
      const r = await admin(['docs', 'add', name, whose, until], number + '\n' + JSON.stringify({ files: m.files }) + '\n'); number = '';
      await end(r.code);
    }
    case 'open': {
      if (a.length !== 2) await fail('usage: batcave docs open "PAN card" [--for <company>]');
      const r = await admin(['docs', 'open', ...a], '', true);
      err(r.err);
      if (r.code) await end(r.code);
      let doc = null; try { doc = JSON.parse(r.out); } catch {}
      if (!doc) await fail('no answer from the gateway');
      send({ doc }); const w = await answer();
      if (!w?.written) await fail('the document could not be opened in your folder');
      await end(0);
    }
    case 'remove': if (a.length !== 2) await fail('usage: batcave docs remove "PAN card" [--for <company>]'); await end((await admin(['docs', 'remove', ...a])).code);
    case 'number': {   // docs number <whose|-> [name]
      if (!(a.length === 1 || a.length === 2)) await fail('usage: batcave docs number ["PAN card"] [--for <company>]');
      // Typed twice, so a slip is caught: nothing shows what was typed. '' : skipped; null: the two differ.
      const askNumber = async label => {
        const n = (await typed(`Number on ${ascii(label)} (not shown; Enter to skip): `, true)).replace(/[\x00-\x1f\x7f]/g, '');
        if (!n) return '';
        const again = (await typed('Once more, to be sure: ', true)).replace(/[\x00-\x1f\x7f]/g, '');
        if (n === again) return n;
        process.stdout.write('Those two were not the same. Again.\n'); return null;
      };
      if (a.length === 2) {
        let n; while ((n = await askNumber(a[1])) === null);
        if (!n) await fail('no number typed; nothing saved');
        await end((await admin(['docs', 'number', a[1], a[0]], n)).code);
      }
      const list = (await admin(['docs', 'unnumbered', a[0]], '', true));
      if (list.code) { err(list.err); await end(list.code); }
      const rows = list.out.split('\n').filter(Boolean).map(l => l.split('\t'));
      if (!rows.length) { say(`Every document${a[0] === '-' ? '' : a[0] === 'me' ? ' of yours' : ' for ' + ascii(a[0])} has its number saved. To change one: batcave docs number "<its name>"`); await end(0); }
      let missed = 0;
      for (const [name, whose] of rows) {
        let n; while ((n = await askNumber(name + (whose === 'me' ? '' : ` (${whose})`))) === null);
        if (!n) continue;
        if ((await admin(['docs', 'number', name, whose], n)).code) missed++;
      }
      if (missed) await fail(`${missed} of those numbers could not be saved: the reason is above each. Run batcave docs number again for them`);
      await end(0);
    }
    case 'allow': {   // docs allow [--owner-asked] <site> <whose|-> <name>... | off
      if (a[0] === '--owner-asked') { a.shift(); ASKED = true; }
      if (a.length < 3) await fail('usage: batcave docs allow https://site.example "PAN card" [more names] [--for <company>]   (or: off)');
      // Stopping a site needs no second yes. Anything else: Batcave's own window, after the administrator prompt (and
      // Windows Hello), whoever started it: the prompts don't say what they are for.
      if (!(a.length === 3 && a[2] === 'off')) {
        const c = await admin(['docs', 'allow-check', ...a], '', true);
        if (c.code) { err(c.err); await end(2); }   // a name the batcave doesn't have ends it here
        const [site, kind, ...names] = c.out.replace(/\n$/, '').split('\n');   // the site, Batcave's word about it (pays, shared, plain), then each item
        const said = await window('allow', [site, kind, ...names]);
        if (said === "Don't allow") await fail('Don\'t allow was pressed in Batcave\'s window. Nothing was allowed.', 3);
        if (said === 'timed out') await fail('Batcave\'s window got no answer in two minutes. Nothing was allowed.', 4);
        if (said !== 'Allow') await fail('Batcave\'s window could not be shown. Nothing was allowed.', 4);
      }
      await end((await admin(['docs', 'allow', ...a])).code);
    }
    default: await fail('usage: batcave docs add | open | number | remove | allow, or batcave items add | set | open | remove | allow');
  }
}

// Batcave's own windows (setup/allow-win.mjs): which (allow, propose, frame, cannot), and what it shows, as the gateway gave
// it. In tests a stand-in answers (BATCAVE_WINDOW_TEST: the button's name, timed out, or fail), and what the window was given
// is written to BATCAVE_WINDOW_SHOWN, one a line.
async function window(which, lines, seconds = 120) {
  if (TEST && process.env.BATCAVE_WINDOW_TEST) {
    if (process.env.BATCAVE_WINDOW_SHOWN) writeFileSync(process.env.BATCAVE_WINDOW_SHOWN, lines.join('\n') + '\n');
    return process.env.BATCAVE_WINDOW_TEST === 'fail' ? 'failed' : process.env.BATCAVE_WINDOW_TEST;
  }
  const w = await import('./allow-win.mjs');
  if (which === 'allow') return w.ownerSays(lines[0], lines[1], lines.slice(2), CLEAN);
  if (which === 'propose') return w.ownerSaves(lines, seconds, CLEAN);
  if (which === 'frame') return w.showWindow(w.frameText(lines[0], lines[1]), { env: CLEAN });
  return w.showWindow(w.cannotPayText(lines[0]), { env: CLEAN });
}

// One field of an item, asked of the owner in this window: what kind it is (text, number, date, month), hidden or not. A
// hidden field is typed twice and nothing shows what was typed; any other is typed once and shown, since an address typed
// blind is a wrong address. '' : skipped; null: two tries of a hidden one differ.
async function askField(label, type, hidden, item) {
  const hint = type === 'date' ? 'as DD-MM-YYYY; ' : type === 'month' ? 'as MM/YY; ' : '', bare = t => String(t).replace(/[\x00-\x1f\x7f]/g, '');
  if (hidden) {
    const v = bare(await typed(`${ascii(label)} of ${ascii(item)} (not shown; ${hint}Enter to skip): `, true));
    if (!v) return '';
    if (v === bare(await typed('Once more, to be sure: ', true))) return v;
    process.stdout.write('Those two were not the same. Again.\n'); return null;
  }
  return bare(await typed(`${ascii(label)} of ${ascii(item)} (${hint}Enter to skip): `));
}
// Goes through an item's fields and saves what is typed (batcave-root.sh fill_fields). field: one field's name, or nothing
// for every field that has nothing saved yet. The batcave itself finds a named field. A value it refuses is said, and asked
// for again. A field added at the agents' door is marked as such where it is asked for, and with no field named it is not
// asked for at all: an agent can add a field called anything ("ATM PIN") to any category, and this prompt speaks in
// Batcave's voice. Those are named at the end. Gives back the exit code.
async function fillFields(name, whose, field) {
  const list = await admin(['docs', 'fields', name, whose, ...(field ? [field] : [])], '', true);
  if (list.code) { err(list.err); return list.code; }
  let asked = 0; const theirs = [];
  for (const row of list.out.split('\n').filter(Boolean)) {
    const [fname, ftype, fhidden, fsaved, fagent] = row.split('\t');
    let label = fname;
    if (!field) { if (fsaved !== '0') continue; if (fagent === '1') { theirs.push(fname); continue; } }
    else if (fagent === '1') label = `${fname} (added by an agent, not by you)`;
    asked++;
    for (;;) {
      let v; while ((v = await askField(label, ftype, fhidden === '1', name)) === null);
      if (!v) break;
      const r = await admin(['docs', 'set', name, whose, fname], v); v = '';
      if (!r.code) break;
    }
  }
  if (!asked && !theirs.length) say(`Every field of ${ascii(name)} has something saved. To change one: batcave items set "<its name>" "<the field>"`);
  if (theirs.length) say(`Not asked for: ${ascii(theirs.join(', '))}. An agent added ${theirs.length === 1 ? 'that field' : 'those fields'} to the category, not you. If you want one: batcave items set "<its name>" "<the field>"`);
  return 0;
}
