// What the tests ask of the system's process list, on both systems: the processes whose command line holds a text, and
// which of some processes listen on a TCP port. A Mac answers with ps and lsof; Windows with PowerShell.
import { execFile, execFileSync } from 'node:child_process';

const WIN = process.platform === 'win32';
const ps1 = script => execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], { maxBuffer: 64 << 20, windowsHide: true }).toString();

/** The pids of processes whose command line includes `text`. */
export function pidsWith(text) {
  if (WIN) {
    const rows = JSON.parse(ps1('Get-CimInstance Win32_Process | Select-Object ProcessId, CommandLine | ConvertTo-Json -Compress') || '[]');
    // Windows paths are compared without regard to case or slash direction
    const want = text.toLowerCase().replace(/\//g, '\\');
    return rows.filter(r => (r.CommandLine || '').toLowerCase().replace(/\//g, '\\').includes(want)).map(r => String(r.ProcessId));
  }
  return execFileSync('ps', ['-axo', 'pid=,command='], { maxBuffer: 64 << 20 }).toString().split('\n').filter(l => l.includes(text)).map(l => l.trim().split(/\s+/)[0]).filter(Boolean);
}

/** What those processes listen on (one line each), or '' when none does. */
export function listening(pids) {
  if (!pids.length) return '';
  if (WIN) {
    try { return ps1(`Get-NetTCPConnection -State Listen -ErrorAction SilentlyContinue | Where-Object { @(${pids.join(',')}) -contains $_.OwningProcess } | ForEach-Object { "$($_.OwningProcess) $($_.LocalAddress):$($_.LocalPort)" }`).trim(); } catch { return ''; }
  }
  try { return execFileSync('lsof', ['-nP', '-a', '-iTCP', '-sTCP:LISTEN', '-p', pids.join(',')]).toString(); } catch { return ''; }
}

/** The memory a process uses, in MB (its resident set; on Windows its working set). Asynchronous: PowerShell takes
 *  about a second to start, and tests that run side by side in one process must not all stall while it does. */
export async function memoryMB(pid) {
  const out = (cmd, args) => new Promise((ok, no) => execFile(cmd, args, { windowsHide: true }, (e, so) => e ? no(e) : ok(String(so))));
  if (WIN) return Math.round(+(await out('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', `(Get-Process -Id ${Number(pid)}).WorkingSet64`])).trim() / 1048576);
  return Math.round(+(await out('/bin/ps', ['-o', 'rss=', '-p', String(pid)])) / 1024);
}
