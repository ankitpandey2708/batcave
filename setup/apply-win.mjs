// Puts a Batcave release in place on Windows, as an administrator: the first install, every update, repair and
// uninstall come through here (setup/apply.sh and the update parts of setup/batcave-root.sh on a Mac).
//
//   node apply-win.mjs apply --release <dir> [--owner-sid <SID> --owner-name <name>] [--repair] [--instance <name>]
//   node apply-win.mjs update [--background | --or-repair] [--instance <name>]     the hourly task runs update --background
//   node apply-win.mjs repair | uninstall --yes | updates on|off [--instance <name>]
// An elevated owner command can import apply, update, repair, uninstall and updates instead.
//
// Releases come from GitHub, and Batcave trusts the GitHub account that publishes them. Nothing changes
// unless the tarball matches the manifest's checksum, the version is newer (the same only with --repair), Node.js matches its pinned checksum and carries the OpenJS Foundation's signature, and Chrome for
// Testing matches its pinned checksum. If the new gateway doesn't answer with every login still there, the old version
// is put back.
//
// What it makes (the layout the owner commands are written against):
//   APP       %ProgramFiles%\Batcave: the program, node.exe, chrome\, BatcaveService.exe (compiled here from the release
//             by Windows' own C# compiler), config.json; Program Files' own access list: only administrators write
//   DATA      %ProgramData%\Batcave\data: the batcave, its browser profile and logs. SYSTEM and NT SERVICE\Batcave only
//   STATE     %ProgramData%\Batcave\state: update log, lock, updates-off. SYSTEM and Administrators; the service reads
//   DOWNLOADS %ProgramData%\Batcave\downloads: the service writes; the owner's account reads and deletes, never writes
//   the Batcave service (NT SERVICE\Batcave, starts at boot, started again if it stops), the hourly update task
//   (\Batcave\Update, as SYSTEM), and APP\bin (batcave.cmd) on the system PATH.
// Every folder Batcave writes into is writable by its own account only (a directory junction or a hard link needs no
// privilege on Windows, so a folder anyone else could write into could be turned against it). Folders are given their
// access list by handle, never by name, so nothing inside them is touched and no link is followed (BatcaveService.exe dir).
import { spawn, spawnSync } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { closeSync, copyFileSync, cpSync, existsSync, lstatSync, mkdirSync, openSync, readdirSync, readFileSync, renameSync,
  rmSync, mkdtempSync, statSync, writeFileSync, appendFileSync, utimesSync } from 'node:fs';
import net from 'node:net';
import { dirname, join, normalize, resolve, sep } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { gunzipSync, inflateRawSync } from 'node:zlib';
import { door, requestSide } from '../gateway/door.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
export const RELEASES = 'https://github.com/ankitpandey2708/batcave/releases';
const VERSION = /^\d+\.\d+\.\d+$/;
const SYS32 = join(process.env.SystemRoot || 'C:\\Windows', 'System32');
export const SID = /^S-1-5(-\d{1,10}){1,14}$/;
const TRUSTED_INSTALLER = 'S-1-5-80-956008885-3418522649-1831038044-1853292631-2271478464';

export class Refused extends Error { constructor(why, message) { super(message); this.why = why; } }
const fail = (why, m) => { throw new Refused(why, m); };

// ------------------------------------------------------------------------------------------------ names and places

/** The SID Windows gives a service's virtual account (NT SERVICE\<name>): SHA-1 of the upper-case name in UTF-16. */
export function serviceSid(name) {
  const h = createHash('sha1').update(Buffer.from(name.toUpperCase(), 'utf16le')).digest();
  return 'S-1-5-80-' + [0, 4, 8, 12, 16].map(i => h.readUInt32LE(i)).join('-');
}

/** Where everything goes. A test copy (instance) gets its own names everywhere, so it never touches the real one. */
export function layout({ instance = '', programFiles = process.env.ProgramFiles, programData = process.env.ProgramData } = {}) {
  if (instance && !/^[a-z][a-z0-9]{0,11}$/.test(instance)) fail('bad', 'bad instance name');
  if (!programFiles || !programData) fail('bad', 'ProgramFiles or ProgramData is not set');
  const name = 'Batcave' + (instance ? '-' + instance : '');
  const root = join(programData, name), data = join(root, 'data');
  return { instance, name, service: name, serviceSid: serviceSid(name), app: join(programFiles, name), root, data,
    state: join(root, 'state'), downloads: join(root, 'downloads'), sock: join(data, 'gateway.sock'), adminSock: join(data, 'admin.sock'),
    task: `\\${name}\\Update`, programFiles, programData };
}

/** Each folder's owner and access list, as SDDL. svc: the service's SID; owner: the owner's account's SID. */
export function folderSddl(kind, { svc, owner }) {
  if (!SID.test(svc) || !SID.test(owner)) fail('bad', 'not a SID');
  const RX = '0x1200a9';   // list, read, run; nothing that writes
  switch (kind) {
    // The parent of the three: administrators keep it; the owner and the service may look inside, not add to it.
    case 'root': return `O:BAD:PAI(A;;FA;;;SY)(A;;FA;;;BA)(A;;${RX};;;${svc})(A;;${RX};;;${owner})`;
    case 'data': return `O:SYD:PAI(A;OICI;FA;;;SY)(A;OICI;FA;;;${svc})`;
    case 'state': return `O:BAD:PAI(A;OICI;FA;;;SY)(A;OICI;FA;;;BA)(A;OICI;${RX};;;${svc})`;
    // The owner: list and read the folder and delete in it (0x40, delete child); read and delete each file. No write,
    // no new files or folders, so no junction or hard link can be planted there.
    case 'downloads': return `O:SYD:PAI(A;OICI;FA;;;SY)(A;OICI;FA;;;${svc})(A;;0x1200e9;;;${owner})(A;OIIO;0x130089;;;${owner})`;
    default: fail('bad', 'no such folder kind ' + kind);
  }
}

// What an access list lets each account do that changes something, read from SDDL: for checks and tests.
const WRITE_BITS = 0x500D0156;   // write data, append, write EA, delete child, write attributes, DELETE, WRITE_DAC, WRITE_OWNER, GENERIC_ALL, GENERIC_WRITE
const RIGHTS = { GA: 0x10000000, GR: 0x80000000, GW: 0x40000000, GX: 0x20000000, FA: 0x1f01ff, FR: 0x120089, FW: 0x120116, FX: 0x1200a0,
  RC: 0x20000, SD: 0x10000, WD: 0x40000, WO: 0x80000, CC: 1, DC: 2, LC: 4, SW: 8, RP: 0x10, WP: 0x20, DT: 0x40, LO: 0x80, CR: 0x100 };
