// Windows: how `batcave` runs the owner's own commands (the Mac runs them through sudo as setup/batcave-root.sh).
//
// The owner side, setup/batcave-root.mjs, runs as administrator, started through Windows' administrator prompt (UAC). That
// prompt is on Windows' secure desktop, where no program of the owner's account can see or press anything, so an agent can
// start it but never approve it. After it, where the PC has Windows Hello, Windows asks for the owner's face, finger or PIN too
// (setup/hello-win.mjs). Nothing the owner types for Batcave (a password, an authenticator key, a document's number, a
// pairing code) passes through this program: an elevated program gets a console window of its own, and the owner types
// there. Programs of the owner's account can't read that window or type into it (Windows keeps a program from reaching the
// windows of one that runs at a higher level), and it is never on a command line or in a log.
//
// This side and the owner side talk over a named pipe this side makes, with a fresh random name each time (the relay):
// the owner side says there what it printed (shown here too, so it stays in the owner's terminal after the window closes),
// asks for the files of a document being replaced, read here as the owner (as on a Mac: a path reaches only what the owner
// can open), and hands an opened document back to be written as the owner and opened in the owner's own viewer (never
// one running as administrator). Nothing typed into the owner side's window goes back over it. A program of the owner's
// account could listen in on the relay by guessing the moment, and would get what any such program can already read on a
// Mac: the command's words, and an opened document, which lands in a folder of the owner's either way.
import net from 'node:net';
import { spawn, spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { realpathSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

const HERE = import.meta.dirname;

// Is `p` in the folder `dir` (or `dir` itself)? Paths on Windows ignore case.
const under = (p, dir) => { if (!dir) return false; const a = resolve(p).toLowerCase().replace(/\\?$/, '\\'), b = resolve(dir).toLowerCase().replace(/\\?$/, '\\'); return a.startsWith(b); };
// The folders Windows keeps for installed programs and itself. Named twice: as this program's settings say, which the
// owner's account (and so an agent) can change, and as Windows ships them.
const KEPT = () => [process.env.ProgramFiles, process.env.ProgramW6432, process.env['ProgramFiles(x86)'], process.env.ProgramData, process.env.SystemRoot, process.env.windir,
  'C:\\Program Files', 'C:\\Program Files (x86)', 'C:\\ProgramData', 'C:\\Windows'];

// A test copy of Batcave: its folder is one this account can write to, and none of the folders Windows keeps for
// installed programs. An installed Batcave (APP = %ProgramFiles%\Batcave, writable by administrators only) never is, so
// the tests' stand-ins (for the administrator prompt, for "am I an administrator", for Windows Hello, for the allow window)
// can never apply to it. The Windows counterpart of BATCAVE_SUDO_TEST's "the program's folder is not root's".
export function testCopy(app) {
  if (!app) return false;
  let real; try { real = realpathSync.native(app); } catch { return false; }
  if (KEPT().some(d => under(real, d))) return false;
  const probe = join(real, `.batcave-probe-${process.pid}-${randomBytes(6).toString('hex')}`);
  try { writeFileSync(probe, '', { flag: 'wx' }); rmSync(probe, { force: true }); return true; } catch { return false; }
}

// Is a person at a terminal? On Windows: this command's input is a console, as in Windows Terminal, PowerShell or Command
// Prompt. An agent's shell gives it a pipe, or nothing. A program can give itself a console, so this only stops
// accidents (the administrator prompt out of nowhere): the prompt is still what decides. (Git Bash's own window, mintty,
// gives a pipe too: there, run Batcave's owner commands in Windows Terminal or PowerShell.) BATCAVE_TERMINAL_TEST stands in
// for a console in tests, in a test copy only.
export function inTerminal(app) { return !!process.stdin.isTTY || (process.env.BATCAVE_TERMINAL_TEST === '1' && testCopy(app)); }

// Read from Windows' own settings (the registry, which only administrators can change), never from this program's
// environment: an agent can set that for the commands the owner runs (HKCU\Environment).
function machine(key, value) {
  const r = spawnSync(join('C:\\Windows', 'System32', 'reg.exe'), ['query', key, '/v', value], { encoding: 'utf8', windowsHide: true });
  return new RegExp(`^\\s*${value}\\s+REG_(?:EXPAND_)?SZ\\s+(.+?)\\s*$`, 'mi').exec(r.stdout || '')?.[1] || '';
}
export function systemFolders() {
  return { programFiles: machine('HKLM\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion', 'ProgramFilesDir') || 'C:\\Program Files',
    systemRoot: machine('HKLM\\SOFTWARE\\Microsoft\\Windows NT\\CurrentVersion', 'SystemRoot') || 'C:\\Windows' };
}

// What the administrator prompt starts: cmd.exe, which empties the settings Node reads from the environment before it
// starts Node. An elevated program gets the owner's own environment, which programs of the owner's account can write to
// (HKCU\Environment): NODE_OPTIONS there could make Node load a module of theirs, as administrator, before Batcave's first
// line. /d: cmd runs none of its AutoRun commands (also settable by the owner's account). The request travels as
// base64url, so no character of a site, a name or a path can mean anything to cmd.
export const CLEARED = ['NODE_OPTIONS', 'NODE_PATH', 'NODE_EXTRA_CA_CERTS', 'NODE_TLS_REJECT_UNAUTHORIZED', 'NODE_ICU_DATA', 'NODE_REPL_EXTERNAL_MODULE', 'NODE_V8_COVERAGE',
  'NODE_REDIRECT_WARNINGS', 'NODE_PENDING_DEPRECATION', 'NODE_DEBUG', 'NODE_DEBUG_NATIVE', 'NODE_COMPILE_CACHE', 'NODE_DISABLE_COMPILE_CACHE', 'OPENSSL_CONF', 'OPENSSL_MODULES', 'OPENSSL_ENGINES', 'SSL_CERT_FILE', 'SSL_CERT_DIR', 'UV_THREADPOOL_SIZE'];
export function uacLine(exe, script, request) {
  if (!/^[A-Za-z0-9_-]+$/.test(request)) throw new Error('bad request');
  for (const p of [exe, script]) if (/["%^&|<>!\r\n]/.test(p)) throw new Error(`a folder Batcave can't be started from: ${p}`);
  return `/d /s /c "${CLEARED.map(v => `set "${v}=" & `).join('')}"${exe}" "${script}" --request ${request}"`;
}
// The PowerShell lines that ask Windows to start it as administrator (Start-Process -Verb RunAs: Windows' own
// prompt), wait for it, and give back its exit code. 1223 is Windows' own number for "the person said no".
// What to start comes in through the environment, so nothing in it is ever read as PowerShell. verb: tests leave it out,
// to see the same lines start the same program without asking for anything.
export function uacScript({ verb = 'RunAs', hidden = false } = {}) {
  return `$ErrorActionPreference = 'Stop'
try { $p = Start-Process -FilePath $env:BATCAVE_UAC_FILE -ArgumentList $env:BATCAVE_UAC_ARGS ${verb ? `-Verb ${verb} ` : ''}${hidden ? '-WindowStyle Hidden ' : ''}-PassThru -Wait; exit $p.ExitCode }
catch { $e = $_.Exception; while ($e) { if ($e.NativeErrorCode -eq 1223) { exit 1223 }; $e = $e.InnerException }; [Console]::Error.WriteLine($_.Exception.Message); exit 1222 }`;
}
export function powershell(script, env, more = {}) {
  return spawn(join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe'),
    ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-EncodedCommand', Buffer.from(script, 'utf16le').toString('base64')], { env, windowsHide: true, ...more });
}

// A stand-in for the administrator prompt, for the tests (BATCAVE_ELEVATE_TEST): it is given the program and its arguments
// and runs them, with no prompt. Taken only in a test copy.
const standIn = app => process.env.BATCAVE_ELEVATE_TEST && testCopy(app) ? process.env.BATCAVE_ELEVATE_TEST : '';

// Runs an owner command on the owner side. args: as batcave-root.sh takes them. Gives back its exit code ({ status, out }
// with quiet: what it printed, kept from the terminal). files: a document's files, read as the owner, for the owner side
// to ask for. Never throws: what went wrong is said, and is a 1.
export async function elevate(app, args, { asked = false, quiet = false, files = null } = {}) {
  const relay = `\\\\.\\pipe\\batcave-owner-${randomBytes(16).toString('hex')}`;
  let out = '', said = false;
  const tell = m => { said = true; console.error(m); };
  const shown = (t, err) => { said = true; if (quiet && !err) out += t; else (err ? process.stderr : process.stdout).write(t); };
  // One connection, the owner side's: the pipe takes no other once it is in.
  let conn = null, finished = null;
  const server = net.createServer(c => {
    if (conn) { c.destroy(); return; }
    conn = c; server.close();
    finished = new Promise(done => { c.on('close', done); c.on('error', done); });
    let buf = '';
    c.on('data', async d => {
      buf += d; let nl;
      while ((nl = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, nl); buf = buf.slice(nl + 1);
        let m; try { m = JSON.parse(line); } catch { continue; }
        if (typeof m.say === 'string') shown(m.say);
        else if (typeof m.warn === 'string') shown(m.warn, true);
        else if (m.want === 'files') c.write(JSON.stringify(files ? { files } : { error: 'no files were given' }) + '\n');
        else if (m.doc && typeof m.doc === 'object') c.write(JSON.stringify({ written: await writeDoc(m.doc) }) + '\n');
      }
    });
  });
  try { await new Promise((ok, no) => { server.once('error', no); server.listen(relay, ok); }); }
  catch (e) { tell(`batcave: could not ask Windows for an administrator's approval (${e.code || e.message}). Nothing changed.`); return quiet ? { status: 1, out } : 1; }

  const request = Buffer.from(JSON.stringify({ args, relay, asked })).toString('base64url');
  let status; const fake = standIn(app);
  try {
    if (fake) {
      // The stand-in gets what the prompt would start (Node, the owner side, the request), and the console as it is.
      const exe = join(app, 'node.exe'), script = join(app, 'setup', 'batcave-root.mjs');
      const [bin, ...pre] = /\.m?js$/i.test(fake) ? [process.execPath, fake] : [fake];
      status = await new Promise(done => { const p = spawn(bin, [...pre, exe, script, '--request', request], { stdio: 'inherit' }); p.on('error', e => { tell(`batcave: could not ask Windows for an administrator's approval (${e.code}). Nothing changed.`); done(1); }); p.on('close', c => done(c ?? 1)); });
    } else {
      // The real one: the installed Batcave only (APP is %ProgramFiles%\Batcave as Windows itself names that folder), and
      // Windows' own cmd.exe.
      const { programFiles, systemRoot } = systemFolders();
      if (resolve(app).toLowerCase() !== join(programFiles, 'Batcave').toLowerCase()) { tell(`batcave: owner commands run only from the installed Batcave, in ${join(programFiles, 'Batcave')}. Nothing was asked and nothing changed.`); server.close(); return quiet ? { status: 1, out } : 1; }
      const env = { ...process.env, BATCAVE_UAC_FILE: join(systemRoot, 'System32', 'cmd.exe'), BATCAVE_UAC_ARGS: uacLine(join(app, 'node.exe'), join(app, 'setup', 'batcave-root.mjs'), request) };
      status = await new Promise(done => {
        const p = powershell(uacScript(), env, { stdio: ['ignore', 'ignore', 'pipe'] });
        let err = ''; p.stderr.on('data', d => err += d);
        p.on('error', e => { tell(`batcave: could not ask Windows for an administrator's approval (${e.code}). Nothing changed.`); done(1); });
        p.on('close', c => { if (c === 1222) tell(`batcave: Windows did not start Batcave's owner side: ${err.trim().split('\n').pop() || 'no reason given'}. Nothing changed.`); done(c === 1222 ? 1 : c ?? 1); });
      });
    }
  } catch (e) { tell(`batcave: could not ask Windows for an administrator's approval (${e.code || e.message}). Nothing changed.`); status = 1; }
  if (finished) await Promise.race([finished, new Promise(t => setTimeout(t, 3000))]);
  server.close();
  if (status === 1223) { tell('batcave: Windows\' administrator prompt was turned down or closed. Nothing changed.'); status = 1; }
  else if (!conn && status !== 0 && !said && !fake) console.error(`batcave: Batcave's owner side ended (${status}) before it could say anything. Nothing changed.`);
  return quiet ? { status, out } : status;
}

// An opened document, from the owner side: written as the owner, into a private folder of the owner's, and opened in the
// owner's own viewer (cli/docs-files.mjs, as on a Mac). What it says comes to the terminal; the number to the screen only.
function writeDoc(doc) {
  return new Promise(done => {
    const p = spawn(process.execPath, [join(HERE, 'docs-files.mjs'), 'write'], { stdio: ['pipe', 'inherit', 'inherit'] });
    p.on('error', () => done(false)); p.on('close', c => done(c === 0));
    p.stdin.end(JSON.stringify(doc));
  });
}

// Before Windows' administrator prompt, when an agent started an owner command, Batcave itself tells the owner what is
// coming: a small window in Batcave's name and in Batcave's own words (the gateway made them; nothing an agent passes in),
// gone by itself after three seconds, and then the prompt (on a Mac, the same before the fingerprint: cli/batcave.mjs
// warnOwner). A courtesy, not a guard: any program of the owner's account could show such a window. The administrator
// prompt and Batcave's window after it are the guard. When it can't be shown, the prompt comes all the same.
// Shown for real only by the installed Batcave; in a test copy only a stand-in (BATCAVE_NOTICE_TEST) is run, with the
// arguments the Mac's gets ('-e', its script, the words), so no test can put one on the owner's screen.
export async function warnOwner(app, text) {
  const said = String(text).slice(0, 300), t0 = Date.now();
  const real = !!app && !testCopy(app) && resolve(app).toLowerCase() === join(systemFolders().programFiles, 'Batcave').toLowerCase();
  const fake = !real && process.env.BATCAVE_NOTICE_TEST && testCopy(app) ? process.env.BATCAVE_NOTICE_TEST : '';
  if (!real && !fake) return;
  let ok;
  if (real) ok = !['failed'].includes(await (await import('../setup/allow-win.mjs')).noticeWindow(said));
  else {
    const [bin, ...pre] = /\.m?js$/i.test(fake) ? [process.execPath, fake] : [fake];
    ok = spawnSync(bin, [...pre, '-e', 'notice', said], { stdio: 'ignore', timeout: 6000, windowsHide: true }).status === 0;
  }
  // The real window stays its three seconds from when it was asked for; a stand-in's wait counts from when it has shown
  // (starting Node for it takes part of a short wait, and the owner must have the notice before the prompt).
  const left = real ? 3000 - (Date.now() - t0) : Number(process.env.BATCAVE_NOTICE_WAIT_TEST) || 0;
  if (ok && left > 0) await new Promise(r => setTimeout(r, left));
}
