// The Windows service's launcher (the Mac's launchd plist, in Node). BatcaveService.exe runs it as NT SERVICE\Batcave:
//   node gateway\service-win.mjs          starts the gateway with an IPC channel, its settings from <app>\config.json,
//                                         its output appended to <data>\gateway.out and gateway.err. "stop" on stdin,
//                                         or stdin closing (the host is gone), sends the gateway 'stop' and waits for
//                                         it to tidy up (20 seconds, then it is ended). If the gateway stops by itself,
//                                         this stops too, with its exit code, and the host starts both again.
//   node gateway\service-win.mjs forget   removes the batcave's TPM key (batcavekey forget), for an uninstall: the key
//                                         belongs to the service account, so only it can.
import { fork, spawnSync } from 'node:child_process';
import { closeSync, existsSync, mkdirSync, openSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
export const APP = join(HERE, '..');

/** <app>\config.json, written by the installer (only administrators can change it). */
export function readConfig(app = APP) {
  const c = JSON.parse(readFileSync(join(app, 'config.json'), 'utf8'));
  for (const k of ['data', 'downloads', 'sock']) if (typeof c[k] !== 'string' || !c[k]) throw new Error(`config.json has no ${k}`);
  if (!c.owner || !/^S-1-5(-\d+)+$/.test(c.owner.sid || '')) throw new Error('config.json has no owner SID');
  return c;
}

/** The gateway's settings under the service (the plist's EnvironmentVariables on a Mac). */
export function gatewayEnv(c, app = APP, base = process.env) {
  const env = { ...base };
  for (const k of ['BATCAVE_ALLOW_HTTP_LOCAL', 'BATCAVE_HEADED', 'BATCAVE_SOCK_GROUP']) delete env[k];   // tests' switches never reach the service
  return Object.assign(env, {
    BATCAVE_DIR: c.data, BATCAVE_SOCK: c.sock, BATCAVE_DOWNLOADS: c.downloads,
    BATCAVE_OWNER_SID: c.owner.sid, BATCAVE_PIPE_ACL: '1',
    BATCAVE_CHROME: c.chrome || join(app, 'chrome', 'chrome-win64', 'chrome.exe'),
    BATCAVE_WINHELPER: join(app, 'BatcaveService.exe'),
    HOME: join(c.data, 'home'), USERPROFILE: join(c.data, 'home'),
  });
}

function forget(c) {
  const dir = join(c.data, 'store');
  if (!existsSync(join(dir, 'key.sealed'))) return 0;   // never set up: no key to remove
  const r = spawnSync(process.execPath, [join(HERE, 'batcavekey-win.mjs'), 'forget', dir], { stdio: 'inherit', windowsHide: true });
  return r.status ?? 1;
}

function run(c) {
  mkdirSync(join(c.data, 'home'), { recursive: true });   // its HOME, made here: administrators can't open this folder
  const out = openSync(join(c.data, 'gateway.out'), 'a'), err = openSync(join(c.data, 'gateway.err'), 'a');
  const gw = fork(join(HERE, 'server.mjs'), [], { env: gatewayEnv(c), stdio: ['ignore', out, err, 'ipc'], execArgv: [], windowsHide: true });
  closeSync(out); closeSync(err);
  let stopping = false, buf = '';
  const stop = () => {
    if (stopping) return; stopping = true;
    try { gw.send('stop'); } catch {}
    setTimeout(() => gw.kill(), 20000).unref();
  };
  process.stdin.on('data', d => { buf += d; if (/(^|\n)\s*stop\s*(\n|$)/.test(buf)) stop(); if (buf.length > 1000) buf = buf.slice(-100); });
  process.stdin.on('end', stop); process.stdin.on('error', stop);
  gw.on('exit', code => process.exit(stopping ? 0 : (code || 1)));
}

if (process.argv[1] && /service-win\.mjs$/.test(process.argv[1])) {
  const c = readConfig();
  if (process.argv[2] === 'forget') process.exit(forget(c));
  else if (process.argv.length > 2) { console.error('usage: service-win.mjs [forget]'); process.exit(2); }
  else run(c);
}