export function aces(sddl) {
  const d = /D:([A-Z]*)(\(.*\))?/.exec(sddl); if (!d) return [];
  return [...(d[2] || '').matchAll(/\(([^)]*)\)/g)].map(m => {
    const [type, flags, rights, , , sid] = m[1].split(';');
    const mask = /^0x/i.test(rights) ? parseInt(rights, 16) : (rights.match(/../g) || []).reduce((a, r) => a | (RIGHTS[r] ?? 0), 0);
    return { type, flags, mask: mask >>> 0, sid, inheritOnly: flags.includes('IO') };
  });
}
/** The accounts an access list lets change the object itself (inherit-only entries apply to what is inside, not it). */
/** The accounts that can add a file or folder to a folder, or change its access list: who could plant a link there. */
export const creators = sddl => [...new Set(aces(sddl).filter(a => a.type === 'A' && !a.inheritOnly && (a.mask & 0x500C0006)).map(a => a.sid))].sort();
export const writers = sddl => [...new Set(aces(sddl).filter(a => a.type === 'A' && !a.inheritOnly && (a.mask & WRITE_BITS)).map(a => a.sid))].sort();

// ------------------------------------------------------------------------------------------------ release files

/** The entries of a .tar.gz: plain files and folders only; links, devices and paths that climb out are refused. */
export function untar(gz) {
  const b = gunzipSync(gz), out = []; let p = 0, longName = null;
  const str = (h, o, l) => h.toString('utf8', o, o + l).replace(/\0[\s\S]*$/, '');
  while (p + 512 <= b.length) {
    const h = b.subarray(p, p + 512); if (h.every(x => x === 0)) break;
    let name = str(h, 0, 100); const prefix = str(h, 345, 155); if (prefix && h.toString('latin1', 257, 262) === 'ustar') name = prefix + '/' + name;
    const size = parseInt(str(h, 124, 12).trim() || '0', 8), type = String.fromCharCode(h[156] || 48);
    if (!Number.isFinite(size) || size < 0) fail('bad', 'the release is not a proper archive');
    p += 512; const data = b.subarray(p, p + size); p += Math.ceil(size / 512) * 512;
    if (type === 'x') { const m = /(?:^|\n)\d+ path=([^\n]*)\n/.exec(data.toString('utf8')); if (m) longName = m[1]; continue; }
    if (type === 'g') continue;
    if (type === 'L') { longName = data.toString('utf8').replace(/\0+$/, ''); continue; }
    if (longName) { name = longName; longName = null; }
    if (type !== '0' && type !== '5' && type !== '7') fail('links', 'the release contains links or special files. Nothing changed.');
    name = name.replace(/^(\.\/)+/, '');
    if (!name || name === '.') continue;
    if (/(^|\/)\.\.(\/|$)|^\/|\\|:/.test(name)) fail('bad', 'the release has a path that leaves it. Nothing changed.');
    out.push({ name: name.replace(/\/$/, ''), dir: type === '5', data: type === '5' ? null : Buffer.from(data) });
  }
  return out;
}
export function writeEntries(entries, dir) {
  for (const e of entries) {
    const to = join(dir, ...e.name.split('/'));
    if (!resolve(to).startsWith(resolve(dir) + sep)) fail('bad', 'the release has a path that leaves it');
    if (e.dir) mkdirSync(to, { recursive: true });
    else { mkdirSync(dirname(to), { recursive: true }); writeFileSync(to, e.data, { flag: 'wx' }); }
  }
}

/** Files out of a .zip: want(name) gives where each goes, or nothing to skip it. Links and climbing paths are refused. */
export function unzip(buf, want) {
  let e = buf.length - 22; while (e >= 0 && buf.readUInt32LE(e) !== 0x06054b50) e--;
  if (e < 0) fail('bad', 'not a zip file');
  const n = buf.readUInt16LE(e + 10); let p = buf.readUInt32LE(e + 16), got = 0;
  for (let i = 0; i < n; i++) {
    if (buf.readUInt32LE(p) !== 0x02014b50) fail('bad', 'a damaged zip file');
    const method = buf.readUInt16LE(p + 10), csize = buf.readUInt32LE(p + 20), usize = buf.readUInt32LE(p + 24);
    const nlen = buf.readUInt16LE(p + 28), elen = buf.readUInt16LE(p + 30), clen = buf.readUInt16LE(p + 32);
    const attrs = buf.readUInt32LE(p + 38), local = buf.readUInt32LE(p + 42), name = buf.toString('utf8', p + 46, p + 46 + nlen);
    p += 46 + nlen + elen + clen;
    const to = want(name); if (!to) continue;
    if (/(^|[\/\\])\.\.([\/\\]|$)|^[\/\\]|:/.test(name)) fail('bad', 'a zip path that leaves it: ' + name);
    if (((attrs >>> 16) & 0o170000) === 0o120000) fail('links', 'the zip contains a link: ' + name);
    if (name.endsWith('/')) { mkdirSync(to, { recursive: true }); continue; }
    if (buf.readUInt32LE(local) !== 0x04034b50) fail('bad', 'a damaged zip file');
    const start = local + 30 + buf.readUInt16LE(local + 26) + buf.readUInt16LE(local + 28), raw = buf.subarray(start, start + csize);
    const data = method === 0 ? raw : method === 8 ? inflateRawSync(raw) : fail('bad', 'an unknown zip compression');
    if (data.length !== usize) fail('bad', 'a damaged zip file');
    mkdirSync(dirname(to), { recursive: true }); writeFileSync(to, data, { flag: 'wx' }); got++;
  }
  return got;
}

export const sha256 = b => createHash('sha256').update(b).digest('hex');
export function newer(a, b) { const x = a.split('.').map(Number), y = b.split('.').map(Number); for (let i = 0; i < 3; i++) { if (x[i] !== y[i]) return x[i] > y[i]; } return false; }
const arch = () => /arm64/i.test(process.env.PROCESSOR_ARCHITEW6432 || process.env.PROCESSOR_ARCHITECTURE || '') ? 'arm64' : 'x64';

/** The manifest's pins for this PC: Node.js (by its processor) and Chrome for Testing (x64; it runs emulated on ARM). */
export function pins(m) {
  const node = m.node_win?.[arch()], chrome = m.chrome_win;
  if (!node || !/^v\d+\.\d+\.\d+$/.test(node.version) || !/^[0-9a-f]{64}$/.test(node.sha256) || !String(node.url).startsWith('https://nodejs.org/dist/'))
    fail('node', 'the release names no Node.js for Windows from nodejs.org');
  if (!chrome || !/^\d+\.\d+\.\d+\.\d+$/.test(chrome.version) || !/^[0-9a-f]{64}$/.test(chrome.sha256) || !String(chrome.url).startsWith('https://storage.googleapis.com/chrome-for-testing-public/'))
    fail('chrome', 'the release names no Chrome for Testing from Google');
  return { node, chrome };
}

