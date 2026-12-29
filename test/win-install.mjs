// The Windows install, as far as it can be checked without an administrator (CHECKLIST lines 18-22, 32, 34, 35):
// the service SID and the folders' and pipes' access lists, planted junctions and hard links, the service host (built
// with Windows' own C# compiler) started, restarted and stopped as a normal process, the gateway's pipes locked down,
// a test-signed release put in place, updated, rolled back, repaired and removed with a stand-in for the parts of
// Windows that need an administrator (the service, the task, the PATH), and install.ps1's dry run.
//   TEST_DIR=<empty scratch folder> NODE_ZIP_DIR=<folder with node-v<pin>-win-x64.zip> [CHROME_ZIP=<chrome-win64.zip>] node test/win-install.mjs
// Windows only. Uses Playwright's Chrome for Testing for the gateway (CHROME=<chrome.exe> to name another). No real TPM
// key is made (BATCAVEKEY_SOFTWARE=1); home folders are the test's own.
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { copyFileSync, cpSync, existsSync, linkSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, unlinkSync, writeFileSync } from 'node:fs';
import net from 'node:net';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { crc32, gzipSync } from 'node:zlib';
import { findChrome } from '../gateway/browser.mjs';
import { door } from '../gateway/door.mjs';
import { agentsSddl, adminSddl, lockPipes, pipeOwner } from '../gateway/pipes-win.mjs';
import * as W from '../setup/apply-win.mjs';

const S32 = n => join(process.env.SystemRoot || 'C:\\Windows', 'System32', n);   // Windows' own, never a same-named tool on the PATH
const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const DIR = process.env.TEST_DIR; if (!DIR) { console.error('set TEST_DIR'); process.exit(2); }
if (process.platform !== 'win32') { console.log('SKIP win-install: Windows only'); process.exit(0); }
const PIN = Object.fromEntries(readFileSync(join(ROOT, 'tools/node.pin'), 'utf8').split('\n').filter(l => /^[A-Z_0-9]+=/.test(l)).map(l => l.split('=')));
const NODE_ZIP = join(process.env.NODE_ZIP_DIR || '', `node-${PIN.NODE_VERSION}-win-x64.zip`);
const CHROME = process.env.CHROME || findChrome();
mkdirSync(DIR, { recursive: true });
const HOME = join(DIR, 'home'); for (const d of ['', 'AppData/Local', 'AppData/Roaming']) mkdirSync(join(HOME, d), { recursive: true });
const ENV = { ...process.env, HOME, USERPROFILE: HOME, LOCALAPPDATA: join(HOME, 'AppData/Local'), APPDATA: join(HOME, 'AppData/Roaming'), BATCAVEKEY_SOFTWARE: '1' };

