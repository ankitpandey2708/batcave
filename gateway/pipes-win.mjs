// Who may open the gateway's two named pipes on Windows (on a Mac, the sockets' file modes do this).
//
// Node makes a pipe with Windows' default access list: full control for SYSTEM, Administrators and the account that made
// it, and read-only for Everyone and Anonymous (read-only can't send a request). Node can't set another, so once both
// pipes listen, the gateway hands their names to BatcaveService.exe (setup/win/BatcaveService.cs), which opens each one
// for its security only and sets its owner and access list. A pipe has one access list for all its instances, so the
// instances Node makes later have it too (test/win-install.mjs checks both). Only then does the gateway say it is ready;
// until then nobody but SYSTEM, Administrators and the service itself could send it anything.
//
//   the agents' pipe: SYSTEM and the service, and the owner's account (read and write, but no new instances of it)
//   the owner's pipe: SYSTEM and the service, and Administrators: only an elevated process has that group switched on
//
// The pipe's owner is the service's own account. Nobody else can make a pipe owned by it, so an owner command can check,
// before it sends anything, that the pipe it reached is Batcave's and not one an agent made under the same name while
// the service was stopped (pipeOwner below).
import { spawn, spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const RW = '0x12019b';   // read and write the pipe's data and attributes; not FILE_CREATE_PIPE_INSTANCE, not WRITE_DAC
export const SID = /^S-1-5(-\d{1,10}){1,14}$/;
export const agentsSddl = owner => { if (!SID.test(owner)) throw new Error('not a SID: ' + owner); return `O:{self}D:P(A;;GA;;;SY)(A;;GA;;;{self})(A;;${RW};;;${owner})`; };
export const adminSddl = () => `O:{self}D:P(A;;GA;;;SY)(A;;GA;;;{self})(A;;${RW};;;BA)`;
export const helper = () => process.env.BATCAVE_WINHELPER || join(HERE, '..', 'BatcaveService.exe');
const pipeName = p => p.replace(/^\\\\\.\\pipe\\/, '');

function run(args) {
  return new Promise((resolve, reject) => {
    const exe = helper();
    if (!existsSync(exe)) return reject(new Error(`${exe} is missing`));
    const p = spawn(exe, args, { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
    let out = '', err = '';
    p.stdout.on('data', d => out += d); p.stderr.on('data', d => err += d);
    const t = setTimeout(() => p.kill(), 20000);
    p.on('error', e => { clearTimeout(t); reject(e); });
    p.on('exit', c => { clearTimeout(t); c === 0 ? resolve(out.trim()) : reject(new Error(err.trim() || `exit ${c}`)); });
  });
}

/** Both pipes locked down; throws if either could not be. */
export async function lockPipes({ agents, admin, owner }) {
  await run(['pipe-acl', pipeName(agents), agentsSddl(owner)]);
  await run(['pipe-acl', pipeName(admin), adminSddl()]);
}

/** The pipe's owner SID (synchronous: for an owner command, before it sends anything), or null if it can't be read. */
export function pipeOwner(pipe) {
  const r = spawnSync(helper(), ['pipe-sddl', pipeName(pipe)], { encoding: 'utf8', windowsHide: true, timeout: 20000 });
  const m = r.status === 0 && /^O:(S-[\d-]+|[A-Z]{2})/.exec(r.stdout.trim());
  return m ? m[1] : null;
}
export const pipeSddl = pipe => run(['pipe-sddl', pipeName(pipe)]);