/** Checks a release folder (manifest.json, batcave-<v>.tar.gz) and returns its manifest. */
export function checkRelease(dir) {
  if (!existsSync(join(dir, 'manifest.json'))) fail('bad', 'the release is missing manifest.json');
  let m; try { m = JSON.parse(readFileSync(join(dir, 'manifest.json'), 'utf8')); } catch { fail('bad', 'the release manifest is not readable'); }
  if (!VERSION.test(m.version || '')) fail('bad', 'the release has no proper version');
  const tarball = join(dir, `batcave-${m.version}.tar.gz`);
  if (!existsSync(tarball)) fail('bad', `the release is missing batcave-${m.version}.tar.gz`);
  if (sha256(readFileSync(tarball)) !== m.sha256) fail('mismatch', 'the download does not match its manifest. Nothing changed.');
  return { manifest: m, tarball };
}

export const REQUIRED = ['gateway/server.mjs', 'gateway/batcavekey-win.mjs', 'gateway/service-win.mjs', 'gateway/pipes-win.mjs', 'gateway/door.mjs', 'gateway/categories.json', 'gateway/payment-frames.json',
  'cli/batcave.mjs', 'cli/batcave-admin.mjs', 'cli/owner-win.mjs', 'setup/apply-win.mjs', 'setup/batcave-root.mjs', 'setup/hello-win.mjs', 'setup/allow-win.mjs', 'setup/win/BatcaveService.cs', 'skill/SKILL.md', 'addon/manifest.json'];

// ------------------------------------------------------------------------------------------------ Windows itself