const results = []; const sleep = ms => new Promise(r => setTimeout(r, ms));
const check = (name, pass, detail = '') => { results.push(!!pass); console.log((pass ? 'PASS ' : 'FAIL ') + name + (detail && !pass ? '  ' + String(detail).slice(0, 400) : '')); };
const until = async (f, ms = 30000) => { for (const end = Date.now() + ms; Date.now() < end; await sleep(250)) { const v = await Promise.resolve(f()).catch(() => null); if (v) return v; } return null; };
const refusedAs = async (f, why) => { try { await f(); return 'no refusal'; } catch (e) { return e instanceof W.Refused && e.why === why ? true : `${e.why || ''}: ${e.message}`; } };
const ME = execFileSync(S32('whoami.exe'), ['/user', '/fo', 'csv', '/nh'], { encoding: 'utf8' }).trim().split(',').pop().replace(/"/g, '');
const OTHER = W.serviceSid('BatcaveTestNobody');   // a service account that isn't this test: what the test may not do as it
const mklink = (link, target) => spawnSync(S32('cmd.exe'), ['/d', '/c', 'mklink', '/J', link, target], { encoding: 'utf8' }).status === 0;
const may = f => { try { f(); return true; } catch { return false; } };

// ------------------------------------------------------------------------------------------------ names and access lists
{
  const sc = spawnSync(S32('sc.exe'), ['showsid', 'Batcave'], { encoding: 'utf8' }).stdout;
  check('the service SID is the one Windows gives NT SERVICE\\Batcave (sc showsid)', sc.includes(W.serviceSid('Batcave')), sc);
  const L = W.layout({ programFiles: 'C:\\PF', programData: 'C:\\PD' });
  check('the layout: APP in Program Files, DATA, STATE and DOWNLOADS in ProgramData, pipes from DATA',
    L.app === 'C:\\PF\\Batcave' && L.data === 'C:\\PD\\Batcave\\data' && L.state === 'C:\\PD\\Batcave\\state' && L.downloads === 'C:\\PD\\Batcave\\downloads' && L.sock === 'C:\\PD\\Batcave\\data\\gateway.sock' && L.service === 'Batcave');
  check('a test copy has its own names everywhere', W.layout({ instance: 'test', programFiles: 'C:\\PF', programData: 'C:\\PD' }).service === 'Batcave-test' && (await refusedAs(() => W.layout({ instance: 'Bad-Name' }), 'bad')) === true);
  const ids = { svc: W.serviceSid('Batcave'), owner: ME }, s = k => W.folderSddl(k, ids);
  check('DATA: only SYSTEM and the service can change or add to it, and nobody else is in its list',
    W.creators(s('data')).join() === ['SY', ids.svc].sort().join() && W.aces(s('data')).every(a => ['SY', ids.svc].includes(a.sid)) && s('data').includes('D:P'));
  check('DOWNLOADS: the owner reads and deletes but can add nothing (no junction or hard link can be planted)',
    W.creators(s('downloads')).join() === ['SY', ids.svc].sort().join() && W.aces(s('downloads')).some(a => a.sid === ME && (a.mask & 0x40)) && W.aces(s('downloads')).filter(a => a.sid === ME).every(a => !(a.mask & 0x500C0006)));
  check('STATE: SYSTEM and administrators change it; the service only reads', W.creators(s('state')).join() === ['BA', 'SY'].join() && W.aces(s('state')).some(a => a.sid === ids.svc && !(a.mask & 0x500D0156)));
  check('the parent folder: only administrators add to it', W.creators(s('root')).join() === ['BA', 'SY'].join());
  const fw = W.firewallArgs(L, true).join(' ');
  check('the firewall rule for batcave codes: inbound TCP 47465 only, from Tailscale\'s addresses only, for node.exe in the Batcave service only',
    fw.includes('dir=in') && fw.includes('protocol=TCP') && fw.includes('localport=47465') && fw.includes('remoteip=100.64.0.0/10,fd7a:115c:a1e0::/48') && fw.includes('program=C:\\PF\\Batcave\\node.exe') && fw.includes('service=Batcave') && W.firewallArgs(L, false).includes('delete') && W.CODES_PORT === Number(readFileSync(join(ROOT, 'gateway/codes.mjs'), 'utf8').match(/\|\| (\d+);/)[1]));
  check('the agents\' pipe: the owner reads and writes but makes no new instance and changes no access list',
    agentsSddl(ME).includes(`(A;;0x12019b;;;${ME})`) && !(0x12019b & 0x000C0004) && adminSddl().includes('(A;;0x12019b;;;BA)') && !adminSddl().includes(ME));
}

// ------------------------------------------------------------------------------------------------ the service host, built
const BUILD = join(DIR, 'build'); mkdirSync(BUILD, { recursive: true });
const HELPER = join(BUILD, 'BatcaveService.exe');
try { W.compileHost(join(ROOT, 'setup/win/BatcaveService.cs'), HELPER); } catch (e) { console.log(e.message); }
check('the service host builds with the C# compiler that comes with Windows (csc.exe, .NET Framework 4)', existsSync(HELPER), W.csc());
const helper = (...a) => spawnSync(HELPER, a, { encoding: 'utf8' });
// A normal user can't give a folder to SYSTEM or the administrators, and without their backup rights can't open one
// it is shut out of even to check it: so the test keeps the owner's place and the right to read the folder's security.
const asMe = sddl => sddl.replace(/^O:(SY|BA)/, 'O:' + ME) + `(A;;0x120080;;;${ME})`;

// ------------------------------------------------------------------------------------------------ folders, junctions, hard links
{
  const F = join(DIR, 'folders'), outside = join(F, 'outside'); mkdirSync(outside, { recursive: true });
  writeFileSync(join(outside, 'keep.txt'), 'keep');
  // DOWNLOADS, with this test as the owner and some other account as the service.
  const D = join(F, 'downloads'); mkdirSync(D); writeFileSync(join(D, 'old.pdf'), 'pdf'); writeFileSync(join(D, 'other.pdf'), 'pdf');
  const childBefore = helper('sddl', join(D, 'other.pdf')).stdout;
  const r = helper('dir', D, asMe(W.folderSddl('downloads', { svc: OTHER, owner: ME })));
  check('downloads: its access list set by handle', r.status === 0, r.stderr);
  check('downloads: what was inside keeps its own access list (nothing below the folder is walked)', helper('sddl', join(D, 'other.pdf')).stdout === childBefore);
  check('downloads: the owner reads a file there', may(() => readFileSync(join(D, 'old.pdf'))) && may(() => readdirSync(D)));
  check('downloads: the owner deletes a file there', may(() => unlinkSync(join(D, 'old.pdf'))));
  check('downloads: the owner can\'t add a file there', !may(() => writeFileSync(join(D, 'new.txt'), 'x')));
  check('downloads: the owner can\'t plant a junction there', !mklink(join(D, 'j'), outside) && !existsSync(join(D, 'j')));
  check('downloads: the owner can\'t plant a hard link there', !may(() => linkSync(join(outside, 'keep.txt'), join(D, 'h.txt'))));
  check('downloads: or a folder', !may(() => mkdirSync(join(D, 'sub'))));
  // DATA, which this test (not the service, not SYSTEM) can't even look into.
  const A = join(F, 'data');
  check('data: made with its access list', helper('dir', A, asMe(W.folderSddl('data', { svc: OTHER, owner: ME }))).status === 0);
  check('data: another account can\'t list it, write in it, or plant a junction or hard link in it',
    !may(() => readdirSync(A)) && !may(() => writeFileSync(join(A, 'x'), 'x')) && !mklink(join(A, 'j'), outside) && !may(() => linkSync(join(outside, 'keep.txt'), join(A, 'h'))));
  // A junction where a folder should be, or higher up in its path: refused, and what it points to is untouched.
  const outsideBefore = helper('sddl', outside).stdout;
  mklink(join(F, 'planted'), outside);
  let x = helper('dir', join(F, 'planted'), asMe(W.folderSddl('data', { svc: OTHER, owner: ME })));
  check('a junction in the folder\'s place is refused, and its target keeps its access list', x.status !== 0 && /junction/.test(x.stderr) && helper('sddl', outside).stdout === outsideBefore, x.stderr);
  mkdirSync(join(outside, 'sub'));
  x = helper('dir', join(F, 'planted', 'sub'), asMe(W.folderSddl('data', { svc: OTHER, owner: ME })));
  check('a junction higher up the path is refused too', x.status !== 0 && /somewhere else/.test(x.stderr), x.stderr);
  // rmtree: a junction and a hard link inside are taken away, never followed.
  const T = join(F, 'tree'); mkdirSync(join(T, 'a', 'b'), { recursive: true }); writeFileSync(join(T, 'a', 'b', 'f'), 'f');
  mklink(join(T, 'a', 'j'), outside); linkSync(join(outside, 'keep.txt'), join(T, 'a', 'hard.txt'));
  x = helper('rmtree', T);
  check('rmtree deletes the tree, leaves a junction\'s target and a hard link\'s other name alone',
    x.status === 0 && !existsSync(T) && readFileSync(join(outside, 'keep.txt'), 'utf8') === 'keep' && statSync(join(outside, 'keep.txt')).nlink === 1 && existsSync(join(outside, 'sub')), x.stderr);
  helper('dir', A, `D:P(A;OICI;FA;;;${ME})`); helper('dir', D, `D:P(A;OICI;FA;;;${ME})`);   // the test's own again, to clean up
}

// ------------------------------------------------------------------------------------------------ pipes
const talk = (pipe, cmd = 'status') => new Promise(res => {
  const c = net.createConnection(pipe, () => c.write(JSON.stringify({ cmd, caller: 'test' }) + '\n')); let o = '';
  c.on('data', d => o += d); c.on('end', () => { try { res(JSON.parse(o)); } catch { res(o); } }); c.on('error', e => res('ERR ' + e.code));
  setTimeout(() => { c.destroy(); res('silent'); }, 10000);
});
{
  process.env.BATCAVE_WINHELPER = HELPER;
  const name = n => `\\\\.\\pipe\\batcave-wintest-${process.pid}-${n}`, a = name('a'), b = name('b');
  const srv = p => { const s = net.createServer(c => { c.on('error', () => {}); c.on('data', () => c.end('{"ok":1}')); }); return new Promise(r => s.listen(p, () => r(s))); };
  const [sa, sb] = [await srv(a), await srv(b)];
  const def = helper('pipe-sddl', a.slice(9)).stdout.trim();
  check('a pipe Node makes: Everyone may only read (so may send nothing) until Batcave sets its own list', /\(A;;FR;;;WD\)/.test(def) && !/;;;BU\)/.test(def), def);
  let e = null; await lockPipes({ agents: a, admin: b, owner: ME }).catch(x => e = x);
  check('both pipes locked down by BatcaveService.exe', !e, e?.message);
  for (let i = 0; i < 6; i++) await talk(a);
  const sa2 = helper('pipe-sddl', a.slice(9)).stdout.trim(), sb2 = helper('pipe-sddl', b.slice(9)).stdout.trim();
  check('the agents\' pipe keeps its list for the instances Node makes later', sa2 === agentsSddl(ME).replaceAll('{self}', ME).replace('GA;;;SY', 'FA;;;SY').replace(`GA;;;${ME}`, `FA;;;${ME}`), sa2);
  check('the owner\'s pipe: SYSTEM, the service, and Administrators only', /\(A;;0x12019b;;;BA\)$/.test(sb2) && !sb2.includes('WD') && !sb2.includes('BU'), sb2);
  check('an owner command can tell the pipe is the service\'s own (its owner)', pipeOwner(a) === ME);
  helper('pipe-acl', a.slice(9), `O:{self}D:P(A;;GA;;;SY)(A;;0x120089;;;{self})`);
  check('an account the list gives read only is turned away (EPERM)', String(await talk(a)).includes('EPERM'));
  sa.close(); sb.close();
}

