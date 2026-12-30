// Every check this machine can run, on a Mac or on Windows, with no administrator:
//   node tools/test.mjs [suite ...] [-- args for test/run.mjs, e.g. --bot-check]
// A Mac first builds gateway/batcavekey and cli/chrome-setup (Swift 6, macOS 26), as tools/test.sh always did.
// Windows uses gateway/batcavekey-win.mjs with a software key (BATCAVEKEY_SOFTWARE=1); BATCAVEKEY_TPM=1 uses the PC's TPM.
// Each suite runs with its own folder and ports, and its own home: HOME, USERPROFILE, LOCALAPPDATA, APPDATA (and TEMP on
// Windows) point into its scratch folder, so nothing it does can reach the real profile. Up to half this machine's cores
// run at the same time (AT_ONCE). One line per suite: passed, FAILED or skipped (and why), with its count; the whole log
// of a suite that failed is printed after (all of them with VERBOSE=1). Exit code 1 if any failed.
import { spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { availableParallelism, homedir, tmpdir } from 'node:os';
import { join, dirname, delimiter } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const MAC = process.platform === 'darwin', WIN = process.platform === 'win32';
const argv = process.argv.slice(2), dash = argv.indexOf('--');
const only = dash < 0 ? argv : argv.slice(0, dash), runArgs = dash < 0 ? [] : argv.slice(dash + 1);
const AT_ONCE = +process.env.AT_ONCE || Math.max(1, Math.floor(availableParallelism() / 2));   // more makes the timed checks unsure
const parts = (name, file, n, more = {}) => Array.from({ length: n }, (_, i) => ({ name: `${name}-${i + 1}`, file, env: { PART: String(i + 1) }, ...more }));

// The order of tools/test.sh: the long ones first. needs: what the suite needs that a system may not have. mac: why it
// runs on a Mac only. win: why it does not pass on Windows yet (it still runs when named: node tools/test.mjs chrome).
const SUITES = [
  ...parts('gateway', 'run.mjs', 5, { args: runArgs, needs: ['key', 'chrome'] }),
  { name: 'hostile', file: 'hostile.mjs', same: true, needs: ['key', 'chrome'] },
  { name: 'attach', file: 'attach.mjs', needs: ['key', 'chrome'] },
  { name: 'answers', file: 'answers.mjs', same: true, needs: ['key', 'chrome'] },
  { name: 'numbers', file: 'numbers.mjs', same: true, needs: ['key', 'chrome'] },
  { name: 'items', file: 'items.mjs', same: true, needs: ['key', 'chrome'] },
  { name: 'import-details', file: 'import-details.mjs', needs: ['key', 'chrome'], mac: 'reads the cards and addresses the Mac\'s Chrome saved (its Keychain key); on Windows Chrome\'s app-bound encryption keeps them, and Batcave never goes past it' },
  ...parts('chrome', 'chrome.mjs', 7, { needs: ['key', 'chrome'], same: true }),
  { name: 'outside', file: 'outside.mjs', needs: ['key', 'chrome'] },
  { name: 'batcavekey', file: 'batcavekey.mjs', needs: ['key', 'enclave'] },   // the Mac's own helper: a real Secure Enclave
  { name: 'totp', file: 'totp.mjs', same: true },
  { name: 'codes', file: 'codes.mjs', same: true },
  { name: 'sites', file: 'sites.mjs', same: true },
  { name: 'welcome', file: 'welcome.mjs' },   // the welcome after install, on each system
  { name: 'import-csv', file: 'import-csv.mjs', same: true, needs: ['key', 'chrome'] },
  { name: 'owner', file: 'owner.mjs' },   // Windows: test/owner-win.mjs, which it runs there
  { name: 'agents', file: 'agents.mjs' },
  ...parts('screen', 'screen.mjs', 3, { needs: ['key'], mac: 'runs the Mac setup scripts (bash, launchd, dscl stand-ins); the Windows first-run screen is in CHECKLIST.md' }),
  { name: 'update', file: 'update.mjs', needs: ['key', 'chrome'], mac: 'updates a Mac install (cli/chrome-setup.swift, setup scripts); Windows update is in CHECKLIST.md' },
  { name: 'win-install', file: 'win-install.mjs', needs: ['key', 'chrome', 'nodezip', 'notadmin'], winOnly: 'the Windows install (service, access lists, install.ps1); the Mac\'s is screen.mjs and e2e' },
  { name: 'win-task', file: 'win-task.mjs', winOnly: 'the self-update task as Windows keeps it (on battery too); the Mac has launchd' },
  { name: 'e2e', file: 'e2e.sh', never: 'the end-to-end install checks need an administrator: on a Mac run by hand (test/e2e.sh, e2e-root.sh, e2e-codes.mjs); on Windows test/e2e-win.mjs, the e2e job of .github/workflows/test.yml' },
];

// The whole log goes to a file per suite; the summary line is read from it.
function count(log) {
  const m = [...log.matchAll(/(\d+) of (\d+) (?:checks )?passed/g)].pop();
  if (m) return `${m[1]}/${m[2]}`;
  const all = log.match(/PASS all (\d+)/); if (all) return `${all[1]}/${all[1]}`;
  const pass = (log.match(/^PASS\b/gm) || []).length, fail = (log.match(/^FAIL\b/gm) || []).length;
  return pass + fail ? `${pass}/${pass + fail}` : '';
}

const T = mkdtempSync(MAC ? '/tmp/vt.' : join(tmpdir(), 'bt-'));   // short: a Mac's socket paths stop at 103 characters
const real = { home: homedir(), local: process.env.LOCALAPPDATA };
// Chrome for Testing is found where Playwright put it, from the real home, before each suite gets a home of its own.
const browsers = process.env.PLAYWRIGHT_BROWSERS_PATH || (WIN ? join(real.local || join(real.home, 'AppData', 'Local'), 'ms-playwright') : MAC ? join(real.home, 'Library/Caches/ms-playwright') : join(real.home, '.cache/ms-playwright'));
const have = {};

if (MAC) {   // build as tools/test.sh does; a build that fails is a failure, not a skip
  for (const [src, out] of [['gateway/batcavekey.swift', 'gateway/batcavekey'], ['cli/chrome-setup.swift', 'cli/chrome-setup']]) {
    const b = spawnSync('swiftc', ['-O', join(ROOT, src), '-o', join(ROOT, out)], { stdio: 'inherit' });
    if (b.status !== 0) { console.error(`could not build ${src} (it needs macOS 26 and Swift 6)`); process.exit(1); }
  }
  // A Mac without a Secure Enclave (a virtual Mac, as GitHub's are) can't make the batcave's keys.
  mkdirSync(join(T, 'probe'));
  const probe = spawnSync(join(ROOT, 'gateway/batcavekey'), ['init', join(T, 'probe')], { encoding: 'utf8' });
  have.enclave = have.key = probe.status === 0 || !/no Secure Enclave/.test(probe.stderr) ? true : 'this Mac has no Secure Enclave (a virtual Mac): the batcave\'s keys live there';
  // REQUIRE_ENCLAVE (the apple-silicon job of test.yml): a Mac with none fails the job instead of skipping every suite.
  if (have.key !== true && process.env.REQUIRE_ENCLAVE) { console.error(have.key); process.exit(1); }
  rmSync(join(T, 'probe'), { recursive: true, force: true });
} else if (WIN) have.key = have.enclave = true;
else have.key = 'Batcave runs on a Mac or Windows';
// The same search as gateway/browser.mjs findChrome(), here only to say why a suite is skipped.
const chrome = (() => { try { return readdirSync(browsers).some(d => /^chromium-\d+$/.test(d)); } catch { return false; } })();
// The pinned Node for Windows, as an install takes it (win-install.mjs): NODE_ZIP_DIR names its folder.
const pin = Object.fromEntries(readFileSync(join(ROOT, 'tools/node.pin'), 'utf8').split('\n').filter(l => /^[A-Z_0-9]+=/.test(l)).map(l => l.split('=')));
have.nodezip = process.env.NODE_ZIP_DIR && existsSync(join(process.env.NODE_ZIP_DIR, `node-${pin.NODE_VERSION}-win-x64.zip`)) ? true : `needs the pinned Node zip: NODE_ZIP_DIR=<folder with node-${pin.NODE_VERSION}-win-x64.zip>`;
// win-install checks what an owner who is not an administrator can't do; GitHub's Windows runners are administrators.
have.notadmin = !WIN || spawnSync('net', ['session'], { stdio: 'ignore', windowsHide: true }).status !== 0 ? true : 'this account is an administrator (as GitHub\'s runners are): the suite checks what an owner who is not one can\'t do (run it on a PC as a normal user)';
have.chrome = chrome ? true : `no Chrome for Testing in ${browsers} (npx playwright install chromium)`;

// OS_SPECIFIC=1 (GitHub's Mac): only the suites where a Mac differs from Windows. Those marked same test JavaScript that
// runs alike on both (the add-on, hostile pages, numbers, import, codes, saved sites); Windows runs them on every push.
// Named on the command line, they still run.
// SHARD=i/n (GitHub's runners): this machine runs only every n-th suite, from the i-th, so n machines run them all at once.
// The list is in order of length, so taking every n-th spreads the long ones evenly.
const [shardI, shardN] = (process.env.SHARD || '1/1').split('/').map(Number);
const mine = s => SUITES.indexOf(s) % shardN === shardI - 1;
const why = s => {
  if (!mine(s)) return 'not asked for';
  if (s.same && process.env.OS_SPECIFIC && !only.length) return 'not asked for';
  if (only.length && !only.some(o => s.name === o || s.name.startsWith(o + '-') || s.file === o || s.file === o + '.mjs')) return 'not asked for';
  if (s.never) return s.never;
  if (s.mac && !MAC) return 'Mac only: ' + s.mac;
  if (s.winOnly && !WIN) return 'Windows only: ' + s.winOnly;
  if (s.win && WIN && !only.length) return 'not yet on Windows: ' + s.win;
  for (const n of s.needs || []) if (have[n] !== true) return have[n];
  return null;
};

const env0 = { ...process.env, PATH: dirname(process.execPath) + delimiter + process.env.PATH, PLAYWRIGHT_BROWSERS_PATH: browsers };
if (WIN && !process.env.BATCAVEKEY_TPM) env0.BATCAVEKEY_SOFTWARE = '1';
if (MAC) { const gc = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'; env0.CHROME = existsSync(gc) ? gc : ''; }   // update.mjs: in a profile of its own, out of sight

const results = [];
let running = 0; const queue = [];
// A place is taken at once, before any await, or every suite started in the same tick would find one free.
const slot = () => { if (running < AT_ONCE) { running++; return Promise.resolve(); } return new Promise(r => queue.push(r)); };
const free = () => { const next = queue.shift(); if (next) next(); else running--; };   // a waiting suite takes the place over

const LIMIT_MIN = Number(process.env.SUITE_MINUTES) || 8;
async function run(s) {
  await slot();
  const own = join(T, s.name), home = join(own, 'home'), started = Date.now();
  // The real layout: Windows finds a profile's folders as %USERPROFILE%\AppData\..., and a program that finds none there
  // (PowerShell's module cache) writes into the folder it was started in.
  const local = join(home, 'AppData', 'Local'), roaming = join(home, 'AppData', 'Roaming'), temp = join(local, 'Temp');
  for (const d of [temp, roaming]) mkdirSync(d, { recursive: true });
  const env = { ...env0, ...s.env, TEST_DIR: join(own, 't'), HOME: home, USERPROFILE: home, LOCALAPPDATA: local, APPDATA: roaming };
  if (WIN) Object.assign(env, { TEMP: temp, TMP: temp });
  const log = join(own, 'log');
  const code = await new Promise(done => {
    const p = spawn(process.execPath, [join(ROOT, 'test', s.file), ...(s.args || [])], { cwd: ROOT, env, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true, detached: !WIN });
    let out = ''; p.stdout.on('data', d => out += d); p.stderr.on('data', d => out += d);
    // A suite that hangs fails by its own name in SUITE_MINUTES (8), with what it printed, and takes its gateway and
    // browser with it: it never holds up the rest of the run, or a CI job, until the job's own limit.
    const late = setTimeout(() => {
      out += `\nFAIL  ${s.name} did not finish in ${LIMIT_MIN} minutes: stopped\n`;
      if (WIN) spawnSync('taskkill', ['/PID', String(p.pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true }); else try { process.kill(-p.pid, 'SIGKILL'); } catch { p.kill('SIGKILL'); }
    }, LIMIT_MIN * 60000);
    p.on('close', c => { clearTimeout(late); writeFileSync(log, out); done(c); });
  });
  free();
  const text = readFileSync(log, 'utf8'), secs = Math.round((Date.now() - started) / 1000);
  const r = { s, ok: code === 0, n: count(text), secs, text };
  console.log(`${r.ok ? 'pass' : 'FAIL'}  ${s.name.padEnd(12)} ${r.n.padStart(7)}  ${secs}s`);
  return r;
}

console.log(`Batcave tests on ${MAC ? 'a Mac' : WIN ? 'Windows' : process.platform}, Node ${process.version}, ${AT_ONCE} at a time${WIN ? (env0.BATCAVEKEY_SOFTWARE ? ', software key (BATCAVEKEY_TPM=1 for the TPM)' : ', the TPM') : ''}`);
const skipped = SUITES.map(s => [s, why(s)]).filter(([, w]) => w);
const done = await Promise.all(SUITES.filter(s => !why(s)).map(run));
const said = new Map();   // the parts of one suite skipped for one reason are one line: chrome-1..7
for (const [s, w] of skipped) if (w !== 'not asked for') { const k = s.file + w; said.set(k, [...(said.get(k) || []), s]); }
for (const [, [s, ...more]] of said) console.log(`skip  ${(more.length ? s.name + '..' + (more.length + 1) : s.name).padEnd(12)} ${''.padStart(7)}  ${why(s)}`);
const failed = done.filter(r => !r.ok);
for (const r of done) if (!r.ok || process.env.VERBOSE) console.log(`\n== ${r.s.name}: ${r.ok ? 'passed' : 'FAILED'}\n${r.text}`);
try { rmSync(T, { recursive: true, force: true, maxRetries: 5 }); } catch {}
console.log(`\n${done.length - failed.length} passed, ${failed.length} failed, ${skipped.filter(([, w]) => w !== 'not asked for').length} skipped`);
console.log(failed.length ? 'SOME CHECKS FAILED' : 'ALL CHECKS PASSED');
process.exit(failed.length ? 1 : 0);
