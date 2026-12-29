// The welcome after install (cli/setup.mjs welcome), as the installers run it with nobody at a terminal: what it ends
// with and how its list of commands lines up. Outcomes, not wording.
//   node test/welcome.mjs
import { spawnSync } from 'node:child_process';
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
let bad = 0, n = 0; const ok = (name, c, more = '') => { n++; if (!c) bad++; console.log(`${c ? 'PASS' : 'FAIL'}  ${name}${!c && more ? '\n      ' + more.split('\n').join('\n      ') : ''}`); };

const app = mkdtempSync(join(tmpdir(), 'batcave-welcome-')); writeFileSync(join(app, 'VERSION'), '9.8.7\n');
try {
  // No gateway there (a socket that does not exist): the welcome still ends well and names the installed version.
  const r = spawnSync(process.execPath, [join(ROOT, 'cli/setup.mjs'), 'welcome'], { encoding: 'utf8', timeout: 20000,
    env: { ...process.env, BATCAVE_APP: app, BATCAVE_SOCK: join(app, 'none.sock'), HOME: app, USERPROFILE: app, NO_COLOR: '1' } });
  ok('welcome with nobody watching: exit 0, the installed version named, nothing on stderr', r.status === 0 && r.stdout.includes('9.8.7') && r.stderr === '', `exit ${r.status}\n${r.stdout}${r.stderr}`);
  const rows = r.stdout.split('\n').filter(l => /^ {2}batcave \S/.test(l));
  ok('the list of commands is there', rows.length >= 5, r.stdout);
  // Each row is a command, then at least two spaces, then what it does, and every description starts in one column.
  const cols = rows.map(l => { const m = /^( {2}batcave .*?\S) {2,}(\S)/.exec(l); return m ? m[0].length - 1 : -1; });
  ok('every command is apart from what it does, and the descriptions line up', cols.every(c => c > 0) && new Set(cols).size === 1, rows.join('\n'));
  ok('no escape codes with NO_COLOR', !r.stdout.includes('\x1b'));
} finally { rmSync(app, { recursive: true, force: true }); }
console.log(`${n - bad} of ${n} checks passed`);
process.exit(bad ? 1 : 0);