// ------------------------------------------------------------------------------------------------ the gateway, as the service runs it
const startGateway = (env, dir) => {
  const p = spawn(process.execPath, [join(ROOT, 'gateway/server.mjs')], { env, stdio: ['ignore', 'pipe', 'pipe', 'ipc'] });
  p.out = ''; p.stdout.on('data', d => p.out += d); p.stderr.on('data', d => p.out += d); p.on('exit', c => p.code = c ?? -1); return p;
};
{
  const G = join(DIR, 'gw'), sock = join(G, 'gateway.sock');
  const env = { ...ENV, BATCAVE_DIR: G, BATCAVE_SOCK: sock, BATCAVE_DOWNLOADS: join(DIR, 'gw-downloads'), BATCAVE_CHROME: CHROME, BATCAVE_PIPE_ACL: '1', BATCAVE_OWNER_SID: ME, BATCAVE_WINHELPER: HELPER, BATCAVE_CODES_PORT: '14610', BATCAVE_CHROME_PORT: '14611' };
  const gw = startGateway(env);
  const ready = await until(() => gw.out.includes('gateway ready') || gw.code !== undefined, 90000);
  check('the gateway starts with its pipes locked (BATCAVE_PIPE_ACL)', gw.out.includes('gateway ready'), gw.out);
  const sd = helper('pipe-sddl', door(sock).slice(9)).stdout.trim();
  check('its agents\' pipe: owned by its own account, the owner\'s account may read and write', sd.startsWith('O:' + ME) && sd.includes(`(A;;0x12019b;;;${ME})`) && !sd.includes('WD'), sd);
  check('its admin pipe: Administrators, not the owner\'s account', helper('pipe-sddl', door(join(G, 'admin.sock')).slice(9)).stdout.includes('(A;;0x12019b;;;BA)'));
  const st = await talk(door(sock));
  check('agents still reach it', st && st.version === 'dev', JSON.stringify(st));
  const ad = await W.status(join(G, 'admin.sock'));
  check('the installer\'s status call (owner\'s pipe, in frames) is answered', ad && Number.isInteger(ad.logins), JSON.stringify(ad));
  check('downloads go to the folder the service names', existsSync(join(DIR, 'gw-downloads')) && existsSync(join(G, 'downloading')));
  gw.send('stop'); await until(() => gw.code !== undefined, 20000);
  check('it stops on the \'stop\' message', gw.code === 0, gw.code);
  const bad = startGateway({ ...env, BATCAVE_WINHELPER: join(DIR, 'missing.exe'), BATCAVE_CODES_PORT: '14612', BATCAVE_CHROME_PORT: '14613' });
  await until(() => bad.code !== undefined, 90000);
  check('a gateway that can\'t lock its pipes never says it is ready, and stops', bad.code !== 0 && bad.code !== undefined && !bad.out.includes('gateway ready'), bad.out);
}