const run = (exe, args, o = {}) => spawnSync(exe, args, { encoding: 'utf8', windowsHide: true, timeout: 120000, ...o });
const ps = (script, input = '') => run(join(SYS32, 'WindowsPowerShell', 'v1.0', 'powershell.exe'), ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', script], { input });

/** Windows' C# compiler, part of .NET Framework 4 on every Windows. */
export function csc() {
  const win = process.env.SystemRoot || 'C:\\Windows';
  for (const f of ['Framework64', 'Framework']) { const p = join(win, 'Microsoft.NET', f, 'v4.0.30319', 'csc.exe'); if (existsSync(p)) return p; }
  return null;
}
export function compileHost(src, out) {
  const c = csc(); if (!c) fail('bad', 'the .NET Framework 4 C# compiler (csc.exe) is missing');
  const r = run(c, ['/nologo', '/target:exe', '/optimize', '/out:' + out, '/r:System.ServiceProcess.dll', src]);
  if (r.status !== 0 || !existsSync(out)) fail('bad', 'could not build the service host: ' + (r.stdout + r.stderr).trim().split('\n').slice(-3).join(' '));
}

/** Who signed a program (Authenticode), as Windows checks it: { status, subject }. */
export function signer(path) {
  const r = ps('$p = [Console]::In.ReadToEnd(); $s = Get-AuthenticodeSignature -LiteralPath $p; "$($s.Status)|$($s.SignerCertificate.Subject)"', path);
  const [status, subject = ''] = (r.stdout || '').trim().split('|');
  return { status, subject };
}
export const nodeSigned = path => { const s = signer(path); return s.status === 'Valid' && /(^|, )O=OpenJS Foundation(,|$)/.test(s.subject); };

// batcave codes serve: the gateway listens on the PC's Tailscale address (gateway/codes.mjs, port 47465). Windows' firewall
// blocks that and shows no prompt for a service, so one inbound rule lets it in: TCP to that port only, from Tailscale's
// addresses only, and only for node.exe running in the Batcave service (its service SID; the owner's own node.exe, the
// same file, isn't in the service and doesn't match).
export const CODES_PORT = 47465;
export function firewallArgs(L, add) {
  const name = `name=${L.name} codes (Tailscale)`;
  if (!add) return ['advfirewall', 'firewall', 'delete', 'rule', name];
  return ['advfirewall', 'firewall', 'add', 'rule', name, 'dir=in', 'action=allow', 'protocol=TCP', `localport=${CODES_PORT}`,
    'remoteip=100.64.0.0/10,fd7a:115c:a1e0::/48', `program=${join(L.app, 'node.exe')}`, `service=${L.service}`, 'profile=any', 'enable=yes'];
}
const sc = (...a) => run(join(SYS32, 'sc.exe'), a);
/** The service's state: null if there is no such service, else STOPPED, RUNNING, ... and its exit code. */
// The hourly self-update task, as Windows keeps it: every hour (and at once after the PC was off at that hour), as
// SYSTEM unless told whose, one run at a time, and on battery too: schtasks' own default is mains power only, which left
// a laptop on battery without its updates (seen on a real PC, 30 Dec).
const xmlText = t => String(t).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
export function taskXml(command, args, user = 'S-1-5-18') {
  const principal = user === 'S-1-5-18' ? '<UserId>S-1-5-18</UserId><RunLevel>HighestAvailable</RunLevel>' : `<UserId>${xmlText(user)}</UserId><LogonType>InteractiveToken</LogonType><RunLevel>LeastPrivilege</RunLevel>`;
  return `<?xml version="1.0" encoding="UTF-16"?>
<Task version="1.2" xmlns="http://schemas.microsoft.com/windows/2004/02/mit/task">
  <RegistrationInfo><Description>Batcave: checks for a newer release (once a day) and puts it in</Description></RegistrationInfo>
  <Triggers><TimeTrigger><Repetition><Interval>PT1H</Interval></Repetition><StartBoundary>2026-01-01T00:00:00</StartBoundary><Enabled>true</Enabled></TimeTrigger></Triggers>
  <Principals><Principal id="Author">${principal}</Principal></Principals>
  <Settings>
    <MultipleInstancesPolicy>IgnoreNew</MultipleInstancesPolicy>
    <DisallowStartIfOnBatteries>false</DisallowStartIfOnBatteries>
    <StopIfGoingOnBatteries>false</StopIfGoingOnBatteries>
    <StartWhenAvailable>true</StartWhenAvailable>
    <ExecutionTimeLimit>PT2H</ExecutionTimeLimit>
    <Enabled>true</Enabled>
  </Settings>
  <Actions Context="Author"><Exec><Command>${xmlText(command)}</Command><Arguments>${xmlText(args)}</Arguments></Exec></Actions>
</Task>
`;
}
// A task made before that (mains power only) is put right where it stands: its settings only, so a run under way
// (an update runs inside this task) goes on. 'fixed', 'ok' (already right), or 'failed'.
export function taskOnBattery(name) {
  const i = name.lastIndexOf('\\'), env = { ...process.env, TP: name.slice(0, i + 1) || '\\', TN: name.slice(i + 1) };
  const r = run(join(SYS32, 'WindowsPowerShell', 'v1.0', 'powershell.exe'), ['-NoProfile', '-NonInteractive', '-Command',
    '$t = Get-ScheduledTask -TaskPath $env:TP -TaskName $env:TN -ErrorAction Stop; if ($t.Settings.DisallowStartIfOnBatteries -or $t.Settings.StopIfGoingOnBatteries) { $t.Settings.DisallowStartIfOnBatteries = $false; $t.Settings.StopIfGoingOnBatteries = $false; Set-ScheduledTask -InputObject $t -ErrorAction Stop | Out-Null; \'fixed\' } else { \'ok\' }'], { env });
  const said = (r.stdout || '').trim();
  return r.status === 0 && ['fixed', 'ok'].includes(said) ? said : 'failed';
}

export function serviceState(name) {
  const r = sc('query', name);
  if (/1060/.test(r.stdout) || r.status === 1060) return null;
  const s = /STATE\s*:\s*\d+\s+(\w+)/.exec(r.stdout), x = /WIN32_EXIT_CODE\s*:\s*(\d+)/.exec(r.stdout);
  return s ? { state: s[1], exit: x ? Number(x[1]) : 0 } : null;
}
const sleep = ms => new Promise(r => setTimeout(r, ms));

/** The real Windows: each piece apply and uninstall need. Tests put a stand-in of their own in its place. */
export function system(L) {
  return {
    state: serviceState,
    elevated: () => /S-1-16-(12288|16384)\b/.test(run(join(SYS32, 'whoami.exe'), ['/groups']).stdout || ''),
    owner: () => { const r = ps('[Security.Principal.WindowsIdentity]::GetCurrent().User.Value + "|" + [Security.Principal.WindowsIdentity]::GetCurrent().Name'); const [sid, name] = r.stdout.trim().split('|'); return { sid, name }; },
    sddl: (helper, path) => { const r = run(helper, ['sddl', path]); return r.status === 0 ? r.stdout.trim() : null; },
    dir: (helper, path, sddl) => { const r = run(helper, ['dir', path, sddl]); if (r.status !== 0) fail('acl', (r.stderr || '').trim() || 'could not set ' + path); },
    // The program folder's own access list, never Program Files' inherited one: that gives CREATOR OWNER full control,
    // so when the installer runs as the built-in Administrator (no approval prompt, as on GitHub's machines) that one
    // account, not the administrators, would own and could change every file (found by test/e2e-win.mjs, 30 Dec).
    // Windows and administrators: everything; everyone else (the service, Chrome's sandbox): read and run. Owner:
    // the administrators, on every file in it.
    program(dir, everything = false) {
      const RX = '(OI)(CI)RX', r = run(join(SYS32, 'icacls.exe'), [dir, '/inheritance:r', '/grant:r', '*S-1-5-18:(OI)(CI)F', '*S-1-5-32-544:(OI)(CI)F', `*S-1-5-32-545:${RX}`, `*S-1-15-2-1:${RX}`, `*S-1-15-2-2:${RX}`, '/Q']);
      if (r.status !== 0) fail('acl', 'could not set the access list of ' + dir + ': ' + (r.stdout + r.stderr).trim());
      if (everything && run(join(SYS32, 'icacls.exe'), [dir, '/setowner', '*S-1-5-32-544', '/T', '/C', '/Q'], { timeout: 600000 }).status !== 0) fail('acl', 'could not give the administrators ' + dir);
    },
    rmtree: (helper, path) => { const r = run(helper, ['rmtree', path], { timeout: 600000 }); if (r.status !== 0) fail('acl', (r.stderr || '').trim() || 'could not delete ' + path); },
    async stop(name) {
      if (!serviceState(name)) return;
      sc('stop', name);
      for (let i = 0; i < 60; i++) { const s = serviceState(name); if (!s || s.state === 'STOPPED') return; await sleep(500); }
      fail('service', `the ${name} service did not stop`);
    },
    async start(name, ...params) {
      const r = sc('start', name, ...params);
      if (r.status !== 0 && !/1056/.test(r.stdout)) fail('service', `the ${name} service did not start: ` + r.stdout.trim().split('\n').pop());
    },
    service(name, exe) {   // made once; its settings put right every time
      if (!serviceState(name)) {
        const r = sc('create', name, 'binPath=', `"${exe}"`, 'start=', 'auto', 'obj=', `NT SERVICE\\${name}`, 'DisplayName=', name);
        if (r.status !== 0) fail('service', 'could not make the service: ' + r.stdout.trim());
      } else sc('config', name, 'binPath=', `"${exe}"`, 'start=', 'auto', 'obj=', `NT SERVICE\\${name}`);
      sc('description', name, 'Batcave: signs your agents in to websites without showing them your passwords');
      sc('sidtype', name, 'unrestricted');
      sc('failure', name, 'reset=', '86400', 'actions=', 'restart/5000/restart/10000/restart/60000');
      sc('failureflag', name, '1');
    },
    removeService(name) { if (serviceState(name)) sc('delete', name); },
    task(name, app) {   // the hourly check; never made again once there, since an update runs inside it: only its power rules are put right
      if (run(join(SYS32, 'schtasks.exe'), ['/query', '/tn', name]).status === 0) { taskOnBattery(name); return; }
      const dir = mkdtempSync(join(L.state, 'task-')), file = join(dir, 'task.xml');
      try {
        writeFileSync(file, '\ufeff' + taskXml(`"${join(app, 'node.exe')}"`, `"${join(app, 'setup', 'apply-win.mjs')}" update --background${L.instance ? ' --instance ' + L.instance : ''}`), 'utf16le');
        if (run(join(SYS32, 'schtasks.exe'), ['/create', '/tn', name, '/xml', file, '/f']).status !== 0) return 'the self-update task did not start; batcave repair starts it';
      } finally { rmSync(dir, { recursive: true, force: true }); }
    },
    firewall(add) {   // put in fresh each time (the delete fails quietly when there is none)
      run(join(SYS32, 'netsh.exe'), firewallArgs(L, false));
      if (add && run(join(SYS32, 'netsh.exe'), firewallArgs(L, true)).status !== 0) return 'the firewall rule for batcave codes could not be added; batcave repair adds it';
    },
    removeTask(name) { run(join(SYS32, 'schtasks.exe'), ['/delete', '/tn', name, '/f']); },
    path(dir, add) {   // the machine's PATH, where every new terminal looks
      const r = ps(`$d = [Console]::In.ReadToEnd(); $p = [Environment]::GetEnvironmentVariable('Path', 'Machine'); $parts = @($p -split ';' | Where-Object { $_ -and $_ -ne $d });
        if ('${add ? 1 : 0}' -eq '1') { $parts += $d }; [Environment]::SetEnvironmentVariable('Path', ($parts -join ';'), 'Machine')`, dir);
      if (r.status !== 0) return `could not ${add ? 'add' : 'remove'} ${dir} ${add ? 'to' : 'from'} the PATH`;
    },
    status: (cfg, which) => status(which === 'agents' ? cfg.sock : cfg.adminSock, which),
  };
}

/** What the gateway answers to "status": its answer, null if no gateway is there, 'silent' if it never answered (10 s). */
export function status(sock, which = 'admin') {
  return new Promise(res => {
    let done = false, out = '';
    const end = v => { if (!done) { done = true; clearTimeout(t); c.destroy(); res(v); } };
    const t = setTimeout(() => end('silent'), 10000);
    const c = net.createConnection(door(sock), () => {
      if (which === 'agents') c.write(JSON.stringify({ cmd: 'status', caller: 'updater' }) + '\n');
      else { const r = requestSide(c); r.write(JSON.stringify({ cmd: 'status' }) + '\n'); r.end(); }
    });
    c.on('data', d => { out += d; if (out.length > 100000) end('silent'); });
    c.on('end', () => { try { end(JSON.parse(out)); } catch { end('silent'); } });
    c.on('error', e => end(['ENOENT', 'ECONNREFUSED'].includes(e.code) ? null : 'silent'));
  });
}

// ------------------------------------------------------------------------------------------------ apply

/** What a person reads while this runs: plain lines, or with screen, the "@batcave" marks cli/update.mjs draws. */
function sayer(o) {
  const out = o.out || (l => process.stdout.write(l + '\n'));
  const began = Date.now();
  return {
    step: (id, words) => out(o.screen ? `@batcave step ${id} ${words}` : `  ${words}`),
    ok: words => out(o.screen ? `@batcave ok ${words}` : `        ${words}`),
    note: words => out(o.screen ? `@batcave note ${words}` : `        ${words}`),
    bad: words => out(o.screen ? `@batcave bad ${words}` : `  ${words}`),
    end: (how, kv = {}) => { if (o.screen) out(`@batcave end ${how}` + Object.entries(kv).map(([k, v]) => ` ${k}=${v}`).join('')); },
    seconds: () => Math.round((Date.now() - began) / 1000),
  };
}

// Moves everything in one folder into another, one entry at a time. A program that is running (node.exe, when an update
// runs from it) can be moved this way, though not the folder that holds it; so the program folder itself stays put.
function moveAll(from, to, except = []) {
  mkdirSync(to, { recursive: true });
  for (const f of readdirSync(from)) if (!except.includes(f)) renameSync(join(from, f), join(to, f));
}
const stageName = L => join(L.programFiles, `.${L.name}-stage-${randomBytes(6).toString('hex')}`);
function tidyOld(L) {   // stage folders left by a run that was cut off, or that still held a running node.exe
  for (const f of readdirSync(L.programFiles)) if (f.startsWith(`.${L.name}-stage-`) || f.startsWith(`.${L.name}-removed-`)) { try { rmSync(join(L.programFiles, f), { recursive: true, force: true }); } catch {} }
}

/** config.json: only administrators may have written it (the owner of the file and every account that may change it). */
export function trustedConfig(sys, helper, file) {
  const s = sys.sddl(helper, file);
  if (!s) fail('config', `${file} can't be checked`);
  const owner = /^O:([^D]+)D:/.exec(s)?.[1];
  const ok = new Set(['SY', 'BA', 'S-1-5-18', 'S-1-5-32-544', TRUSTED_INSTALLER]);
  if (!ok.has(owner) || writers(s).some(w => !ok.has(w))) fail('config', `${file} could be changed by an account other than the administrators'`);
  return JSON.parse(readFileSync(file, 'utf8'));
}

export function batcaveCmd(L) {
  return ['@echo off', 'setlocal',
    `set "BATCAVE_APP=${L.app}"`, `set "BATCAVE_SOCK=${L.sock}"`, `set "BATCAVE_DIR=${L.data}"`,
    `"${join(L.app, 'node.exe')}" "${join(L.app, 'cli', 'batcave.mjs')}" %*`, 'exit /b %ERRORLEVEL%', ''].join('\r\n');
}

async function download(url, file, allowFile) {
  if (url.startsWith('file:')) { if (!allowFile) fail('offline', 'refusing a file: address outside a test copy'); copyFileSync(fileURLToPath(url), file); return; }
  if (!url.startsWith('https://')) fail('offline', 'only https downloads');
  const r = await fetch(url, { redirect: 'follow', headers: { 'user-agent': 'batcave-updater' }, signal: AbortSignal.timeout(900000) });
  if (!r.url.startsWith('https://')) fail('offline', 'a download was sent somewhere other than https');
  if (!r.ok) fail('offline', `could not download ${url} (${r.status})`);
  writeFileSync(file, Buffer.from(await r.arrayBuffer()));
}

/**
 * Put the release in <opts.release> in place. opts: release, ownerSid and ownerName (first install:
 * the account of the person who ran the installer, not the administrator who approved it), repair, instance, screen,
 * out (where lines go), and for tests programFiles, programData, sys, cache (a folder of already-downloaded zips).
 * Resolves to { version, was, logins }; throws Refused (with .why) when nothing changed or the old version is back.
 */
export async function applyRelease(opts) {
  const L = layout(opts), sys = opts.sys || system(L), say = sayer(opts);
  if (!sys.elevated()) fail('admin', 'run as an administrator');
  if (!opts.release) fail('bad', '--release <dir> is required');
  mkdirSync(L.programFiles, { recursive: true }); tidyOld(L);
  const installed = existsSync(join(L.app, 'config.json')) && existsSync(join(L.app, 'BatcaveService.exe'));
  let cfg;
  if (installed) cfg = trustedConfig(sys, join(L.app, 'BatcaveService.exe'), join(L.app, 'config.json'));
  else {
    if (!SID.test(opts.ownerSid || '')) fail('bad', 'the owner\'s account (--owner-sid) is needed for a first install');
    cfg = { owner: { sid: opts.ownerSid, name: String(opts.ownerName || '') }, releases: opts.releases || (L.instance ? '' : RELEASES) };
  }
  cfg = { name: 'batcave', instance: L.instance, service: L.service, serviceSid: L.serviceSid, app: L.app, data: L.data, state: L.state,
    downloads: L.downloads, sock: L.sock, adminSock: L.adminSock, chrome: join(L.app, 'chrome', 'chrome-win64', 'chrome.exe'),
    owner: cfg.owner, releases: cfg.releases ?? RELEASES };
  if (!SID.test(cfg.owner?.sid || '')) fail('config', 'config.json names no owner');

  const STAGE = stageName(L); mkdirSync(STAGE); sys.program(STAGE);   // before anything is put in it
  let settled = false, keepChrome = false, was = '', cur = '';
  const oldDir = join(STAGE, 'old'), appDir = join(STAGE, 'app');
  const putBackFiles = () => {   // the old version's files back in the program folder (with the Chrome it kept)
    if (existsSync(L.app)) moveAll(L.app, join(STAGE, 'failed'));
    if (keepChrome && existsSync(join(STAGE, 'failed', 'chrome'))) renameSync(join(STAGE, 'failed', 'chrome'), join(oldDir, 'chrome'));
    moveAll(oldDir, L.app);
  };
  try {
    say.step('release', 'Checking the release');
    for (const f of readdirSync(opts.release)) if (/^(manifest\.json|batcave-\d+\.\d+\.\d+\.tar\.gz)$/.test(f)) copyFileSync(join(opts.release, f), join(STAGE, f));
    if (installed) cur = readFileSync(join(L.app, 'VERSION'), 'utf8').trim();
    const { manifest: m, tarball } = checkRelease(STAGE);
    const V = m.version;
    if (installed && !(newer(V, cur) || (opts.repair && V === cur))) fail('older', `${V} is not newer than the installed ${cur}. Nothing changed.`);
    const src = join(STAGE, 'src'); writeEntries(untar(readFileSync(tarball)), src);
    for (const f of REQUIRED) if (!existsSync(join(src, ...f.split('/')))) fail('bad', `the release is missing ${f}. Nothing changed.`);
    if (cur && cur !== V) was = cur;
    say.ok(`Batcave ${was ? was + ' to ' : ''}${V}, matches its checksum`);

    say.step('parts', 'Checking Node.js and Chrome for Testing');
    const { node, chrome } = pins(m);
    mkdirSync(appDir);
    const oldNode = join(L.app, 'node.exe');
    if (existsSync(oldNode) && run(oldNode, ['--version']).stdout?.trim() === node.version) copyFileSync(oldNode, join(appDir, 'node.exe'));
    else {
      say.note(`downloading Node.js ${node.version}`);
      const zip = join(STAGE, 'node.zip'), cached = opts.cache && join(opts.cache, node.url.split('/').pop());
      if (cached && existsSync(cached)) copyFileSync(cached, zip); else await download(node.url, zip);
      const z = readFileSync(zip);
      if (sha256(z) !== node.sha256) fail('mismatch', 'the Node.js download does not match. Nothing changed.');
      const inner = node.url.split('/').pop().replace(/\.zip$/, '') + '/node.exe';
      if (unzip(z, n => n === inner && join(appDir, 'node.exe')) !== 1) fail('node', 'the Node.js download has no node.exe. Nothing changed.');
    }
    if (!(opts.nodeSigned || nodeSigned)(join(appDir, 'node.exe'))) fail('node', 'Node.js is not the OpenJS Foundation\'s signed build. Nothing changed.');
    const chromeHere = join(L.app, 'chrome', 'chrome-win64');
    if (existsSync(join(chromeHere, `${chrome.version}.manifest`)) && existsSync(join(chromeHere, 'chrome.exe'))) {
      keepChrome = true; say.note(`keeping the batcave's own Chrome ${chrome.version}`);
    } else {
      say.note(`downloading Chrome for Testing ${chrome.version}`);
      const zip = join(STAGE, 'chrome.zip'), cached = opts.cache && join(opts.cache, 'chrome-win64.zip');
      if (cached && existsSync(cached)) copyFileSync(cached, zip); else await download(chrome.url, zip);
      const z = readFileSync(zip);
      if (sha256(z) !== chrome.sha256) fail('mismatch', 'the Chrome for Testing download does not match. Nothing changed.');
      const to = join(appDir, 'chrome');
      unzip(z, n => n.startsWith('chrome-win64/') && join(to, ...n.split('/').filter(Boolean)));
      rmSync(zip);
      if (!existsSync(join(to, 'chrome-win64', 'chrome.exe'))) fail('chrome', 'the Chrome for Testing download has no chrome.exe. Nothing changed.');
    }
    say.ok('both match what the release pins');

    say.step('program', `Getting Batcave ${V} ready`);
    for (const d of ['gateway', 'cli', 'skill', 'addon', 'setup']) cpSync(join(src, d), join(appDir, d), { recursive: true });
    mkdirSync(join(appDir, 'release'));
    for (const f of ['manifest.json', `batcave-${V}.tar.gz`]) copyFileSync(join(STAGE, f), join(appDir, 'release', f));   // for batcave repair
    writeFileSync(join(appDir, 'VERSION'), V + '\n');
    writeFileSync(join(appDir, 'config.json'), JSON.stringify(cfg, null, 2) + '\n');
    mkdirSync(join(appDir, 'bin')); writeFileSync(join(appDir, 'bin', 'batcave.cmd'), batcaveCmd(L));
    (opts.compile || compileHost)(join(appDir, 'setup', 'win', 'BatcaveService.cs'), join(appDir, 'BatcaveService.exe'));
    const helper = join(L.app, 'BatcaveService.exe');

    say.step('swap', `Putting Batcave ${V} in place and starting it`);
    // How many logins the old version holds, to see afterwards that none went missing (up to three tries).
    let before = null, uncounted = false;
    if (installed) for (let i = 0; i < 3; i++) { const s = await sys.status(cfg); uncounted = s === 'silent'; if (!uncounted) { before = s ? s.logins : null; break; } }
    if (uncounted) say.note('the saved logins could not be counted before this (Batcave took the call and did not answer), so the check that none went missing is off this time');
    let after = null;
    const putBack = async () => { await sys.stop(L.service).catch(() => {}); putBackFiles(); await sys.start(L.service).catch(() => {}); };
    const rollback = async why => {
      say.bad(`The new version did not answer with every login (before: ${before ?? 'none'}, after: ${after ?? 'none'})${why ? ': ' + why : ''}`);
      if (!installed) { settled = true; fail('broken', 'Batcave did not start. Its log is in ' + join(L.data, 'gateway.err') + ' (readable as SYSTEM). Run the installer again.'); }
      say.step('back', 'Putting the old version back');
      await putBack(); settled = true;
      const s = await answers(sys, cfg, cur, opts.answerMs);
      if (s) fail('kept', `Batcave ${V} did not start, so ${cur} is running again${before != null && s.logins < before ? `, but it answers with ${s.logins} saved logins: there were ${before} before` : ''}.`);
      fail('broken', 'The old version did not answer either. Run: batcave repair');
    };
    await sys.stop(L.service);
    if (installed) moveAll(L.app, oldDir, keepChrome ? ['chrome'] : []);
    try {
      moveAll(appDir, L.app); sys.program(L.app, true);
      // The folders: made with their access lists, or given them again; only the folders themselves, never what is in them.
      const ids = { svc: L.serviceSid, owner: cfg.owner.sid };
      for (const [kind, path] of [['root', L.root], ['data', L.data], ['state', L.state], ['downloads', L.downloads]]) sys.dir(helper, path, folderSddl(kind, ids));
      sys.service(L.service, helper);
      await sys.start(L.service);
    } catch (e) { await rollback(e.message); }
    say.step('answer', `Waiting for Batcave ${V} to answer`);
    const s = await answers(sys, cfg, V, opts.answerMs);
    if (!s) await rollback();
    after = s.logins;
    if (before != null && after < before) await rollback();
    settled = true;
    say.ok(`it answers: ${after} saved logins`);
    const notes = [sys.task(L.task, L.app), sys.path(join(L.app, 'bin'), true), sys.firewall(true)].filter(Boolean);
    for (const n of notes) say.note('Note: ' + n);
    if (was) say.end('updated', { from: was, to: V, logins: after, ...(uncounted ? { uncounted: 1 } : {}) });
    else if (cur) say.end('repaired', { version: V, logins: after, ...(uncounted ? { uncounted: 1 } : {}) });
    if (!opts.screen) (opts.out || console.log)(`  Batcave ${V} is in place${was ? ` (it was ${was})` : ''}: ${after} saved logins. It took ${say.seconds()}s.`);
    return { version: V, was, logins: after };
  } catch (e) {
    if (e instanceof Refused) say.end(e.why);
    throw e;
  } finally {
    // The stage goes, but never with the only copy of a working Batcave in it.
    if (!settled && existsSync(oldDir) && readdirSync(oldDir).length) {
      try { putBackFiles(); } catch { say.bad(`the old version could not be put back. It is kept in ${oldDir}`); }
    }
    if (!existsSync(oldDir) || !readdirSync(oldDir).length) { try { rmSync(STAGE, { recursive: true, force: true }); } catch {} }   // a running node.exe in it: tidied next time
  }
}

async function answers(sys, cfg, version, ms = 60000) {   // up to a minute for the gateway to answer, with that version
  for (const end = Date.now() + ms; Date.now() < end; await sleep(1000)) {
    const s = await sys.status(cfg);
    if (s && s !== 'silent' && (!version || s.version === version) && Number.isInteger(s.logins)) return s;
  }
  return null;
}

// ------------------------------------------------------------------------------------------------ update, repair, uninstall

function installedConfig(opts) {
  const L = layout(opts), sys = opts.sys || system(L);
  if (!sys.elevated()) fail('admin', 'run as an administrator');
  if (!existsSync(join(L.app, 'config.json'))) fail('bad', `${L.app} is not an installed batcave`);
  return { L, sys, cfg: trustedConfig(sys, join(L.app, 'BatcaveService.exe'), join(L.app, 'config.json')) };
}
const logTo = L => line => { try { mkdirSync(L.state, { recursive: true }); appendFileSync(join(L.state, 'update.log'), `${new Date().toISOString().replace(/\.\d+Z$/, 'Z')} ${line}\n`); } catch {} };

/** batcave updates on|off: whether the hourly task updates by itself. */
export function updates(on, opts = {}) {
  const { L } = installedConfig(opts);
  if (on) { rmSync(join(L.state, 'updates-off'), { force: true }); return 'Self-updates are on.'; }
  writeFileSync(join(L.state, 'updates-off'), ''); return 'Self-updates are off. batcave update still updates when you ask.';
}

/** batcave repair: the installed release put in place again, as it is. */
export function repair(opts = {}) {
  const { L } = installedConfig(opts);
  return applyRelease({ ...opts, release: join(L.app, 'release'), repair: true });
}

function takeLock(L) {
  const lock = join(L.state, 'lock');
  try { mkdirSync(lock); return () => rmSync(lock, { recursive: true, force: true }); }
  catch {
    if (Date.now() - statSync(lock).mtimeMs < 3600e3) return null;   // older than an hour: left by one that was cut off
    utimesSync(lock, new Date(), new Date()); return () => rmSync(lock, { recursive: true, force: true });
  }
}

/**
 * batcave update (mode ''), the installer on an installed PC ('or-repair') and the hourly task ('background'): the newest
 * release on GitHub, if it is newer. The new release's own apply-win.mjs does the work, once the download matches its
 * manifest. Resolves to what happened: newest, updated, off, busy, later.
 */
export async function update(opts = {}) {
  const { L, sys, cfg } = installedConfig(opts), log = logTo(L), mode = opts.mode || '', say = sayer(opts);
  mkdirSync(L.state, { recursive: true });
  if (mode === 'background') {
    if (existsSync(join(L.state, 'updates-off'))) return 'off';
    try { if (Date.now() - statSync(join(L.state, 'checked')).mtimeMs < 1200 * 60e3) return 'later'; } catch {}   // once a day is enough
    // Never in the middle of an agent's work: only with no tab open, or after 30 minutes with no command. A gateway that
    // takes the call and doesn't answer three hours running is doing nobody's work: then the update goes on.
    const s = await sys.status(cfg, 'agents'), silentFile = join(L.state, 'silent');
    if (s === 'silent') {
      const quiet = Number(existsSync(silentFile) ? readFileSync(silentFile, 'utf8') : 0) || 0;
      if (quiet < 3) { writeFileSync(silentFile, String(quiet + 1)); log(`the gateway took the call and did not answer: no update this hour (${quiet + 1} of 3 in a row)`); return 'later'; }
      log('the gateway has not answered for three hours in a row: going on');
    }
    rmSync(silentFile, { force: true });
    if (s && s !== 'silent' && s.tabs > 0 && s.idle < 1800) return 'later';
  }
  const unlock = opts.lockHeld ? () => {} : takeLock(L);   // the owner side (setup/batcave-root.mjs) holds STATE\lock already
  if (!unlock) { say.end('busy'); if (mode === 'background') return 'busy'; fail('busy', 'Another update or repair is running; try again in a few minutes.'); }
  const W = join(L.state, 'dl-' + randomBytes(6).toString('hex')); mkdirSync(W);
  try {
    say.step('ask', 'Asking GitHub for the newest version');
    const rel = cfg.releases || RELEASES, local = rel.startsWith('file:');
    if (local && !L.instance) fail('offline', 'only a test copy reads releases from a folder');
    try { await download(`${rel}/latest/download/manifest.json`, join(W, 'manifest.json'), local); }
    catch (e) { log(`could not reach ${rel}`); throw e instanceof Refused ? e : new Refused('offline', `could not reach ${rel}`); }
    writeFileSync(join(L.state, 'checked'), '');
    const v = JSON.parse(readFileSync(join(W, 'manifest.json'), 'utf8')).version, now = readFileSync(join(L.app, 'VERSION'), 'utf8').trim();
    if (!VERSION.test(v || '')) fail('bad', 'the latest release has no proper version');
    if (!newer(v, now)) {
      if (mode === 'or-repair') { say.note(`Batcave ${now} is the newest; repairing it.`); unlock(); return (await repair(opts)) && 'repaired'; }
      say.end('newest', { version: now }); if (!opts.screen) (opts.out || console.log)(`Batcave ${now} is the newest.`); return 'newest';
    }
    say.ok(`Batcave ${v} is out`);
    say.step('download', `Downloading Batcave ${v}`);
    const T = `batcave-${v}.tar.gz`;
    try { await download(`${rel}/download/v${v}/${T}`, join(W, T), local); } catch (e) { log(`could not download ${v}`); throw e; }
    if (sha256(readFileSync(join(W, T))) !== JSON.parse(readFileSync(join(W, 'manifest.json'), 'utf8')).sha256) {
      log(`refused ${v}: the download does not match its manifest`); fail('mismatch', 'the download does not match its manifest');
    }
    say.ok('it matches its manifest');
    // The new release's own apply step runs; it checks everything again.
    const x = join(W, 'x'); writeEntries(untar(readFileSync(join(W, T))), x);
    const args = [join(x, 'setup', 'apply-win.mjs'), 'apply', '--release', W, ...(L.instance ? ['--instance', L.instance] : []), ...(opts.screen ? ['--screen'] : [])];
    const code = opts.runApply ? await opts.runApply(x, W)   // tests: the new release's apply, in this process with their stand-in Windows
      : await new Promise(y => { const p = spawn(join(L.app, 'node.exe'), args, { stdio: 'inherit', windowsHide: true }); p.on('exit', c => y(c ?? 1)); p.on('error', () => y(1)); });
    if (code === 0) { log(`updated ${now} -> ${v}`); return 'updated'; }
    log(`update to ${v} failed; ${now} kept`); fail('kept', `the update to ${v} did not go in; ${now} is kept`);
  } finally { rmSync(W, { recursive: true, force: true }); unlock(); }
}

/**
 * batcave uninstall: the service, the task, the TPM key (as the service account, which owns it: the service started once
 * with "forget"), every file, the PATH entry. opts.yes must be true (the caller asked the owner to type DELETE).
 */
export async function uninstallAll(opts = {}) {
  if (opts.yes !== true) fail('bad', 'uninstall needs yes: true (after the owner typed DELETE)');
  const { L, sys } = installedConfig(opts), say = sayer(opts);
  let keyGone = true;
  if (serviceStateOf(sys, L.service)) {
    await sys.stop(L.service);
    try {
      await sys.start(L.service, 'forget');
      let s; for (let i = 0; i < 120; i++) { s = sys.state(L.service); if (!s || s.state === 'STOPPED') break; await sleep(500); }
      keyGone = !!s && s.state === 'STOPPED' && s.exit === 0;
    } catch { keyGone = false; }
  }
  if (!keyGone) say.note('Note: the batcave\'s TPM key could not be removed. The batcave can\'t be opened without its files, which are deleted now.');
  await sys.stop(L.service).catch(() => {});
  sys.removeService(L.service); sys.removeTask(L.task); sys.path(join(L.app, 'bin'), false); sys.firewall(false);
  // Deleted with Windows' backup rights (administrators can't open the batcave's own folder otherwise), and a junction
  // or link is taken away without going into it (BatcaveService.exe rmtree; test/win-install.mjs plants one to check).
  if (existsSync(L.root)) sys.rmtree(join(L.app, 'BatcaveService.exe'), L.root);
  const away = join(L.programFiles, `.${L.name}-removed-${randomBytes(6).toString('hex')}`);
  tidyOld(L);   // stage folders an earlier run could not delete
  moveAll(L.app, away); rmSync(L.app, { recursive: true, force: true });
  try { rmSync(away, { recursive: true, force: true }); }
  catch {   // this node.exe is running from it: a moment after this process ends, Windows' own cmd deletes it
    spawn(join(SYS32, 'cmd.exe'), ['/d', '/c', `ping -n 4 127.0.0.1 >nul & rmdir /s /q "${away}"`], { detached: true, stdio: 'ignore', windowsHide: true, windowsVerbatimArguments: true }).unref();
  }
  say.end('removed');
  return 'Batcave is removed, with every password that was in it.';
}
const serviceStateOf = (sys, name) => (sys.state || serviceState)(name);

// ------------------------------------------------------------------------------------------------ for the owner side

// setup/batcave-root.mjs (the owner's elevated commands) calls these with { app, data, state, downloads, mode, say, warn,
// test }, mode one of update | repair | background | uninstall, having asked the owner (DELETE for an uninstall) and
// taken STATE\lock. Each resolves to an exit code. With release (the installer, the update's new apply step, tests),
// apply puts that release in place and resolves as applyRelease does.
function fromOwnerSide(opts) {
  const programFiles = dirname(opts.app), name = opts.app.slice(programFiles.length + 1), m = /^Batcave(?:-([a-z][a-z0-9]{0,11}))?$/.exec(name);
  if (!m) throw new Refused('bad', `${opts.app} is not where Batcave installs`);
  const L = layout({ instance: m[1] || '', programFiles, programData: dirname(dirname(opts.data || '')) });
  for (const k of ['data', 'state', 'downloads']) if (opts[k] && resolve(opts[k]).toLowerCase() !== resolve(L[k]).toLowerCase()) throw new Refused('bad', `${k} is not where Batcave keeps it (${L[k]})`);
  const line = f => t => f && f(String(t));
  return { instance: L.instance, programFiles, programData: L.programData, out: line(opts.say), warn: line(opts.warn), sys: opts.sys, lockHeld: true };
}
async function asCode(opts, job) {
  try { const r = await job(fromOwnerSide(opts)); if (typeof r === 'string' && /\s/.test(r) && opts.say) opts.say(r); return 0; }
  catch (e) { (opts.warn || console.error)('Batcave: ' + e.message); return opts.mode === 'background' && e instanceof Refused && ['offline', 'busy'].includes(e.why) ? 0 : 1; }
}
export function apply(opts) {
  if (opts.release) return applyRelease(opts);
  if (opts.mode === 'repair') return asCode(opts, o => repair(o));
  if (opts.mode === 'update' || opts.mode === 'background') return asCode(opts, o => update({ ...o, mode: opts.mode === 'background' ? 'background' : '' }));
  if (opts.mode === 'uninstall') return uninstall(opts);
  return Promise.resolve(1);
}
export function uninstall(opts) {
  if (opts.yes === true && !opts.app) return uninstallAll(opts);
  return asCode(opts, o => uninstallAll({ ...o, yes: true }));   // the owner side asked for DELETE before calling this
}

// ------------------------------------------------------------------------------------------------ the command

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const a = process.argv.slice(2), cmd = a.shift(), opt = {};
  for (let i = 0; i < a.length; i++) {
    const k = a[i];
    if (['--release', '--instance', '--owner-sid', '--owner-name', '--releases', '--cache'].includes(k)) opt[k.slice(2).replace(/-(\w)/g, (_, c) => c.toUpperCase())] = a[++i];
    else if (k === '--repair') opt.repair = true; else if (k === '--screen') opt.screen = true; else if (k === '--yes') opt.yes = true;
    else if (k === '--background') opt.mode = 'background'; else if (k === '--or-repair') opt.mode = 'or-repair';
    else if (k === 'on' || k === 'off') opt.on = k === 'on';
    else { console.error('Batcave: unknown option ' + k); process.exit(2); }
  }
  const sys = { ...system(layout(opt)), state: serviceState };
  const jobs = { apply: () => applyRelease({ ...opt, sys }), update: () => update({ ...opt, sys }), repair: () => repair({ ...opt, sys }),
    uninstall: () => uninstallAll({ ...opt, sys }), updates: async () => { if (opt.on === undefined) throw new Refused('bad', 'usage: updates on|off'); return updates(opt.on, { ...opt, sys }); } };
  if (!jobs[cmd]) { console.error('usage: apply-win.mjs apply | update | repair | uninstall --yes | updates on|off'); process.exit(2); }
  jobs[cmd]().then(r => { if (typeof r === 'string' && /\s/.test(r)) console.log(r); }, e => {
    if (opt.mode === 'background' && e instanceof Refused) { process.exit(1); }
    console.error('Batcave: ' + e.message); process.exit(1);
  });
}
