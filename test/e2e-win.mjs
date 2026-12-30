// End to end on Windows, as an administrator: the installer and the installed product, on a test copy of Batcave
// (instance t: service Batcave-t, its own folders, task and command) that never touches a real Batcave. The Mac's is
// test/e2e.sh. Runs on GitHub's Windows machines (the e2e job of .github/workflows/test.yml), which run as an administrator.
//   TEST_DIR=<empty folder> CACHE_DIR=<folder with node-<pin>-win-x64.zip and chrome-win64.zip> node test/e2e-win.mjs
// Checks the walls, self-updates (a newer release taken, keeping every saved login; one that doesn't match its manifest,
// an older one and a broken one refused or rolled back; waits while an agent works; the off switch; once a day), repair,
// the installer run again, and that uninstall leaves nothing. No public website: sign-in itself is tested against local
// test sites in the other suites, and a site that is down would fail this for nothing.
// A runner has no TPM: the test copy's service gets BATCAVEKEY_SOFTWARE=1 (a software key, which says so in its label),
// set on its service before the first install starts it.
import { spawnSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import * as W from '../setup/apply-win.mjs';
import { makeRelease } from './win-release.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const S32 = n => join(process.env.SystemRoot || 'C:\\Windows', 'System32', n);
if (process.platform !== 'win32') { console.log('SKIP e2e-win: Windows only'); process.exit(0); }
if (!W.system(W.layout()).elevated()) { console.log('SKIP e2e-win: needs an administrator (it runs on GitHub\'s Windows machines)'); process.exit(0); }
const DIR = process.env.TEST_DIR, CACHE = process.env.CACHE_DIR;
if (!DIR || !CACHE) { console.error('set TEST_DIR and CACHE_DIR'); process.exit(2); }
const PIN = Object.fromEntries(readFileSync(join(ROOT, 'tools/node.pin'), 'utf8').split('\n').filter(l => /^[A-Z_0-9]+=/.test(l)).map(l => l.split('=')));

const SITE = 'https://login.e2e.example', TUSER = 'e2e@example.com', TPASS = 'e2e-not-a-real-password';   // a saved login: never typed anywhere here
const L = W.layout({ instance: 't' }), APP = L.app, CMD = join(APP, 'bin', 'batcave.cmd');
const TR = join(process.env.ProgramData, 'Batcave-trel');   // the test releases (a real install downloads them from GitHub instead)

let passes = 0, fails = 0; const outs = [];
const check = (name, ok, detail = '') => { if (ok) passes++; else fails++; console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${detail && !ok ? '  ' + String(detail).slice(0, 400) : ''}`); };
const run = (exe, args, input, env = process.env) => { const r = spawnSync(exe, args, { encoding: 'utf8', input, env, windowsHide: true, timeout: 900000 }); const o = (r.stdout || '') + (r.stderr || ''); outs.push(o); return { code: r.status, out: o }; };
const vt = (...a) => {   // batcave.cmd, as an agent runs it: its path has a space, so cmd gets the whole line quoted once more
  const r = spawnSync(S32('cmd.exe'), ['/d', '/s', '/c', `""${CMD}" ${a.map(x => `"${x}"`).join(' ')}"`], { encoding: 'utf8', windowsHide: true, windowsVerbatimArguments: true, timeout: 120000 });
  r.out = (r.stdout || '') + (r.stderr || ''); outs.push(r.out); try { return JSON.parse(r.out.trim().split('\n').pop()); } catch { return { raw: r.out }; } };
// The owner's commands, as the owner side runs them underneath once Windows has approved (setup/batcave-root.mjs): the
// owner's tool for a login, the installer for the rest. The owner side itself wants a person at a console, and a copy
// in Program Files never takes typed answers, so it isn't run here (the Mac's e2e does the same).
const ownerTool = (input, ...a) => run(join(APP, 'node.exe'), [join(APP, 'cli', 'batcave-admin.mjs'), ...a], input, { ...process.env, BATCAVE_DIR: L.data, BATCAVE_APP: APP });
const installer = (...a) => run(join(APP, 'node.exe'), [join(APP, 'setup', 'apply-win.mjs'), ...a, '--instance', 't']);
const background = () => installer('update', '--background');
const helperExe = () => join(APP, 'BatcaveService.exe');
const ver = () => { try { return readFileSync(join(APP, 'VERSION'), 'utf8').trim(); } catch { return 'none'; } };
const closeAll = () => { for (const t of vt('tabs').tabs || []) vt('close', `tab=${t.tab}`); };
const serve = dir => { mkdirSync(join(TR, 'latest', 'download'), { recursive: true }); writeFileSync(join(TR, 'latest', 'download', 'manifest.json'), readFileSync(join(dir, 'manifest.json'))); /* contents only: copyFileSync is refused in the locked folder */ rmSync(join(L.state, 'checked'), { force: true }); };
const svcEnv = () => run(S32('reg.exe'), ['add', `HKLM\\SYSTEM\\CurrentControlSet\\Services\\${L.service}`, '/v', 'Environment', '/t', 'REG_MULTI_SZ', '/d', 'BATCAVEKEY_SOFTWARE=1', '/f']);
function cleanUp() {
  if (existsSync(join(APP, 'setup', 'apply-win.mjs'))) run(join(APP, 'node.exe'), [join(APP, 'setup', 'apply-win.mjs'), 'uninstall', '--yes', '--instance', 't']);
  if (W.serviceState(L.service)) run(S32('sc.exe'), ['delete', L.service]);
  rmSync(TR, { recursive: true, force: true });
}
cleanUp();   // a run cut off before

// ---- The test releases: 0.0.1, 0.0.2, a broken 0.0.3, 0.0.6, and a 0.0.6 manifest that no longer matches its tarball.
mkdirSync(DIR, { recursive: true });
const opt = { root: ROOT, pin: PIN, chromeSha: PIN.CHROME_WIN_SHA256 }, REL = join(DIR, 'rel');
for (const v of ['0.0.1', '0.0.2', '0.0.6']) makeRelease(REL, v, opt);
makeRelease(REL, '0.0.3', { ...opt, broken: true });
cpSync(REL, TR, { recursive: true });
const tampered = join(TR, 'tampered'); mkdirSync(tampered);
writeFileSync(join(tampered, 'manifest.json'), readFileSync(join(TR, 'download', 'v0.0.6', 'manifest.json'), 'utf8').replace(/"sha256":"[0-9a-f]{64}"/, `"sha256":"${'0'.repeat(64)}"`));
const rel = v => join(TR, 'download', 'v' + v);
serve(rel('0.0.1'));

try {
  console.log('== the install');
  const me = run(S32('whoami.exe'), ['/user', '/fo', 'csv', '/nh']).out.trim().split(',').map(s => s.replace(/"/g, ''));
  // The service made first, with the software key in its environment; the install then sets everything else on it.
  run(S32('sc.exe'), ['create', L.service, 'binPath=', S32('cmd.exe'), 'start=', 'demand', 'obj=', `NT SERVICE\\${L.service}`]); svcEnv();
  let r = run(process.execPath, [join(ROOT, 'setup', 'apply-win.mjs'), 'apply', '--release', rel('0.0.1'), '--instance', 't', '--owner-sid', me[1], '--owner-name', me[0],
    '--releases', pathToFileURL(TR).href, '--cache', CACHE]);
  check('version 0.0.1 installed', ver() === '0.0.1', r.out.split('\n').slice(-6).join(' | '));
  const qc = run(S32('sc.exe'), ['qc', L.service]).out;
  check('the service runs as its own account, NT SERVICE\\Batcave-t, and starts with Windows', /SERVICE_START_NAME\s*:\s*NT SERVICE\\Batcave-t/i.test(qc) && /AUTO_START/.test(qc), qc);
  const sddl = p => run(S32('WindowsPowerShell\\v1.0\\powershell.exe'), ['-NoProfile', '-Command', `(Get-Acl -LiteralPath '${p}').Sddl`]).out.trim();
  const appW = W.writers(sddl(APP)), TI = 'S-1-5-80-956008885-3418522649-1831038044-1853292631-2271478464';
  check('only Windows and administrators can change the program', appW.length > 0 && appW.every(s => ['SY', 'BA', 'S-1-5-18', 'S-1-5-32-544', TI].includes(s)), appW.join());
  // The batcave folder: only Windows and the service. An administrator can't even read its list; one with backup rights
  // switched on (as on GitHub's machines) can, and then it must name those two and nobody else.
  const dataSddl = run(helperExe(), ['sddl', L.data]).out.trim(), dataIds = W.aces(dataSddl).map(a => a.sid);
  check('the batcave folder is the service\'s and Windows\' alone', !/^O:/.test(dataSddl) || (dataIds.length > 0 && dataIds.every(x => ['SY', 'S-1-5-18', L.serviceSid].includes(x))), dataSddl);
  const pids = run(S32('WindowsPowerShell\\v1.0\\powershell.exe'), ['-NoProfile', '-Command', `Get-CimInstance Win32_Process | Where-Object { $_.ExecutablePath -like '${APP}\\*' } | ForEach-Object ProcessId`]).out.split(/\s+/).filter(Boolean);
  const listens = run(S32('netstat.exe'), ['-ano', '-p', 'TCP']).out.split('\n').filter(l => /LISTENING/.test(l) && pids.includes(l.trim().split(/\s+/).pop()));
  check('nothing the batcave runs listens on a network port', pids.length > 0 && !listens.length, `processes ${pids.join()}; ${listens.join(' | ')}`);
  let st = vt('status'); check('you reach the gateway', st.version === '0.0.1', JSON.stringify(st));
  const task = run(S32('WindowsPowerShell\\v1.0\\powershell.exe'), ['-NoProfile', '-Command', `$t = Get-ScheduledTask -TaskPath '\\${L.name}\\' -TaskName Update; "$($t.State) $(-not $t.Settings.DisallowStartIfOnBatteries) $(-not $t.Settings.StopIfGoingOnBatteries)"`]).out.trim();
  check('the hourly self-update task is there, and runs on battery', task === 'Ready True True', task);
  const chromeBorn = () => { try { return statSync(join(APP, 'chrome', 'chrome-win64', 'chrome.exe')).birthtimeMs; } catch { return 0; } };
  const CH0 = chromeBorn();

  r = ownerTool(TPASS, 'add', SITE, TUSER); st = vt('status');
  check('the owner saves a login', st.logins === 1, `${JSON.stringify(st)} | ${r.out.trim()}`);

  console.log('== self-update');
  serve(rel('0.0.2')); r = installer('update');
  check('a newer release is installed', ver() === '0.0.2', r.out.split('\n').slice(-4).join(' | '));
  check('the update kept the batcave\'s own Chrome', CH0 && chromeBorn() === CH0);
  st = vt('status'); check('every login kept across the update, and the gateway answers', st.logins === 1 && st.version === '0.0.2', JSON.stringify(st));
  serve(tampered); r = installer('update');
  check('a download that doesn\'t match its manifest is refused', ver() === '0.0.2' && /does not match its manifest/.test(r.out), r.out.split('\n').slice(-3).join(' | '));
  serve(rel('0.0.1')); r = installer('update');
  check('an older release is not installed', ver() === '0.0.2', r.out.split('\n').slice(-3).join(' | '));
  r = installer('apply', '--release', rel('0.0.1'));
  check('apply refuses a downgrade outright', ver() === '0.0.2' && r.code !== 0, r.out.split('\n').slice(-3).join(' | '));
  serve(rel('0.0.3')); r = installer('update'); st = vt('status');
  check('a broken release is rolled back, the old one answers', ver() === '0.0.2' && st.version === '0.0.2', `${JSON.stringify(st)} | ${r.out.split('\n').slice(-3).join(' | ')}`);

  console.log('== self-update in the background');
  serve(rel('0.0.6')); vt('open', 'url=https://example.com/'); background();
  check('waits while an agent has a tab open and is active', ver() === '0.0.2');
  closeAll(); installer('updates', 'off'); rmSync(join(L.state, 'checked'), { force: true }); background();
  check('updates off: the background check does nothing', ver() === '0.0.2');
  installer('updates', 'on'); rmSync(join(L.state, 'checked'), { force: true }); r = background();
  check('with no tab open, the background check updates', ver() === '0.0.6', r.out.split('\n').slice(-3).join(' | '));
  background();
  const log = (() => { try { return readFileSync(join(L.state, 'update.log'), 'utf8'); } catch { return ''; } })();
  check('it checks at most once a day', Date.now() - statSync(join(L.state, 'checked')).mtimeMs < 300000 && (log.match(/updated /g) || []).length === 2, log.split('\n').slice(-3).join(' | '));
  r = installer('repair'); st = vt('status');
  check('repair puts the same version back and keeps every login', st.version === '0.0.6' && st.logins === 1 && st.locked === false, JSON.stringify(st));
  r = installer('update', '--or-repair'); st = vt('status');
  check('the installer run again on the newest version: repairs, every login kept', /repairing/i.test(r.out) && st.version === '0.0.6' && st.logins === 1, `${JSON.stringify(st)} | ${r.out.split('\n').slice(-3).join(' | ')}`);

  console.log('== the password never leaves the batcave');
  const stateFiles = existsSync(L.state) ? readdirSync(L.state, { recursive: true }).map(f => join(L.state, String(f))).filter(f => { try { return statSync(f).isFile(); } catch { return false; } }) : [];
  const found = [...stateFiles.filter(f => { const t = readFileSync(f, 'latin1'); return t.includes(TPASS); }),
    ...(outs.some(o => o.includes(TPASS)) ? ['a command\'s output'] : [])];
  check('the saved password is in no reply and no update file', !found.length, found.join(', '));
} finally {
  console.log('== uninstall');
  const r = installer('uninstall', '--yes');
  const left = [APP, L.root].filter(p => existsSync(p));
  if (W.serviceState(L.service)) left.push('the service');
  if (run(S32('schtasks.exe'), ['/query', '/tn', L.task]).code === 0) left.push('the task');
  if ((run(S32('reg.exe'), ['query', 'HKLM\\SYSTEM\\CurrentControlSet\\Control\\Session Manager\\Environment', '/v', 'Path']).out).includes(APP)) left.push('the PATH entry');
  if (/Rule Name/.test(run(S32('netsh.exe'), ['advfirewall', 'firewall', 'show', 'rule', `name=${L.name} codes (Tailscale)`]).out)) left.push('the firewall rule');
  check('uninstall leaves nothing', r.code === 0 && !left.length, `${left.join(', ')} | ${r.out.split('\n').slice(-3).join(' | ')}`);
  cleanUp();
  console.log(`\n${passes} passed, ${fails} failed`);
  process.exitCode = fails ? 1 : 0;
}