// ------------------------------------------------------------------------------------------------ the service host, as a normal process
const children = (pid, name) => (spawnSync(S32('WindowsPowerShell\\v1.0\\powershell.exe'), ['-NoProfile', '-Command', `Get-CimInstance Win32_Process -Filter "ParentProcessId=${pid}${name ? ` AND Name='${name}'` : ''}" | % { $_.ProcessId }`], { encoding: 'utf8' }).stdout || '').split(/\s+/).filter(Boolean).map(Number);
const tree = pid => { const out = []; const walk = p => { for (const c of children(p)) { out.push(c); walk(c); } }; walk(pid); return out; };
const alive = pid => { try { process.kill(pid, 0); return true; } catch { return false; } };
{
  const APP = join(DIR, 'svcapp'), DATA = join(DIR, 'svcdata');
  mkdirSync(APP, { recursive: true }); mkdirSync(DATA, { recursive: true });
  for (const d of ['gateway', 'cli', 'addon', 'skill']) cpSync(join(ROOT, d), join(APP, d), { recursive: true }); copyFileSync(process.execPath, join(APP, 'node.exe')); copyFileSync(HELPER, join(APP, 'BatcaveService.exe'));
  writeFileSync(join(APP, 'config.json'), JSON.stringify({ data: DATA, downloads: join(DIR, 'svcdownloads'), sock: join(DATA, 'gateway.sock'), adminSock: join(DATA, 'admin.sock'), owner: { sid: ME, name: 'test' }, chrome: CHROME }));
  const env = { ...ENV, BATCAVE_CODES_PORT: '14614', BATCAVE_CHROME_PORT: '14615' };
  const host = () => { const h = spawn(join(APP, 'BatcaveService.exe'), ['console'], { env, stdio: ['pipe', 'ignore', 'pipe'] }); h.on('exit', c => h.code = c ?? -1); return h; };
  const readies = () => (existsSync(join(DATA, 'gateway.out')) ? readFileSync(join(DATA, 'gateway.out'), 'utf8') : '').split('gateway ready').length - 1;
  let h = host();
  check('the host starts the gateway through the launcher, with the settings from config.json', await until(() => readies() === 1, 90000), existsSync(join(DATA, 'gateway.err')) && readFileSync(join(DATA, 'gateway.err'), 'utf8'));
  check('its pipe is locked for the owner named in config.json', helper('pipe-sddl', door(join(DATA, 'gateway.sock')).slice(9)).stdout.includes(`(A;;0x12019b;;;${ME})`));
  check('the gateway made its HOME', existsSync(join(DATA, 'home')));
  const launcher = children(h.pid, 'node.exe')[0], gwPid = children(launcher, 'node.exe')[0];
  try { process.kill(gwPid); } catch {}
  check('a gateway that stops by itself is started again (as launchd\'s KeepAlive)', await until(() => readies() === 2, 90000), readies());
  const before = tree(h.pid);
  h.stdin.write('stop\n');
  await until(() => h.code !== undefined, 40000);
  const log = existsSync(join(DATA, 'log.jsonl')) ? readFileSync(join(DATA, 'log.jsonl'), 'utf8') : '';
  check('"stop" to the host: the gateway gets \'stop\', tidies up, and everything ends', h.code === 0 && before.length >= 2 && (await until(() => before.every(p => !alive(p)), 10000)) && (await talk(door(join(DATA, 'gateway.sock')))).startsWith?.('ERR'), `code ${h.code}, left ${before.filter(alive)}`);
  check('the gateway logged both starts', log.split('"started"').length - 1 >= 2);
  h = host();
  await until(() => readies() === 3, 90000);
  const all = tree(h.pid);
  spawnSync(S32('taskkill.exe'), ['/F', '/PID', String(h.pid)]);
  check('a host that is killed takes the launcher, the gateway and its browser with it (job object)', all.length >= 3 && await until(() => all.every(p => !alive(p)), 15000), `left ${all.filter(alive)}`);
}

// ------------------------------------------------------------------------------------------------ releases
// A .tar.gz and a .zip, written here; a release laid out like GitHub's, signed with throwaway keys.
function tar(entries) {
  const blocks = [];
  for (const [name, data, type = '0'] of entries) {
    const h = Buffer.alloc(512), d = data ? Buffer.from(data) : Buffer.alloc(0);
    h.write(name, 0); h.write('0000644\0', 100); h.write('0000000\0', 108); h.write('0000000\0', 116);
    h.write(d.length.toString(8).padStart(11, '0') + '\0', 124); h.write('00000000000\0', 136); h.write(type, 156);
    if (type === '2') h.write(String(data), 157);
    h.write('ustar\0', 257); h.write('00', 263); h.fill(' ', 148, 156);
    let sum = 0; for (const x of h) sum += x; h.write(sum.toString(8).padStart(6, '0') + '\0 ', 148);
    blocks.push(h); if (type !== '2') { blocks.push(d); blocks.push(Buffer.alloc((512 - d.length % 512) % 512)); }
  }
  blocks.push(Buffer.alloc(1024));
  return gzipSync(Buffer.concat(blocks));
}
function zip(files) {   // [name, data, unixMode?]: stored, not compressed
  const local = [], central = []; let off = 0;
  for (const [name, data, mode] of files) {
    const d = Buffer.from(data), n = Buffer.from(name), l = Buffer.alloc(30), c = Buffer.alloc(46), crc = crc32(d);
    l.writeUInt32LE(0x04034b50, 0); l.writeUInt16LE(20, 4); l.writeUInt32LE(crc, 14); l.writeUInt32LE(d.length, 18); l.writeUInt32LE(d.length, 22); l.writeUInt16LE(n.length, 26);
    c.writeUInt32LE(0x02014b50, 0); c.writeUInt16LE(0x0314, 4); c.writeUInt16LE(20, 6); c.writeUInt32LE(crc, 16); c.writeUInt32LE(d.length, 20); c.writeUInt32LE(d.length, 24);
    c.writeUInt16LE(n.length, 28); c.writeUInt32LE(((mode || 0o100644) << 16) >>> 0, 38); c.writeUInt32LE(off, 42);
    local.push(l, n, d); central.push(c, n); off += 30 + n.length + d.length;
  }
  const cd = Buffer.concat(central), e = Buffer.alloc(22);
  e.writeUInt32LE(0x06054b50, 0); e.writeUInt16LE(files.length, 8); e.writeUInt16LE(files.length, 10); e.writeUInt32LE(cd.length, 12); e.writeUInt32LE(off, 16);
  return Buffer.concat([...local, cd, e]);
}
{
  check('the tar reader refuses a link', (await refusedAs(() => W.untar(tar([['gateway/x', 'C:\\Windows', '2']])), 'links')) === true);
  check('the tar reader refuses a path that climbs out', (await refusedAs(() => W.untar(tar([['../evil.mjs', 'x']])), 'bad')) === true);
  check('the zip reader refuses a link', (await refusedAs(() => W.unzip(zip([['chrome-win64/l', 'x', 0o120777]]), n => join(DIR, 'z', n)), 'links')) === true);
}

