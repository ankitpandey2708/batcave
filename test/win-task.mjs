// The self-update task, as Windows itself keeps it: a laptop on battery still gets its updates. Found on a real PC
// (30 Dec): schtasks /create's default is "only on mains power", so the hourly check sat Queued on battery. Each check
// reads what Windows stored for a real task (this account's own, under a test folder), never the text Batcave wrote.
//   node test/win-task.mjs        Windows only; needs no administrator.
import { spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import * as W from '../setup/apply-win.mjs';

if (process.platform !== 'win32') { console.log('SKIP win-task: Windows only'); process.exit(0); }
const S32 = n => join(process.env.SystemRoot || 'C:\\Windows', 'System32', n);
const run = (exe, args, o = {}) => spawnSync(exe, args, { encoding: 'utf8', windowsHide: true, timeout: 60000, ...o });
const ps = (script, env = {}) => run(S32('WindowsPowerShell\\v1.0\\powershell.exe'), ['-NoProfile', '-NonInteractive', '-Command', script], { env: { ...process.env, ...env } });
let pass = 0, fail = 0;
const check = (what, ok, detail = '') => { ok ? pass++ : fail++; console.log(`${ok ? 'PASS' : 'FAIL'} ${what}${ok ? '' : '  ' + detail}`); };

const FOLDER = `\\BatcaveTest-${randomBytes(4).toString('hex')}\\`, me = run(S32('whoami.exe'), ['/user', '/fo', 'csv', '/nh']).stdout.trim().split(',').pop().replace(/"/g, '');
const TMP = mkdtempSync(join(tmpdir(), 'batcave-task-'));
// What Windows keeps for one task: its power rules, whether it runs now, how often it repeats.
const stored = name => {
  const r = ps('$t = Get-ScheduledTask -TaskPath $env:TP -TaskName $env:TN -ErrorAction Stop; @{ batteryStart = -not $t.Settings.DisallowStartIfOnBatteries; batteryKeep = -not $t.Settings.StopIfGoingOnBatteries; state = [string]$t.State; every = [string]$t.Triggers[0].Repetition.Interval; user = [string]$t.Principal.UserId } | ConvertTo-Json -Compress', { TP: FOLDER, TN: name });
  try { return JSON.parse(r.stdout); } catch { return { error: (r.stderr || r.stdout).trim().split('\n')[0] }; }
};
const register = (name, xml) => { const f = join(TMP, name + '.xml'); writeFileSync(f, '\ufeff' + xml, 'utf16le'); return run(S32('schtasks.exe'), ['/create', '/tn', FOLDER + name, '/xml', f, '/f']); };

try {
  // 1. A task made as Batcave makes it (here for this account, not SYSTEM): it starts on battery and keeps going there.
  const made = register('Update', W.taskXml(`"${S32('cmd.exe')}"`, '/c exit 0', me));
  const a = stored('Update');
  check('a new self-update task starts on battery, keeps going there, and repeats every hour', made.status === 0 && a.batteryStart === true && a.batteryKeep === true && a.every === 'PT1H',
    `${made.status} ${(made.stderr || '').trim()} ${JSON.stringify(a)}`);

  // 2. A task made the old way (schtasks' defaults: mains power only), already running: the repair lets it run on
  //    battery, and the run under way goes on (an update runs inside this task).
  const old = run(S32('schtasks.exe'), ['/create', '/tn', FOLDER + 'Old', '/sc', 'hourly', '/tr', `"${S32('PING.EXE')}" -n 30 127.0.0.1`, '/f']);
  const before = stored('Old');
  run(S32('schtasks.exe'), ['/run', '/tn', FOLDER + 'Old']);
  let running = ''; for (let i = 0; i < 20 && running !== 'Running'; i++) { running = stored('Old').state; if (running !== 'Running') run(S32('PING.EXE'), ['-n', '2', '127.0.0.1']); }
  const fixed = W.taskOnBattery(FOLDER + 'Old');
  const after = stored('Old');
  check('a task made the old way (mains power only) is repaired to run on battery, and the run under way goes on',
    old.status === 0 && before.batteryStart === false && running === 'Running' && fixed === 'fixed' && after.batteryStart === true && after.batteryKeep === true && after.state === 'Running',
    `made ${old.status}; before ${JSON.stringify(before)}; ${running}; ${fixed}; after ${JSON.stringify(after)}`);
  check('repairing it again changes nothing', W.taskOnBattery(FOLDER + 'Old') === 'ok');
} finally {
  for (const n of ['Update', 'Old']) { run(S32('schtasks.exe'), ['/end', '/tn', FOLDER + n]); run(S32('schtasks.exe'), ['/delete', '/tn', FOLDER + n, '/f']); }
  ps('$s = New-Object -ComObject Schedule.Service; $s.Connect(); try { $s.GetFolder("\\").DeleteFolder($env:TP.Trim("\\"), 0) } catch {}', { TP: FOLDER });
  rmSync(TMP, { recursive: true, force: true });
}
console.log(`\n${pass} of ${pass + fail} checks passed`);
process.exit(fail ? 1 : 0);
