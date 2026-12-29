// batcave import on Windows: the file exported from Chrome (cli/import-csv.mjs), with made-up exports and made-up passwords.
// The parser, the sorting (the Mac's own rules), what never shows a password, the stream into the gateway, and the file's end.
//   TEST_DIR=<empty scratch folder> node test/import-csv.mjs      (BATCAVE_CHROME=<a Chrome for Testing> if it isn't found)
import { spawn, spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { closeSync, existsSync, linkSync, mkdirSync, openSync, readFileSync, writeFileSync } from 'node:fs';
import net from 'node:net';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseCsv, readExport, selected, summaryOf, importFlow, HEADER } from '../cli/import-csv.mjs';
import { door } from '../gateway/door.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const DIR = process.env.TEST_DIR; if (!DIR) { console.error('set TEST_DIR'); process.exit(2); }
mkdirSync(DIR, { recursive: true });
const results = [], check = (name, pass, detail = '') => { results.push(!!pass); console.log((pass ? 'PASS ' : 'FAIL ') + name + (detail ? '  ' + detail : '')); };
const sleep = ms => new Promise(r => setTimeout(r, ms));
const pw = tag => tag + '-' + randomBytes(12).toString('base64url');   // made up for this run
const P = { notion: pw('n'), paypal: pw('p'), figma: pw('f'), canva: pw('c'), work: pw('w'), old: pw('o'), app: pw('a'), quote: 'q"uo,te\nline-' + randomBytes(6).toString('hex'), gh: pw('g') };
const SECRETS = Object.values(P);
const leaks = text => SECRETS.filter(s => text.includes(s) || text.includes(JSON.stringify(s).slice(1, -1)));
const q = s => /[",\n\r]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
const csv = (rows, head = HEADER.join(','), eol = '\n') => head + eol + rows.map(r => r.map(q).join(',')).join(eol) + eol;
const ROWS = [
  ['www.notion.so', 'https://www.notion.so/login', 'me@mail.com', P.notion, ''],
  ['paypal.com', 'https://www.paypal.com/signin', 'me@mail.com', P.notion, 'same as notion'],   // reused with a bank-kind site
  ['figma.com', 'https://www.figma.com/login', 'me@mail.com', P.figma, ''],
  ['canva.com', 'https://www.canva.com/', 'me@mail.com', P.figma, ''],                       // reused on two everyday sites
  ['workspace.google.com', 'https://workspace.google.com/signup', 'hello@me.co', P.work, ''],
  ['old.example.com', 'http://old.example.com/', 'me@mail.com', P.old, ''],                   // http never goes in
  ['com.example.app', 'android://AbCd==@com.example.app/', 'me@mail.com', P.app, ''],          // an app, no web address
  ['tricky.example', 'https://tricky.example/', 'a,b "c"', P.quote, 'a note, with\na line break'],
  ['blog.example.com', 'https://blog.example.com/wp-admin/', 'admin', P.gh, ''],              // admin by its path
];
const file = (name, text) => { const f = join(DIR, name); writeFileSync(f, text); return f; };
const node = (args, opts = {}) => spawnSync(process.execPath, [join(ROOT, 'cli/import-csv.mjs'), ...args], { encoding: 'utf8', ...opts });

// The parser.
const parsed = parseCsv('\ufeffa,"b,1","c ""q"""\r\n"multi\nline",,"" \nlast,row');
check('quoted fields, commas, quotes and line breaks in fields, CRLF, a byte order mark, no last line break',
  JSON.stringify(parsed) === JSON.stringify([['a', 'b,1', 'c "q"'], ['multi\nline', '', ' '], ['last', 'row']]), JSON.stringify(parsed));
let cut = ''; try { parseCsv('a,"open\n'); } catch (e) { cut = e.message; }
check('a file cut inside a quoted field is refused', /cut short/.test(cut));

// The export as Chrome writes it: CRLF, a BOM, every field it needs quoted.
const good = file('Chrome Passwords.csv', '\ufeff' + csv(ROWS, HEADER.join(','), '\r\n'));
const ex = readExport(good);
check('every row with a web address and a password is read; an app row is skipped', ex.logins.length === 8 && ex.skipped === 1, `${ex.logins.length} read, ${ex.skipped} skipped`);
check('a password with a quote, a comma and a line break comes through whole', ex.logins.some(l => l.secret === P.quote && l.user === 'a,b "c"'));
const older = file('older.csv', csv(ROWS.map(r => r.slice(0, 4)), 'name,url,username,password'));
check('an older export without the note column is read too', readExport(older).logins.length === 8);

// A file that isn't Chrome's export is refused, and nothing of what is in it is said.
for (const [what, head] of [['Firefox', 'url,username,password,httpRealm,formActionOrigin,guid,timeCreated,timeLastUsed,timePasswordChanged'], ['no header', ROWS[0].join(',')], ['Bitwarden', 'folder,favorite,type,name,notes,fields,reprompt,login_uri,login_username,login_password,login_totp'], ['empty', '']]) {
  const f = file(`wrong-${what}.csv`, what === 'empty' ? '' : csv(ROWS, head));
  const r = node(['list', f]);
  check(`a ${what} file is refused with a clear message, and nothing in it is shown`, r.status === 1 && /not a passwords file exported from Chrome/.test(r.stderr) && /name,url,username,password,note/.test(r.stderr) && !r.stdout && !leaks(r.stderr).length && !r.stderr.includes('notion'), r.stderr.trim().slice(0, 160));
}
const missing = node(['list', join(DIR, 'nope.csv')]); check('a missing file is said so', missing.status === 1 && /no file at/.test(missing.stderr));

// Sorting: the Mac's own rules (cli/sites.mjs), shown without a password.
const list = node(['list', good]), listAll = node(['list', good, '--all']);
const lines = list.stdout.trim().split('\n');
check('--list says where each site goes', lines.includes('in   https://www.notion.so  (Everyday sites)') && lines.some(l => /^out  https:\/\/www\.paypal\.com /.test(l)) && lines.some(l => /^out  http:\/\/old\.example\.com /.test(l)) && lines.some(l => /^out  https:\/\/blog\.example\.com  \(Admin/.test(l)) && lines.length === 8, list.stdout);
check('--list --all takes every https site, never http', /^in   https:\/\/www\.paypal\.com /m.test(listAll.stdout) && /^out  http:\/\/old\.example\.com /m.test(listAll.stdout));
check('--list never shows a password or a note', !leaks(list.stdout + list.stderr + listAll.stdout + listAll.stderr).length && !/same as notion|a note/.test(list.stdout));
const sum = JSON.parse(node(['summary', good]).stdout);
check('the summary counts groups as the Mac does', sum.everyday.sites === 4 && sum.money.sites === 1 && sum.http.sites === 1 && sum.google.sites === 1 && sum.admin.sites === 1 && JSON.stringify(sum) === JSON.stringify(summaryOf(ex.logins)), JSON.stringify(Object.fromEntries(Object.entries(sum).map(([k, g]) => [k, g.sites]))));
const def = selected(ex.logins), every = selected(ex.logins, true);
const has = (s, o, u, p) => s.logins.some(l => l.origin === o && l.username === u && (!p || l.secret === p));
check('default: a password also saved for a bank-kind site stays out, as on a Mac', !has(def, 'https://www.notion.so', 'me@mail.com') && def.held === 1);
check('default: a password reused on two everyday sites goes in', has(def, 'https://www.figma.com', 'me@mail.com', P.figma) && has(def, 'https://www.canva.com', 'me@mail.com', P.figma));
check('default: nothing of Google, money or admin goes in', !def.logins.some(l => /google|paypal|blog/.test(l.origin)));
check('--all: everything on https goes in, and a Google password saved on another Google page also goes in for the sign-in page',
  has(every, 'https://www.paypal.com', 'me@mail.com', P.notion) && has(every, 'https://accounts.google.com', 'hello@me.co', P.work) && !every.logins.some(l => !l.origin.startsWith('https://')) && every.held === 0);

// export: the passwords only down a pipe, in the stream the gateway's import takes.
const toFile = join(DIR, 'out.txt'), fd = openSync(toFile, 'w');
const r1 = node(['export', good], { stdio: ['ignore', fd, 'pipe'] }); closeSync(fd);
check('export refuses to write the passwords into a file', r1.status === 1 && /never a terminal or a file/.test(r1.stderr) && readFileSync(toFile, 'utf8') === '');
const r2 = node(['export', good]);
const out = r2.stdout.trim().split('\n').map(l => JSON.parse(l));
check('export into a pipe: one JSON line per login, { origin, username, secret } and nothing else', r2.status === 0 && out.length === 3 && out.every(l => JSON.stringify(Object.keys(l)) === '["origin","username","secret"]') && out.some(l => l.secret === P.quote), `${out.length} lines`);
check('export says counts only on stderr', /^3 saved logins selected from 4 sites; 1 left out because the same password/.test(r2.stderr) && !leaks(r2.stderr).length, r2.stderr.trim());
const r3 = node(['export', good, '--all']);
check('export --all', r3.status === 0 && r3.stdout.trim().split('\n').length === 8, String(r3.stdout.trim().split('\n').length));

// Into a real gateway: export | batcave-admin import, the same command the Mac's import ends in.
const SOCK = join(DIR, `gw-${process.pid}.sock`), env = { ...process.env, BATCAVE_DIR: join(DIR, 'batcave'), BATCAVE_SOCK: SOCK, BATCAVEKEY_SOFTWARE: '1' };
const gw = spawn(process.execPath, [join(ROOT, 'gateway/server.mjs')], { env }); let gwOut = '';
for (const s of [gw.stdout, gw.stderr]) s.on('data', d => { gwOut += d; });
try {
  for (let i = 0; i < 600 && !gwOut.includes('gateway ready') && gw.exitCode === null; i++) await sleep(150);
  check('the test gateway starts', gwOut.includes('gateway ready'), gw.exitCode === null ? '' : gwOut.slice(0, 300));
  const exp = spawn(process.execPath, [join(ROOT, 'cli/import-csv.mjs'), 'export', good], { stdio: ['ignore', 'pipe', 'pipe'] });
  const adm = spawn(process.execPath, [join(ROOT, 'cli/batcave-admin.mjs'), 'import'], { env, stdio: [exp.stdout, 'pipe', 'pipe'] });
  let said = '', errs = ''; adm.stdout.on('data', d => said += d); adm.stderr.on('data', d => errs += d); exp.stderr.on('data', d => errs += d);
  const code = await new Promise(y => adm.on('exit', y));
  check('the gateway saves what export sends it', code === 0 && /Saved 3 logins from 3 sites/.test(said), said.trim() + errs.trim());
  const listed = spawnSync(process.execPath, [join(ROOT, 'cli/batcave-admin.mjs'), 'list'], { env, encoding: 'utf8' }).stdout;
  check('the saved logins are listed by site and username', /figma\.com/.test(listed) && /canva\.com/.test(listed) && /tricky\.example/.test(listed) && !/paypal|notion/.test(listed), listed.trim().split('\n').length + ' lines');
  const conn = await new Promise(y => { const c = net.createConnection(door(SOCK), () => c.write(JSON.stringify({ cmd: 'status', caller: 'test' }) + '\n')); let o = ''; c.on('data', d => o += d); c.on('end', () => y(o)); c.on('error', () => y('')); });
  check('no password in the gateway\'s output, its replies or its log', !leaks(gwOut + said + errs + listed + conn).length && !leaks(existsSync(join(DIR, 'batcave', 'log.jsonl')) ? readFileSync(join(DIR, 'batcave', 'log.jsonl'), 'utf8') : '').length);
} finally { gw.kill(); }

// The file's end: overwritten (a second name for the same file sees the random bytes), then deleted.
const doomed = file('to-wipe.csv', csv(ROWS)), twin = join(DIR, 'twin.csv'); linkSync(doomed, twin);
const w = node(['wipe', doomed]), after = readFileSync(twin);
check('wipe overwrites the file and deletes it, and says so', w.status === 0 && !existsSync(doomed) && /overwritten and deleted/.test(w.stdout) && !leaks(after.toString('latin1')).length && !after.includes('notion') && after.length === Buffer.byteLength(csv(ROWS)));

// The owner's flow: the owner command gets the file's name (never a password), and the file goes only after it worked.
const quiet = async f => { const was = [console.log, console.error], said = []; console.log = console.error = (...a) => said.push(a.join(' ')); try { return [await f(), said.join('\n')]; } finally { [console.log, console.error] = was; } };
const asked = [], flowFile = file('flow.csv', csv(ROWS));
let [code, said] = await quiet(() => importFlow({ file: flowFile, yes: true, run: args => { asked.push(args); return 1; } }));
check('a failed import keeps the file and says so', code === 1 && existsSync(flowFile) && /is kept/.test(said));
[code, said] = await quiet(() => importFlow({ file: flowFile, yes: true, all: true, run: args => { asked.push(args); return 0; } }));
check('an import that worked overwrites and deletes the file, and says so', code === 0 && !existsSync(flowFile) && /overwritten and deleted/.test(said), said.trim().split('\n').pop());
check('the owner command is given the file\'s name and --all, never a password', JSON.stringify(asked) === JSON.stringify([['import', flowFile], ['import', flowFile, '--all']]) && !leaks(JSON.stringify(asked)).length);
const listFile = file('list.csv', csv(ROWS)); let ran = 0;
[code, said] = await quiet(() => importFlow({ file: listFile, list: true, run: () => ++ran }));
check('batcave import <file> --list asks for nothing and keeps the file', code === 0 && !ran && existsSync(listFile) && /in   https:\/\/www\.figma\.com/.test(said) && !leaks(said).length);
[code, said] = await quiet(() => importFlow({ file: listFile, run: () => ++ran }));
check('with nobody to answer, it shows the groups and the line to bring them in, and asks nothing', code === 0 && !ran && existsSync(listFile) && /--yes/.test(said) && !leaks(said).length, said.trim().split('\n').pop());
const wrong = file('wrong.csv', csv(ROWS, 'url,username,password'));
[code, said] = await quiet(() => importFlow({ file: wrong, yes: true, run: () => ++ran }));
check('a wrong file is refused before anything is asked, and kept', code === 1 && !ran && existsSync(wrong) && /exported from Chrome/.test(said));
[code, said] = await quiet(() => importFlow({ run: () => ++ran }));
check('with no file it says how to export one from Chrome', code === 1 && !ran && /chrome:\/\/password-manager\/settings/.test(said) && /Export passwords/.test(said));

const failed = results.filter(x => !x).length;
console.log(`${results.length - failed} of ${results.length} checks passed`); process.exit(failed ? 1 : 0);