const KEYS = join(DIR, 'keys'), OTHER_KEYS = join(DIR, 'other-keys');
const keygen = d => execFileSync(process.execPath, [join(ROOT, 'gateway/batcavekey-win.mjs'), 'release-keygen', d, 'test'], { encoding: 'utf8' });
if (!existsSync(KEYS + '.pub')) writeFileSync(KEYS + '.pub', keygen(KEYS));
if (!existsSync(OTHER_KEYS + '.pub')) writeFileSync(OTHER_KEYS + '.pub', keygen(OTHER_KEYS));
const CACHE = join(DIR, 'cache'); mkdirSync(CACHE, { recursive: true });
// CHROME_ZIP=<the pinned chrome-win64.zip>: the releases pin the real Chrome for Testing (slower; for a release an
// administrator then installs for real). Otherwise a small stand-in with the same names.
const CHROME_V = PIN.CHROME_WIN_VERSION, fakeChrome = process.env.CHROME_ZIP ? readFileSync(process.env.CHROME_ZIP) : zip([['chrome-win64/chrome.exe', 'not really chrome'], [`chrome-win64/${CHROME_V}.manifest`, '<assembly/>']]);
writeFileSync(join(CACHE, 'chrome-win64.zip'), fakeChrome);
if (existsSync(NODE_ZIP)) copyFileSync(NODE_ZIP, join(CACHE, NODE_ZIP.split(/[\\/]/).pop()));
const sha = b => createHash('sha256').update(b).digest('hex');
function release(out, v, { keys = KEYS, broken = false, nodeSha = PIN.NODE_WIN_X64_SHA256 } = {}) {
  const files = [];
  const add = (dir, under) => { for (const f of readdirSync(join(ROOT, dir), { withFileTypes: true })) { if (f.isDirectory()) add(join(dir, f.name), under); else if (/\.(mjs|cs|md|json|js|html|css|png|svg)$/.test(f.name)) files.push([join(dir, f.name).replaceAll('\\', '/'), readFileSync(join(ROOT, dir, f.name))]); } };
  for (const d of ['gateway', 'cli', 'skill', 'addon', 'setup']) add(d);
  files.push(['release-keys.pub', readFileSync(keys + '.pub')], ['VERSION', v + '\n']);
  const T = tar(broken ? files.filter(([n]) => n !== 'gateway/service-win.mjs') : files);
  const nurl = `https://nodejs.org/dist/${PIN.NODE_VERSION}/node-${PIN.NODE_VERSION}-win`;
  const m = { name: 'batcave', version: v, tarball: `batcave-${v}.tar.gz`, sha256: sha(T),
    node_win: { x64: { version: PIN.NODE_VERSION, url: nurl + '-x64.zip', sha256: nodeSha }, arm64: { version: PIN.NODE_VERSION, url: nurl + '-arm64.zip', sha256: PIN.NODE_WIN_ARM64_SHA256 } },
    chrome_win: { version: CHROME_V, url: `https://storage.googleapis.com/chrome-for-testing-public/${CHROME_V}/win64/chrome-win64.zip`, sha256: sha(fakeChrome) } };
  for (const d of [join(out, 'latest', 'download'), join(out, 'download', 'v' + v)]) mkdirSync(d, { recursive: true });
  const rel = join(out, 'download', 'v' + v);
  writeFileSync(join(rel, `batcave-${v}.tar.gz`), T); writeFileSync(join(rel, 'manifest.json'), JSON.stringify(m));
  writeFileSync(join(rel, 'manifest.sig'), execFileSync(process.execPath, [join(ROOT, 'gateway/batcavekey-win.mjs'), 'release-sign', keys, join(rel, 'manifest.json')], { encoding: 'utf8' }));
  for (const f of ['manifest.json', 'manifest.sig']) copyFileSync(join(rel, f), join(out, 'latest', 'download', f));
  return rel;
}

// A stand-in for what needs an administrator: the service (whose "gateway" answers with what APP\VERSION says, unless
// told otherwise), the task, the PATH; folders get their access lists for real, with this test in the administrators' place.
function standIn(L, said = []) {
  const s = { calls: said, running: false, logins: 3, answer: null, forgetExit: 0, svc: null };
  Object.assign(s, {
    elevated: () => true, state: () => s.svc && { state: s.running ? 'RUNNING' : 'STOPPED', exit: s.forgetExit },
    sddl: (h, p) => { const r = spawnSync(h, ['sddl', p], { encoding: 'utf8' }); return r.status === 0 ? r.stdout.trim().replaceAll(ME, 'BA') : null; },
    // the test stands in for the administrators here (and for their backup rights: it may reset a folder's security)
    dir: (h, p, sddl) => { const r = spawnSync(h, ['dir', p, asMe(sddl).replaceAll(';;;BA)', `;;;${ME})`) + `(A;;0x1e0080;;;${ME})`], { encoding: 'utf8' }); if (r.status) throw new W.Refused('acl', r.stderr); said.push('dir ' + p.split(/[\\/]/).pop()); },
    rmtree: (h, p) => { for (const d of readdirSync(p)) spawnSync(h, ['dir', join(p, d), `D:P(A;OICI;FA;;;${ME})`]); const r = spawnSync(h, ['rmtree', p], { encoding: 'utf8' }); if (r.status) throw new W.Refused('acl', r.stderr); said.push('rmtree'); },
    stop: async () => { s.running = false; said.push('stop'); },
    start: async (n, ...p) => { said.push(['start', ...p].join(' ')); if (!p.length) s.running = true; },
    service: (n, exe) => { s.svc = exe; said.push('service ' + n); }, removeService: () => { s.svc = null; said.push('remove service'); },
    task: () => { said.push('task'); }, firewall: add => { said.push(add ? 'firewall add' : 'firewall remove'); }, removeTask: () => said.push('remove task'), path: (d, add) => { said.push(add ? 'path add' : 'path remove'); },
    status: async () => { if (!s.running) return null; if (s.answer) return s.answer(); return { version: readFileSync(join(L.app, 'VERSION'), 'utf8').trim(), logins: s.logins, tabs: 0, idle: 9999 }; },
  });
  return s;
}

if (!existsSync(NODE_ZIP)) check(`NODE_ZIP_DIR has node-${PIN.NODE_VERSION}-win-x64.zip (the pinned build, for the install checks)`, false, NODE_ZIP);
else {
  const PF = join(DIR, 'pf'), PD = join(DIR, 'pd'), REL = join(DIR, 'rel'), o = { instance: 'test', programFiles: PF, programData: PD };
  mkdirSync(PD, { recursive: true }); mkdirSync(PF, { recursive: true }); helper('dir', PF, `D:PAI(A;OICI;FA;;;SY)(A;OICI;FA;;;BA)(A;OICI;FA;;;${ME})`);   // like Program Files: only administrators write
  const L = W.layout(o), sys = standIn(L), lines = [], base = { ...o, sys, cache: CACHE, out: l => lines.push(l), answerMs: 1500 };
  const r010 = release(REL, '0.1.0');
  check('pinned: the Node.js zip matches tools/node.pin', sha(readFileSync(NODE_ZIP)) === PIN.NODE_WIN_X64_SHA256);
  check('a first install needs the owner\'s account', (await refusedAs(() => W.apply({ ...base, release: r010, keys: KEYS + '.pub' }), 'bad')) === true);
  check('a release signed by other keys is refused, and nothing is installed', (await refusedAs(() => W.apply({ ...base, release: r010, keys: OTHER_KEYS + '.pub', ownerSid: ME }), 'unsigned')) === true && !existsSync(L.app));
  const bad = release(join(DIR, 'rel-badnode'), '0.1.0', { nodeSha: '0'.repeat(64) });
  check('a Node.js that doesn\'t match its pin is refused', (await refusedAs(() => W.apply({ ...base, release: bad, keys: KEYS + '.pub', ownerSid: ME }), 'mismatch')) === true && !existsSync(L.app));
  let r = await W.apply({ ...base, release: r010, keys: KEYS + '.pub', ownerSid: ME, ownerName: 'test\\owner' }).catch(e => e);
  check('a first install puts 0.1.0 in place', r.version === '0.1.0', r.message || lines.join('\n'));
  const cfg = JSON.parse(readFileSync(join(L.app, 'config.json'), 'utf8'));
  check('config.json: the layout, the owner\'s SID, the service and its SID', cfg.owner.sid === ME && cfg.data === L.data && cfg.downloads === L.downloads && cfg.sock === L.sock && cfg.service === 'Batcave-test' && cfg.serviceSid === W.serviceSid('Batcave-test') && cfg.releases === '');
  check('node.exe from the pinned zip, with the OpenJS Foundation\'s signature', W.nodeSigned(join(L.app, 'node.exe')) && spawnSync(join(L.app, 'node.exe'), ['--version'], { encoding: 'utf8' }).stdout.trim() === PIN.NODE_VERSION);
  check('the service host compiled into APP, the pinned Chrome for Testing in APP\\chrome', existsSync(join(L.app, 'BatcaveService.exe')) && existsSync(join(L.app, 'chrome', 'chrome-win64', `${CHROME_V}.manifest`)));
  check('the release kept for repair, the first install\'s keys pinned, batcave.cmd for the PATH',
    existsSync(join(L.app, 'release', 'batcave-0.1.0.tar.gz')) && readFileSync(join(L.app, 'release-keys.pub'), 'utf8') === readFileSync(KEYS + '.pub', 'utf8') && readFileSync(join(L.app, 'bin', 'batcave.cmd'), 'utf8').includes(L.sock));
  check('the service made and started, the folders given their lists, the task and the PATH', ['dir Batcave-test', 'dir data', 'dir state', 'dir downloads', 'service Batcave-test', 'start', 'task', 'path add', 'firewall add'].every(c => sys.calls.includes(c)), sys.calls.join(', '));
  check('downloads in place has the owner\'s read-and-delete entry', helper('sddl', L.downloads).stdout.includes(`(A;;0x1200e9;;;${ME})`));
  check('no stage folder is left behind', readdirSync(PF).filter(f => f.startsWith('.')).length === 0, readdirSync(PF));
  check('the same version again is refused', (await refusedAs(() => W.apply({ ...base, release: r010 }), 'older')) === true);
  lines.length = 0; r = await W.repair(base).catch(e => e);
  check('repair puts the installed release in place again, keeping its Chrome', r.version === '0.1.0' && lines.some(l => l.includes('keeping the batcave\'s own Chrome')), r.message || lines.join('\n'));
  const r011 = release(REL, '0.1.1'); sys.calls.length = 0;
  r = await W.apply({ ...base, release: r011 }).catch(e => e);
  check('an update to 0.1.1, checked against the installed keys', r.version === '0.1.1' && r.was === '0.1.0' && readFileSync(join(L.app, 'VERSION'), 'utf8').trim() === '0.1.1', r.message);
  check('the update stops the service before the swap and starts it after', sys.calls.indexOf('stop') < sys.calls.indexOf('start') && sys.calls.indexOf('stop') >= 0);
  const r012 = release(join(DIR, 'rel-2'), '0.1.2');
  sys.answer = () => ({ version: readFileSync(join(L.app, 'VERSION'), 'utf8').trim() === '0.1.2' ? 'dev' : '0.1.1', logins: 3 });
  r = await refusedAs(() => W.apply({ ...base, release: r012 }), 'kept');
  check('a new version that doesn\'t answer: the old one is put back and running', r === true && readFileSync(join(L.app, 'VERSION'), 'utf8').trim() === '0.1.1' && existsSync(join(L.app, 'gateway', 'server.mjs')) && existsSync(join(L.app, 'chrome', 'chrome-win64', 'chrome.exe')) && sys.running, r);
  sys.answer = () => ({ version: readFileSync(join(L.app, 'VERSION'), 'utf8').trim(), logins: readFileSync(join(L.app, 'VERSION'), 'utf8').trim() === '0.1.2' ? 1 : 3 });
  r = await refusedAs(() => W.apply({ ...base, release: r012 }), 'kept');
  check('a new version that answers with fewer logins: the old one is put back', r === true && readFileSync(join(L.app, 'VERSION'), 'utf8').trim() === '0.1.1', r);
  sys.answer = null;
  const tampered = join(DIR, 'rel-tampered'); cpSync(r012, tampered, { recursive: true }); writeFileSync(join(tampered, 'batcave-0.1.2.tar.gz'), tar([['x', 'y']]));
  check('a tarball that doesn\'t match its signed manifest is refused', (await refusedAs(() => W.apply({ ...base, release: tampered }), 'mismatch')) === true);
  const broken = release(join(DIR, 'rel-broken'), '0.1.3', { broken: true });
  check('a release missing a part is refused before anything changes', (await refusedAs(() => W.apply({ ...base, release: broken }), 'bad')) === true && readFileSync(join(L.app, 'VERSION'), 'utf8').trim() === '0.1.1');
  spawnSync(S32('icacls.exe'), [join(L.app, 'config.json'), '/grant', '*S-1-5-32-545:(W)']);
  check('a config.json that others could have changed is refused', (await refusedAs(() => W.apply({ ...base, release: r012 }), 'config')) === true);
  spawnSync(S32('icacls.exe'), [join(L.app, 'config.json'), '/remove:g', '*S-1-5-32-545']);
  // update: from the releases folder named in config.json (a test copy may read a folder).
  const cfgFile = join(L.app, 'config.json'), c2 = JSON.parse(readFileSync(cfgFile, 'utf8')); c2.releases = pathToFileURL(REL).href; writeFileSync(cfgFile, JSON.stringify(c2));
  const runApply = async x => { const m = await import(pathToFileURL(join(x, 'setup', 'apply-win.mjs')).href + '?' + Date.now()); try { await m.apply({ ...base, release: join(x, '..') }); return 0; } catch (e) { lines.push(e.message); return 1; } };
  release(REL, '0.1.4');
  r = await W.update({ ...base, runApply }).catch(e => e);
  check('batcave update: the newest signed release, applied by its own apply-win.mjs', r === 'updated' && readFileSync(join(L.app, 'VERSION'), 'utf8').trim() === '0.1.4', r.message || r);
  check('...and logged', readFileSync(join(L.state, 'update.log'), 'utf8').includes('updated 0.1.1 -> 0.1.4'));
  r = await W.update({ ...base, runApply }).catch(e => e);
  check('when it is the newest, it says so', r === 'newest', r.message || r);
  release(REL, '0.1.5', { keys: OTHER_KEYS });
  r = await refusedAs(() => W.update({ ...base, runApply }), 'unsigned');
  check('an update not signed by the pinned keys is refused', r === true && readFileSync(join(L.app, 'VERSION'), 'utf8').trim() === '0.1.4' && readFileSync(join(L.state, 'update.log'), 'utf8').includes('refused'), r);
  W.updates(false, base);
  check('updates off: the hourly task does nothing', (await W.update({ ...base, mode: 'background', runApply })) === 'off');
  W.updates(true, base);
  check('updates on: the hourly task checks only once a day', (await W.update({ ...base, mode: 'background', runApply })) === 'later');
  rmSync(join(L.state, 'checked')); sys.answer = () => ({ version: '0.1.4', logins: 3, tabs: 1, idle: 10 });
  check('...and never while an agent has a tab open and is busy', (await W.update({ ...base, mode: 'background', runApply })) === 'later');
  sys.answer = null; mkdirSync(join(L.state, 'lock'));
  check('one update at a time', (await W.update({ ...base, mode: 'background', runApply })) === 'busy');
  rmSync(join(L.state, 'lock'), { recursive: true });
  // As setup/batcave-root.mjs calls it: { app, data, state, downloads, mode, say, warn }, an exit code back.
  release(REL, '0.1.4');   // the newest is a properly signed one again
  const said = [], owner = mode => ({ app: L.app, data: L.data, state: L.state, downloads: L.downloads, mode, say: t => said.push(t), warn: t => said.push('! ' + t), sys });
  check('the owner side\'s update: exit code 0, and it says it is the newest', (await W.apply(owner('update'))) === 0 && said.some(t => /0\.1\.4 is the newest/.test(t)), said.join(' | '));
  check('the owner side\'s repair: exit code 0', (await W.apply(owner('repair'))) === 0 && readFileSync(join(L.app, 'VERSION'), 'utf8').trim() === '0.1.4', said.join(' | '));
  check('a folder that is not Batcave\'s is refused with exit code 1', (await W.apply({ ...owner('update'), data: join(DIR, 'elsewhere') })) === 1);
  // uninstall
  check('uninstall needs yes', (await refusedAs(() => W.uninstallAll(base), 'bad')) === true);
  sys.calls.length = 0; r = await W.uninstall(owner('uninstall')).catch(e => e);
  check('uninstall: the TPM key removed by the service itself (started with "forget"), then the service, the task, the PATH entry and every file',
    r === 0 && sys.calls.includes('start forget') && sys.calls.indexOf('start forget') < sys.calls.indexOf('remove service') && ['remove task', 'path remove', 'firewall remove', 'rmtree'].every(c => sys.calls.includes(c)) && !existsSync(L.app) && !existsSync(L.root), (r.message || r) + ' ' + sys.calls.join(', '));
  check('uninstall leaves no folder behind in Program Files', await until(() => readdirSync(PF).length === 0, 10000), readdirSync(PF));
}

// ------------------------------------------------------------------------------------------------ install.ps1
{
  const REL = join(DIR, 'rel'), ps1 = join(ROOT, 'install.ps1');
  const run = (more = {}) => spawnSync(S32('WindowsPowerShell\\v1.0\\powershell.exe'), ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', ps1], { encoding: 'utf8', env: { ...ENV, BATCAVE_DRYRUN: '1', BATCAVE_RELEASES: pathToFileURL(join(DIR, 'rel-ps')).href, BATCAVE_KEYS_FILE: KEYS + '.pub', BATCAVE_CACHE: CACHE, ...more }, timeout: 300000 });
  release(join(DIR, 'rel-ps'), '0.2.0');
  let x = run();
  check('install.ps1 (dry run): checks the PC, downloads the release, checks Node.js and the signatures, installs nothing', /signed by its maker/.test(x.stdout) && /Dry run finished \(exit 0\)/.test(x.stdout) && /administrator/.test(x.stdout), x.stdout + x.stderr);
  x = run({ BATCAVE_KEYS_FILE: OTHER_KEYS + '.pub' });
  check('install.ps1 (dry run): a release not signed by the keys it carries is refused', /not signed by its maker/.test(x.stdout) && /exit 1/.test(x.stdout), x.stdout + x.stderr);
  const t = join(DIR, 'rel-ps', 'download', 'v0.2.0', 'batcave-0.2.0.tar.gz'); writeFileSync(t, Buffer.concat([readFileSync(t), Buffer.from('x')]));
  x = run();
  check('install.ps1 (dry run): a tarball that doesn\'t match its manifest is refused', /does not match its manifest/.test(x.stdout), x.stdout + x.stderr);
  check('install.ps1 embeds the same keys as release-keys.pub', readFileSync(ps1, 'utf8').includes(readFileSync(join(ROOT, 'release-keys.pub'), 'utf8').trim()));
}

{
  // An installed Batcave's owner commands send nothing down a pipe that isn't its service's (one made while the service
  // was stopped). A fake install: config.json names the service, and no gateway runs, so no pipe of that name exists.
  const app = join(DIR, 'owner-check-app'), data = join(DIR, 'owner-check-data'); mkdirSync(app, { recursive: true }); mkdirSync(data, { recursive: true });
  writeFileSync(join(app, 'config.json'), JSON.stringify({ serviceSid: W.serviceSid('Batcave-ownercheck') }));
  const r = spawnSync(process.execPath, [join(ROOT, 'cli', 'batcave-admin.mjs'), 'list'], { encoding: 'utf8', env: { ...process.env, BATCAVE_APP: app, BATCAVE_DIR: data }, input: '' });
  check('an owner command sends nothing down a pipe that is not its service\'s', r.status === 2 && /does not belong to Batcave's service/.test(r.stderr), `exit ${r.status}: ${r.stderr.trim()}`);
}
{
  // A test copy (BATCAVE_INSTANCE) leaves the owner's Claude Code and Codex alone: running one of its commands must not
  // put its skill, note or hook there (they would outlive it and point at a program that is gone).
  const app = join(DIR, 'instance-app'), home = join(DIR, 'instance-home'); mkdirSync(app, { recursive: true }); mkdirSync(join(home, '.claude'), { recursive: true }); mkdirSync(join(home, '.codex'), { recursive: true });
  cpSync(join(ROOT, 'skill'), join(app, 'skill'), { recursive: true });
  writeFileSync(join(app, 'config.json'), JSON.stringify({ instance: 'test' }));
  spawnSync(process.execPath, [join(ROOT, 'cli', 'batcave.mjs'), 'status'], { encoding: 'utf8', timeout: 20000, env: { ...process.env, BATCAVE_SOCK: join(DIR, 'instance-none.sock'), BATCAVE_APP: app, HOME: home, USERPROFILE: home }, input: '' });
  const touched = ['.claude/settings.json', '.claude/rules/batcave.md', '.claude/skills/batcave', '.codex/AGENTS.md', '.config/batcave'].filter(f => existsSync(join(home, f)));
  check('a test copy\'s commands leave the owner\'s Claude Code and Codex alone', touched.length === 0, touched.join(', '));
}
const failed = results.filter(x => !x).length;
console.log(`\n${results.length - failed} pass, ${failed} fail`);
process.exit(failed ? 1 : 0);
