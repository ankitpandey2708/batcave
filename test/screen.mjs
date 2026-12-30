// The screen `batcave update` and `batcave repair` show, and the lines the updater prints for it.
//   TEST_DIR=<empty scratch folder, whole path> node test/screen.mjs     (build first: tools/test.sh does)
//
// Four kinds of check:
//   A. the reader in cli/update.mjs, with odd and hostile input;
//   B. the new shell functions, pulled out of setup/apply.sh by the markers in that file and run under the Mac's
//      own /bin/bash with the same `set` flags, also with nobody reading their output;
//   C. the two real setup scripts from start to end in a stand-in Mac (test/screen-world.mjs): first install, update,
//      a failed update put back, repair, and the hourly self-update;
//      also what an install or update must leave alone or keep shut: the hidden account on an update, the debugging
//      signal on the installed command, and the real install.sh from nothing with an agent's planted files in the way;
//   D. the real `batcave update` in a terminal (test/pty.c), every way it can end, at 80 columns and in a narrow window.
// Every run of the real command is walled off from the real sudo, in a home of its own. Exits non-zero if a check fails.
//   E. the two real setup scripts with a gateway that takes the call and never answers: every look at the gateway has a
//      time limit of the script's own, so an update that cannot be interrupted always ends.
// PART=1 runs A, B and C; PART=2 runs D; PART=3 runs E (tools/test.sh runs the three side by side). ONLY=A|B|C|D|E runs one kind.
import { spawn, spawnSync, execFileSync } from 'node:child_process';
import { existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, readlinkSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { StringDecoder } from 'node:string_decoder';
import { clean, closing, ending, fit, frame, HELD, lines, parse, Story, whatsNew, width, wrap } from '../cli/update.mjs';
import { makeWorld, moved, NOTES, NO_SUDO, ROOT } from './screen-world.mjs';

const DIR = process.env.TEST_DIR; if (!DIR || !DIR.startsWith('/')) { console.error('set TEST_DIR to the whole path of an empty scratch folder'); process.exit(2); }
const kinds = process.env.ONLY ? [process.env.ONLY] : process.env.PART === '1' ? ['A', 'B', 'C'] : process.env.PART === '2' ? ['D'] : process.env.PART === '3' ? ['E'] : ['A', 'B', 'C', 'D', 'E'];
let bad = 0;
const check = (name, ok, more = '') => { console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${!ok && more ? '\n      ' + String(more).split('\n').join('\n      ') : ''}`); if (!ok) bad++; };
const sleep = ms => new Promise(r => setTimeout(r, ms));
const ESC = '\x1b';
// Outcomes, not wording. The checks below look at what happened (exit code, version, what is on disk, which part
// failed, the marks the root side sent, the screen's shape), and at exact words only where the words are the point.
// Everything in a folder: each path with its size, change time and inode. The same before and after: nothing changed.
const tree = dir => { const out = []; const walk = d => { for (const n of readdirSync(d).sort()) { const p = join(d, n), s = lstatSync(p); out.push(`${p.slice(dir.length)} ${s.size} ${s.mtimeMs} ${s.ino}`); if (s.isDirectory() && !s.isSymbolicLink()) walk(p); } }; walk(dir); return out.join('\n'); };
// The root side's marks, read the way the screen reads them.
const marks = out => out.split('\n').filter(Boolean).map(l => parse(l) || { kind: 'words', words: l });
const lastEnd = out => marks(out).filter(m => m.kind === 'end').pop() || {};
// Plain lines: the parts are the lines that start at the edge (the header too, on the screen's plain printer).
const edge = t => t.replace(/\r/g, '').split('\n').filter(l => l && !/^\s/.test(l));
// The screen: header, blank, the parts, blank, the ending (and what is new). Each part's mark: ✓, ! or a spinner.
const SPIN = '⠋⠙⠹⠸⠼⠴⠦⠧⠇⠏';
const drawn = text => { const b = text.split('\n\n'), list = b.length > 2 ? b[1].split('\n') : [], end = (b.length > 2 ? b[2] : b[1]) || '';
  return { list, parts: list.filter(l => /^ {2}\S /.test(l)).map(l => l[2]), end, mark: end[2] || '', rest: b.slice(3).join('\n\n') }; };
const oneLine = t => t.split('\n').filter(Boolean).length === 1;

// ---- A. the reader ----
function reader() {
  const feed = chunks => { const got = []; const r = lines(l => got.push(l)); for (const c of chunks) r.push(c); r.end(); return got; };
  const stream = '@batcave step ask Asking GitHub for the newest version\n@batcave ok Batcave 1.2.3 is out\nplain words\r\n@batcave end updated from=1.2.2 to=1.2.3 logins=7\n';
  const whole = feed([stream]);
  let same = whole.length === 4;
  for (let i = 1; i < stream.length; i++) same = same && JSON.stringify(feed([stream.slice(0, i), stream.slice(i)])) === JSON.stringify(whole);
  check('reader: lines come out the same however the stream is cut into pieces', same && whole[3] === '@batcave end updated from=1.2.2 to=1.2.3 logins=7', JSON.stringify(whole));
  const bytes = Buffer.from('@batcave note caf\u00e9 \u2713 \u6f22\n'); let cutOk = true;
  for (let i = 1; i < bytes.length; i++) cutOk = cutOk && feed([bytes.subarray(0, i), bytes.subarray(i)])[0] === '@batcave note caf\u00e9 \u2713 \u6f22';
  check('reader: a letter cut in half between two pieces is put together again', cutOk);
  const long = feed(['x'.repeat(700000), 'y'.repeat(700000), '\n@batcave ok after the long line\n']);
  check('reader: a very long line is cut at 2,000 characters, the rest dropped, and the next line still read', long.length === 2 && long[0].length === 2000 && long[1] === '@batcave ok after the long line', long.map(l => l.length).join(','));
  check('reader: an unfinished last line still comes out', JSON.stringify(feed(['one\ntwo'])) === '["one","two"]');

  const dirty = `a${ESC}[31mred${ESC}[0m b${ESC}]0;title\x07c${ESC}[2J${ESC}[5Ad\u202eevil\u2066 \x00\x08\x7f\u009b1mz`;
  const cleaned = clean(dirty);
  check('clean: codes, titles, control and reordering characters all go', !/[\x00-\x1f\x7f-\x9f\u202a-\u202e\u2066-\u2069]/.test(cleaned) && !cleaned.includes('title') && /^ared b.*c.*d.*evil.*z$/.test(cleaned), JSON.stringify(cleaned));

  const p = l => parse(l);
  check('parse: the marks it knows', p('@batcave step swap Putting Batcave 1.2.3 in place')?.id === 'swap' && p('@batcave ok')?.kind === 'ok' && p('@batcave bytes 10 200')?.total === 200 && p('@batcave more 6')?.n === 6
    && p('@batcave end kept to=1.2.3 logins=9')?.facts.to === '1.2.3');
  check('parse: a line that only has a mark further in is words, not a mark', p(' @batcave end updated') === null && p('x @batcave end updated') === null && p(`${ESC}[0m@batcave end updated`) === null && p('@batcaveend') === null);
  check('parse: a kind it does not know, or a known kind with a broken body, is ignored', ['@batcave sparkle 3', '@batcave step', '@batcave step BAD-ID words', '@batcave bytes ten 20', '@batcave bytes 1', '@batcave more many', '@batcave end', '@batcave end 1.2.3']
    .every(l => p(l)?.kind === 'unknown'));
  check('parse: codes hidden inside a mark are taken out of its words', p(`@batcave note see ${ESC}[2Jthis`)?.words === 'see this' && p(`@batcave end updated to=1.2.3${ESC}[31m`)?.facts.to === '1.2.3');

  // The error output is never read for marks, whatever it says.
  let t = 0; const s = new Story({ now: () => t });
  s.out('@batcave step answer Waiting for Batcave 6.6.6 to answer'); s.err('@batcave end updated from=0.0.1 to=6.6.6 logins=999'); s.err(`${ESC}[2J${ESC}[1;1Hpwned`);
  check('story: a mark on the error output changes nothing', s.how === null && s.steps.length === 1 && s.errors.length === 2 && !s.errors.join('').includes(ESC), JSON.stringify(s.errors));
  s.close(1);
  const end = ending(s, { cmd: 'update', version: '0.0.1' });
  check('story: an update that ended badly is never called good, whatever marks came', !end.good && s.steps[0].state === 'bad', JSON.stringify(end));
  const lying = new Story({ now: () => t }); lying.out('@batcave step ask Asking'); lying.out('@batcave end updated from=0.0.1 to=0.0.2'); lying.close(1);
  check('story: "updated" with a failed exit is not shown as updated', !ending(lying, { cmd: 'update', version: '0.0.1' }).good);

  // A newer updater under this screen: parts it has never heard of, kinds it does not know, lines that are just words.
  const n = new Story({ now: () => t }); let mid = '';
  for (const l of ['@batcave more 3', '@batcave step warmup Warming the engines', 'some words nobody planned', '@batcave sparkle 1 2 3', '@batcave ok ready', '@batcave step polish Polishing', '@batcave end shiny version=1.2.3 mood=good'])
    { t += 1500; n.out(l); if (l.includes('sparkle')) mid = n.running.note; }
  n.close(0);
  const drawn = frame(n, { cols: 80, now: t, whole: true }).map(l => l.map(x => x[0]).join(''));
  check('story: a newer updater still reads fine', n.steps.length === 2 && mid === 'some words nobody planned' && n.steps[0].found === 'ready' && drawn.length === 2 && ending(n, { cmd: 'update', version: '1.2.2' }).good,
    drawn.join('\n'));

  // Nothing drawn is ever wider than the window (which is never taken for narrower than 25 columns: a narrower one gets 24-column lines).
  const w = new Story({ now: () => t });
  w.out('@batcave more 4'); w.out('@batcave step release ' + 'Checking a release with a very long name '.repeat(4)); w.out('@batcave ok ' + 'found '.repeat(40));
  w.out('@batcave step parts \u6f22\u5b57\u6f22\u5b57\u6f22\u5b57 \ud83d\ude80\ud83d\ude80 wide letters and emoji in a part'); w.out('@batcave note ' + '\u6f22'.repeat(100));
  w.out('@batcave step node Downloading'); w.out('@batcave bytes 1234567 58355930');
  let fits = true, worst = '';
  for (const cols of [200, 80, 40, 25, 12]) for (const whole of [false, true]) {
    const st = whole ? Object.assign(Object.create(Story.prototype), w, { steps: w.steps.map(x => ({ ...x, state: x.state === 'run' ? 'bad' : x.state, found: x.found || 'why '.repeat(60) })), errors: ['e'.repeat(300), 'words '.repeat(80)] }) : w;
    const all = [...frame(st, { cols, now: t + 5000, whole }), ...closing(ending(Object.assign(st, { code: whole ? 1 : null, how: whole ? 'kept' : null, facts: { to: '1.2.3', logins: '12' } }), { cmd: 'update', version: '1.2.2' }), { cols, notes: wrap('word '.repeat(60), Math.max(20, Math.min(cols - 5, 76))), to: '1.2.3' })];
    for (const l of all) { const text = l.map(x => x[0]).join(''); if (width(text) > Math.max(24, cols - 1)) { fits = false; worst = `${cols} columns: ${width(text)} wide: ${text}`; } }
  }
  check('drawing: no line is wider than the window, at 200, 80, 40 and 25 columns, or than 24 columns in a narrower one, with long and wide text', fits, worst);
  check('drawing: wide letters count two columns, and a cut shows …', width('\u6f22\u5b57') === 4 && width('e\u0301') === 1 && fit('abcdefgh', 5) === 'abcd…' && width(fit('\u6f22\u5b57\u6f22\u5b57', 5)) <= 5 && wrap('aa bb cc', 5).join('|') === 'aa bb|cc');

  // Under the running part: its note; while a download runs, how far it is; after ten quiet seconds, why it may be slow.
  let clock = 0; const q = new Story({ now: () => clock }); q.out('@batcave step ask Asking GitHub for the newest version');
  const under = () => frame(q, { cols: 80, now: clock }).slice(1).map(l => l.map(x => x[0]).join('')).join('|');
  const quiet = under(); clock = 11000; const slow = under(); q.out('@batcave note still here'); const noted2 = under();
  q.out('@batcave step parts Checking'); q.out('@batcave note downloading Node.js v1.2.3'); q.out('@batcave bytes 14680064 58355930'); const coming = under();
  q.out('@batcave bytes 99 0'); const unknown = under(); q.err('curl: (6) Could not resolve host'); q.out('@batcave step other Something'); const errNote = under();
  check('drawing: a quiet part gets a line after 10s; a note or error replaces it', quiet === '' && slow.trim() !== '' && !slow.includes('|') && noted2.trim() === 'still here' && errNote.endsWith('curl: (6) Could not resolve host'), [quiet, slow, noted2, errNote].join('\n'));
  check('drawing: a download shows a bar and both sizes; no bar if size unknown', /█+░+/.test(coming) && coming.includes('v1.2.3') && coming.includes('14.0 MB') && coming.includes('55.7 MB') && !/[█░]/.test(unknown) && unknown.includes('1 KB'), coming + '\n' + unknown);

  // apply.sh's closing "Note: ..." lines come when no part is running: they are kept, and shown under the list.
  const ln = new Story({ now: () => 0 }); ln.out('@batcave step answer Waiting'); ln.out('@batcave ok it answers'); ln.out("@batcave note Note: /usr/local/bin/batcave is another program, so Batcave's command is /Library/Batcave/bin/batcave"); ln.out('@batcave end updated from=1.2.2 to=1.2.3'); ln.close(0);
  const shown = frame(ln, { cols: 80, whole: true }).map(l => l.map(x => x[0]).join(''));
  check('drawing: a note sent when no part runs is kept', shown.length === 3 && shown.slice(1).join(' ').replace(/\s+/g, ' ').trim() === "Note: /usr/local/bin/batcave is another program, so Batcave's command is /Library/Batcave/bin/batcave" && shown.every(l => width(l) <= 79), shown.join('\n'));

  // The part that cannot be interrupted: the root side says when it starts and ends.
  const h = new Story({ now: () => 0 }); h.out('@batcave step swap Putting Batcave 1.2.3 in place and starting it'); const before = h.held; h.out('@batcave hold on'); const during = h.held;
  h.wait = HELD; const told = frame(h, { cols: 80, now: 0 }).map(l => l.map(x => x[0]).join(''));
  h.out('@batcave hold off'); const after = [h.held, h.settled, h.wait].join();
  const afterIt = ending(h, { cmd: 'update', version: '1.2.2', stopped: 'Ctrl-C' }).more[0], notHeld = new Story(); notHeld.out('@batcave step swap Putting');
  check('the held part: hold marks switch it; its line shows under the part', before === false && during === true && told.length === 2 && told[1].trim() === HELD && after === 'false,true,' && parse('@batcave hold perhaps').kind === 'unknown', told.join('\n') + after);
  check('the held part: stopped after it, no repair asked; stopped unheld, repair asked', !/batcave repair/.test(afterIt) && /batcave repair/.test(ending(notHeld, { cmd: 'update', version: '1.2.2', stopped: 'Ctrl-C' }).more[0]), afterIt);

  // Every ending: good or bad, with the values it is about, and every failure named apart from the others.
  const ends = (how, code, facts = {}, steps = ['@batcave step ask Asking']) => { const st = new Story({ now: () => 0 }); for (const l of steps) st.out(l); if (how) st.out(`@batcave end ${how} ${Object.entries(facts).map(([k, v]) => `${k}=${v}`).join(' ')}`); st.close(code); const e = ending(st, { cmd: 'update', version: '0.9.0' }); return { ...e, said: [e.main, ...e.details, ...e.more].join(' | ') }; };
  const cases = [   // [name, ending, good, values it must show, things it must not show]
    ['updated', ends('updated', 0, { from: '0.9.0', to: '0.9.1', logins: '214' }), true, ['0.9.0', '0.9.1', '214']],
    ['newest', ends('newest', 0, { version: '0.9.0' }), true, ['0.9.0']],
    ['repaired', ends('repaired', 0, { version: '0.9.0', logins: '1' }), true, ['0.9.0']],
    ['browser', ends('browser', 0, {}), true, ['0.9.0']],
    ['busy', ends('busy', 1), false, []],
    ['offline', ends('offline', 1), false, ['batcave update']],
    ['mismatch', ends('mismatch', 1), false, ['batcave update']],
    ['chrome', ends('chrome', 1), false, ['batcave update']],
    ['kept', ends('kept', 1, { to: '0.9.1', logins: '214' }), false, ['0.9.1', '0.9.0', '214'], ['batcave list']],
    ['kept, fewer logins', ends('kept', 1, { to: '0.9.1', logins: '200', before: '214' }), false, ['0.9.1', '0.9.0', '200', '214', 'batcave list']],
    ['broken', ends('broken', 1, { to: '0.9.1' }), false, ['0.9.1', 'batcave repair']],
    ['no ending', ends('', 1), false, []],
    ['never started', ends('', 1, {}, []), false, []],
    ['hostile facts', ends('updated', 0, { from: 'x;rm', to: `1.2.3${ESC}[31m`, logins: 'many' }), true, ['0.9.0', '1.2.3'], ['x;rm', 'many', ESC]],
    ['updated, uncounted', ends('updated', 0, { from: '0.9.0', to: '0.9.1', logins: '214', uncounted: '1' }), true, ['0.9.1', '214', 'batcave list']],
    ['repaired, uncounted', ends('repaired', 0, { version: '0.9.0', logins: '214', uncounted: '1' }), true, ['0.9.0', '214', 'batcave list']],
  ];
  const off = cases.filter(([, e, good, has, hasNot = []]) => e.good !== good || !has.every(v => e.said.includes(v)) || hasNot.some(v => e.said.includes(v))).map(([name, e]) => `${name}: ${e.said}`);
  const failures = cases.filter(([name, e]) => !e.good && name !== 'kept, fewer logins').map(([, e]) => e.main);
  const timed = cases.filter(([name]) => ['updated', 'repaired', 'updated, uncounted'].includes(name)).every(([, e]) => e.details.some(d => /^\d+s$/.test(d)));
  const extra = cases.find(([n]) => n === 'updated, uncounted')[1].more.length === 1 && cases.find(([n]) => n === 'updated')[1].more.length === 0;
  check(`endings: all ${cases.length} right good/bad, with their values`, off.length === 0, off.join('\n'));
  check('endings: each failure named apart; times shown; uncounted adds a line', new Set(failures).size === failures.length && timed && extra, failures.join('\n'));

  // What's new, from the installed manifest.
  const app = join(DIR, 'notes-app'); mkdirSync(join(app, 'release'), { recursive: true });
  const put = m => writeFileSync(join(app, 'release/manifest.json'), typeof m === 'string' ? m : JSON.stringify(m));
  put({ version: '1.2.3', notes: `First ${ESC}[31mthing${ESC}[0m\u202e.\n\n\n${'long words here '.repeat(20)}\n\x07` });
  const nw = whatsNew(app, '1.2.3', 80);
  check("what's new: cleaned of codes, broken at 76 columns, blank lines kept single", nw[0] === 'First thing.' && nw[1] === '' && nw.every(l => width(l) <= 76 && !/[\x00-\x1f\u202e]/.test(l)) && nw.length === 7, JSON.stringify(nw));
  put({ version: '1.2.3', notes: Array.from({ length: 40 }, (_, i) => 'line ' + i).join('\n') });
  check("what's new: never more than a screenful", whatsNew(app, '1.2.3').length === 14 && /releases$/.test(whatsNew(app, '1.2.3')[13]));
  put({ version: '1.2.4', notes: 'for another version' }); const other = whatsNew(app, '1.2.3'); put('{not json'); const broken = whatsNew(app, '1.2.3'); put({ version: '1.2.3', notes: 7 });
  check("what's new: nothing for another version, a broken file, or notes that are not text", other.length === 0 && broken.length === 0 && whatsNew(app, '1.2.3').length === 0 && whatsNew(join(DIR, 'nowhere'), '1.2.3').length === 0);
}

// ---- B. the shell functions, pulled out of the real files ----
const between = (file, name) => { const t = readFileSync(join(ROOT, file), 'utf8'), a = t.indexOf(`# --- ${name}: begin`), b = t.indexOf(`# --- ${name}: end`); if (a < 0 || b < a) throw new Error(`${file} has no "${name}" block`); return t.slice(a, b); };
// Runs lines of shell under /bin/bash with the scripts' own flags. gone: the reader of its output leaves at once.
function bash(script, { env = {}, gone = false } = {}) {
  const file = join(DIR, `sh-${Math.random().toString(36).slice(2)}.sh`); writeFileSync(file, 'set -euo pipefail\n' + script);
  if (!gone) { const r = spawnSync('/bin/bash', [file], { env: { PATH: '/usr/bin:/bin', ...env }, encoding: 'utf8' }); return { code: r.status, out: r.stdout, err: r.stderr }; }
  return new Promise(done => { const c = spawn('/bin/bash', [file], { env: { PATH: '/usr/bin:/bin', ...env }, stdio: ['ignore', 'pipe', 'pipe'] }); c.stdout.destroy(); c.stderr.destroy(); c.on('close', (code, sig) => done({ code, sig })); });
}
async function shell() {
  const progress = between('setup/apply.sh', 'progress');

  const story = `
step release "Checking the release"
ok "Batcave 1.2.3, matches its checksum"
step parts "Checking Node.js and Google Chrome"
note "keeping the batcave's own Chrome 159.0.1"
step program "Getting Batcave 1.2.3 ready"
step answer "Waiting for Batcave 1.2.3 to answer"
STEPS=0
bad "The new version did not answer."
step back "Putting the old version back"
ok "The old version is running again."
finish kept "to=1.2.3" "logins=7"
echo reached-the-end > "$END"
`;
  const end = join(DIR, 'end-marker');
  const timed = bash(progress + 'step a "Slow part"\n/bin/sleep 1.2\nok "found it"\nstep b "Quick part"\nok\nsay "It took $((SECONDS - BEGAN))s."\n');
  const tl = timed.out.split('\n').filter(Boolean);
  check('apply.sh: a part of a second or more shows its time', timed.code === 0 && edge(timed.out).length === 3 && tl.length === 5 && /\([12]s\)$/.test(tl[1]) && !/\(\d+s\)/.test(tl[3]) && tl[1].includes('found it'), JSON.stringify(timed.out));

  // Nobody reading: every line fails to be written, and the work still goes on to its end.
  for (const [name, env] of [['plain lines', {}], ['marks', { BATCAVE_SCREEN: '1' }]]) {
    rmSync(end, { force: true });
    const r = await bash(progress + '/bin/sleep 0.3\n' + story.repeat(3) + 'warn "to nobody"\nnote "to nobody"\n/bin/sh -c \'echo "a warning from a program this script runs" >&2; echo more; exit 0\'\n' + story, { env: { END: end, ...env }, gone: true });
    check(`apply.sh with nobody reading its output (${name}): no line of its own or of a program it runs can stop the work, or turn up later in a file it writes`, r.code === 0 && existsSync(end) && readFileSync(end, 'utf8') === 'reached-the-end\n', JSON.stringify(r) + (existsSync(end) ? readFileSync(end, 'utf8') : ''));
  }
  const rootText = readFileSync(join(ROOT, 'setup/batcave-root.sh'), 'utf8'), calls = rootText.split('\n').filter(l => /(^|[;{ ])mark (step|ok|more|end|note|bad) /.test(l) && !/^\s*#/.test(l));
  const risky = calls.filter(l => [...l.matchAll(/mark (?:step|ok|more|end|note|bad) ((?:"[^"]*"|[^;"}]+)*)/g)].some(m => /\$\(|`/.test(m[1])));
  check(`batcave-root.sh: none of its ${calls.length} marks runs a command (a mark must not be able to fail)`, calls.length >= 10 && risky.length === 0, risky.join('\n'));

  // fetch: the download runs beside a loop that says how far it is. curl here is a stand-in that takes its time.
  const slow = (rc, secs) => `curl() { local out='' a prev=''; for a in "$@"; do [ "$prev" != -o ] || out=$a; prev=$a; done; : > "$out"; local i; for i in 1 2 3 4; do printf '%01024d' 0 >> "$out"; /bin/sleep ${secs}; done; return ${rc}; }\n`;
  const got = join(DIR, 'fetched');
  const d1 = bash(progress + slow(0, 0.3) + `fetch https://nodejs.org/x "${got}" 4096 || fail "could not download"\nsay "size $(/usr/bin/stat -f %z "${got}")"\n`, { env: { BATCAVE_SCREEN: '1' } });
  const sizes = [...d1.out.matchAll(/^@batcave bytes (\d+) 4096$/gm)].map(m => Number(m[1]));
  check('apply.sh: a download says how much has arrived while it runs, and ends with the whole file', d1.code === 0 && sizes.length >= 2 && sizes.every((n, i) => n <= 4096 && (!i || n >= sizes[i - 1])) && /^size 4096$/m.test(d1.out), JSON.stringify(d1));
  const d2 = bash(progress + slow(22, 0.1) + `fetch https://nodejs.org/x "${got}" 0 || fail "could not download Node.js. Nothing changed."\necho not-reached\n`);
  check('apply.sh: a failed download stops it, exit 1, with the reason', d2.code === 1 && d2.err.includes('could not download Node.js. Nothing changed.') && d2.err.split('\n').filter(Boolean).length === 1 && !/not-reached/.test(d2.out), JSON.stringify(d2));
  const d3 = bash(progress + slow(0, 1.4) + `fetch https://nodejs.org/x "${got}" 0\n`);
  check('apply.sh: a long download gets 1-2 plain progress lines', d3.code === 0 && /^ +\d+ MB/m.test(d3.out) && d3.out.split('\n').filter(Boolean).length <= 2, JSON.stringify(d3.out));
  check('apply.sh: when a download ends, its helper has ended too and left nothing', !existsSync(got + '.coming') && bash(progress + slow(0, 0.2) + `fetch https://nodejs.org/x "${got}" 0\njobs -r | /usr/bin/wc -l\n`).out.trim() === '0');
  // Ctrl-C in the middle of a download (the terminal sends it to everything the command started): nothing stays behind.
  const cfile = join(DIR, 'ctrlc.sh'); writeFileSync(cfile, 'set -euo pipefail\n' + progress + slow(0, 5) + `fetch https://nodejs.org/x "${got}" 0\n`);
  const cc = spawn('/bin/bash', [cfile], { env: { PATH: '/usr/bin:/bin', BATCAVE_SCREEN: '1' }, stdio: 'ignore', detached: true });
  await sleep(1200); process.kill(-cc.pid, 'SIGINT'); await sleep(2000);
  const left = spawnSync('/usr/bin/pgrep', ['-g', String(cc.pid)], { encoding: 'utf8' }).stdout.trim();
  check('apply.sh: Ctrl-C during a download leaves no helper running behind it', left === '', 'still running: ' + left);
  if (left) try { process.kill(-cc.pid, 'SIGKILL'); } catch {}

  // The hold: from guard to unguard a Ctrl-C, a closed window and a polite stop do nothing; afterwards they stop the
  // script again, as before. Each is sent the way a terminal sends Ctrl-C: to everything the script started.
  const hold = between('setup/apply.sh', 'hold'), stg = join(DIR, 'stg'); mkdirSync(stg, { recursive: true });
  const held = (sig, env = {}) => new Promise(done => {
    const f = join(DIR, `hold-${sig}.sh`), reached = join(DIR, `held-${sig}`); rmSync(reached, { force: true });
    writeFileSync(f, 'set -euo pipefail\n' + progress + hold + `STAGE="${stg}"\nguard\n/bin/sleep 1.5\nunguard\necho "$SETTLED" > "${reached}"\n/bin/sleep 3\necho the-tail-ran-on >> "${reached}"\n`);
    const c = spawn('/bin/bash', [f], { env: { PATH: '/usr/bin:/bin', ...env }, stdio: ['ignore', 'pipe', 'pipe'], detached: true }); let out = ''; c.stdout.on('data', d => out += d);
    setTimeout(() => process.kill(-c.pid, sig), 500); setTimeout(() => { try { process.kill(-c.pid, sig); } catch {} }, 2300);
    c.on('close', (code, by) => done({ code, by, out, reached: existsSync(reached) ? readFileSync(reached, 'utf8') : '' }));
  });
  for (const sig of ['SIGINT', 'SIGHUP', 'SIGTERM']) {
    const r = await held(sig);
    check(`apply.sh, ${sig} during the part that swaps the versions: held off; sent again afterwards it stops the script as before`, r.reached === '1\n' && r.by === sig && r.out === '', JSON.stringify(r));
  }
  const heldMarks = await held('SIGINT', { BATCAVE_SCREEN: '1' });
  check('apply.sh, screen marks: hold on, then hold off, nothing else', JSON.stringify(marks(heldMarks.out)) === JSON.stringify([{ kind: 'hold', on: true }, { kind: 'hold', on: false }]) && heldMarks.reached === '1\n', JSON.stringify(heldMarks));

  // The stand-in Mac runs the real scripts: only the three folders they write to are moved.
  for (const f of ['setup/apply.sh', 'setup/batcave-root.sh']) {
    const real = readFileSync(join(ROOT, f), 'utf8').split('\n'), there = moved(real.join('\n'), '/SB').split('\n');
    const changed = real.filter((l, i) => l !== there[i]);
    check(`the stand-in Mac runs ${f} word for word, but for the folders it writes to`, real.length === there.length && changed.length > 3 && changed.every(l => /\/Library\/|\/Applications\/|\/usr\/local\/bin/.test(l)));
  }
}

// ---- C and D share one stand-in Mac ----
let world, PTY;
const sandboxed = (cmd, args, opts) => spawn('/usr/bin/sandbox-exec', ['-p', NO_SUDO, cmd, ...args], opts);
// The root side alone, the way sudo starts it. gone: nobody reads what it says.
function root(args, { env = {}, gone = false } = {}) {
  return new Promise(done => {
    const c = sandboxed(world.sudo, [world.root, ...args], { env: world.env(env), stdio: ['ignore', 'pipe', 'pipe'] });
    let out = '', err = ''; if (gone) { c.stdout.destroy(); c.stderr.destroy(); } else { c.stdout.on('data', d => out += d); c.stderr.on('data', d => err += d); }
    c.on('close', code => done({ code, out, err }));
  });
}
const seconds = t => t.replace(/ \(\d+s\)/g, '').replace(/It took \d+s\./, 'It took Ns.');
// The root side with something sent to it mid-way, the way a terminal sends Ctrl-C: to everything the command started.
// at 'swap': the old version is moved aside and the new one not yet in (the stand-in Mac pauses there). at 'early':
// still checking. at 'apply': sent to apply.sh alone (for a signal it cannot hold off).
function interrupted(args, sig, at, env = {}) {
  return new Promise(done => {
    const c = sandboxed(world.sudo, [world.root, ...args], { env: world.env(at === 'early' ? { FAKE_PACE: '1', FAKE_SLEEP: '', ...env } : { FAKE_SWAP_WAIT: '1.5', ...env }), stdio: ['ignore', 'pipe', 'pipe'], detached: true });
    let out = '', err = '', sent = false; c.stdout.on('data', d => out += d); c.stderr.on('data', d => err += d);
    const t = setInterval(() => {
      if (sent || !(at === 'early' ? /Checking Node\.js and Google Chrome/.test(out) : world.swapping())) return;
      sent = true;
      setTimeout(() => { try { if (at === 'apply') process.kill(Number(execFileSync('/usr/bin/pgrep', ['-g', String(c.pid), '-f', 'setup/apply.sh'], { encoding: 'utf8' }).trim().split('\n')[0]), sig); else process.kill(-c.pid, sig); } catch {} }, 300);
    }, 40);
    c.on('close', code => { clearInterval(t); const log = join(world.STATE, 'update.log'); done({ code, out, err, sent, batcave: world.answers(), stages: world.stages(), lock: existsSync(join(world.STATE, 'lock')), log: existsSync(log) ? readFileSync(log, 'utf8') : '' }); });
  });
}
const whole = (r, version) => r.sent && r.batcave && r.batcave.version === version && r.batcave.logins === 214 && r.stages.length === 0 && !r.lock;

async function scripts() {
  // The first install, as the installer runs it: the plain lines.
  const first = world.first.stdout;
  const fl = first.split('\n').filter(Boolean), last1 = fl[fl.length - 1];
  check('first install: 6 parts in order, then one closing line, no codes', fl.filter(l => /^\d of 6 /.test(l)).map(l => l[0]).join('') === '123456' && edge(first).length === 7 && ['0.0.1', '214'].every(v => last1.includes(v))
    && world.first.stderr === '' && !first.includes(ESC) && !/@batcave/.test(first) && world.version() === '0.0.1', first + world.first.stderr);

  // The hourly self-update and the plain `update`: plain lines, never the screen's marks.
  const both = async (name, args, prepare, env = {}) => {
    world.reset(); prepare(); const was = tree(world.APP), r = await root(args, { env }); const now = { ...r, out: seconds(r.out), version: world.version(), same: tree(world.APP) === was };
    check(`${name}: plain lines, no marks`, !/@batcave/.test(now.out + now.err), JSON.stringify(now));
    return now;
  };
  const alone = async (args, prepare) => { world.reset(); prepare(); const was = tree(world.APP), x = await root(args); return { ...x, out: seconds(x.out), version: world.version(), same: tree(world.APP) === was }; };
  let r = await alone(['update', '--background'], () => {});
  check('self-update, nothing new: one line, nothing changed', r.code === 0 && oneLine(r.out) && r.out.includes('0.0.1') && r.err === '' && r.same, r.out + r.err);
  r = await alone(['update', '--background'], () => { world.serve('0.0.2'); writeFileSync(join(world.SB, 'tabs'), '2'); writeFileSync(join(world.SB, 'idle'), '30'); });
  check('self-update in the background, an agent at work: waits, and says nothing', r.code === 0 && r.out === '' && r.err === '' && r.version === '0.0.1');
  r = await both('self-update in the background, another one running', ['update', '--background'], () => world.busy(true));
  check('self-update, another running: exit 0, one line, nothing changed', r.code === 0 && oneLine(r.out) && r.version === '0.0.1' && r.same && world.running(), r.out + r.err);
  r = await both('self-update in the background, GitHub out of reach', ['update', '--background'], () => world.offline(true));
  check('self-update, GitHub out of reach: exit 1, a reason, nothing changed', r.code === 1 && r.err.trim() !== '' && r.version === '0.0.1' && r.same && world.running(), r.out + r.err);
  r = await both('self-update in the background, a release changed after signing', ['update', '--background'], () => world.tamper('0.0.2'));
  check('self-update, download not matching its manifest: refused, nothing changed', r.code === 1 && r.version === '0.0.1' && r.same && world.running(), r.out + r.err);
  // When the hourly job installs something, its output file (nobody watches it) gets one line a part and the closing
  // line, as they always were, not what each part found. What went wrong is still all there.
  world.reset(); world.serve('0.0.2'); r = await root(['update', '--background']);
  const ol = seconds(r.out).split('\n').filter(Boolean), parts6 = l => l.slice(0, 6).every((x, i) => x.startsWith(`${i + 1} of 6 `));
  check('self-update, new release: installed; 6 part lines and a closing line', r.code === 0 && world.version() === '0.0.2' && world.running() && r.err === '' && ol.length === 7 && parts6(ol) && ['0.0.1', '0.0.2', '214'].every(v => ol[6].includes(v)), r.out + r.err);
  world.reset(); world.serve('0.0.3'); r = await root(['update', '--background']);
  check('self-update, release that fails: old version back after the 6 parts, why on stderr', r.code === 1 && world.version() === '0.0.1' && world.running() && edge(r.out).length === 7 && parts6(edge(r.out)) && /broken on purpose/.test(r.err) && r.err.includes('214'), r.out + r.err);
  // A download that takes a while: a person at a terminal is told how much has come, the hourly job's file is not.
  world.reset(); world.serve('0.0.4'); r = await root(['update', '--background'], { env: { FAKE_SLOW_NODE: '6', FAKE_SLEEP: '' } });
  world.reset(); world.serve('0.0.4'); const watched = await root(['update'], { env: { FAKE_SLOW_NODE: '6', FAKE_SLEEP: '' } });
  const sl = seconds(r.out).split('\n').filter(Boolean);
  check('self-update, slow Node.js: no progress lines in the job file; a terminal gets them', r.code === 0 && world.version() === '0.0.4' && r.err === '' && sl.length === 7 && parts6(sl) && !/\d+ MB/.test(r.out)
    && watched.code === 0 && /^ +\d+ MB/m.test(watched.out) && watched.out.includes('v99.0.0'), r.out + r.err + watched.out.slice(0, 400));
  r = await both('the installer run again (update --or-repair)', ['update', '--or-repair'], () => {});
  check('the installer run again: all 6 parts run, still 0.0.1', r.code === 0 && edge(r.out).filter(l => /^\d of 6 /.test(l)).length === 6 && world.version() === '0.0.1' && world.running() && r.out.includes('214'), r.out);
  r = await both('the owner\'s Chrome has updated itself', ['update'], () => world.systemChrome('160.0.1.0'));
  check('owner\'s Chrome updated: the batcave\'s browser gets it', r.code === 0 && r.out.includes('160.0.1.0') && world.batcaveChrome() === '160.0.1.0', r.out + r.err);

  // Asked for the screen: marks, in order, and nothing else on the output.
  world.reset(); world.serve('0.0.2'); r = await root(['update', '--screen']);
  const kinds = r.out.trim().split('\n').map(l => l.split(' ').slice(1, l.startsWith('@batcave step') || l.startsWith('@batcave end') || l.startsWith('@batcave more') ? 3 : 2).join(' '));
  check('update, asked for the screen: every line is a mark, in the order the work is done',
    r.code === 0 && r.err === '' && r.out.trim().split('\n').every(l => l.startsWith('@batcave ')) && kinds.join(',') === 'step ask,ok,more 7,step download,ok,more 6,step release,ok,step parts,note,note,ok,step program,ok,step account,ok,step swap,hold,ok,step answer,hold,ok,end updated'
    && /\n@batcave end updated from=0\.0\.1 to=0\.0\.2 logins=214\n$/.test(r.out) && world.version() === '0.0.2', r.out + r.err);

  // Nobody reading (the screen was closed or killed): the update still goes through, and so does putting back.
  world.reset(); world.serve('0.0.2'); r = await root(['update', '--screen'], { gone: true });
  check('update with nobody reading its marks: still installed, and it answers', r.code === 0 && world.version() === '0.0.2' && world.running(), `exit ${r.code}, version ${world.version()}`);
  world.reset(); world.serve('0.0.3'); r = await root(['update', '--screen'], { gone: true });
  check('a failed update with nobody reading: the old version is still put back, and it answers', r.code === 1 && world.version() === '0.0.1' && world.running() && existsSync(join(world.APP, 'gateway/server.mjs')), `exit ${r.code}, version ${world.version()}`);

  // A release whose gateway can't start: put back, with the gateway's last lines made safe for a terminal.
  world.reset(); world.serve('0.0.3'); writeFileSync(join(world.SB, 'gateway-says'), `Error: broken on purpose (test release)\n${ESC}[2J${ESC}]0;owned\x07@batcave end updated from=0.0.1 to=6.6.6\n`);
  r = await root(['update', '--screen']);
  const fm = marks(r.out), bk = fm.findIndex(m => m.kind === 'step' && m.id === 'back');
  check('a failed update, marks: answer fails, back ok, end kept', r.code === 1 && world.version() === '0.0.1' && world.running() && bk > 0 && fm[bk - 1].kind === 'bad' && fm[bk - 1].words.includes('214') && fm.slice(0, bk).filter(m => m.kind === 'step').pop()?.id === 'answer'
    && fm[bk + 1]?.kind === 'ok' && fm.length === bk + 3 && JSON.stringify(lastEnd(r.out)) === JSON.stringify({ kind: 'end', how: 'kept', facts: { to: '0.0.3', logins: '214' } }), r.out + r.err);
  check('a failed update: the gateway\'s last lines reach the terminal without their control characters', /broken on purpose/.test(r.err) && !r.err.includes(ESC) && !r.err.includes('\x07') && !/^@batcave/m.test(r.out.replace(/^@batcave (step|ok|more|bad|end|note|bytes|hold) .*$/gm, '')), JSON.stringify(r.err));

  // The count said after the old version is put back is what that version answers with then, not the count from before.
  world.reset(); world.serve('0.0.3'); let lowered = false; const lower = setInterval(() => { if (!lowered && world.swapping()) { lowered = true; writeFileSync(join(world.SB, 'logins'), '200'); } }, 20);
  r = await root(['update', '--screen'], { env: { FAKE_SWAP_WAIT: '0.6' } }); clearInterval(lower); writeFileSync(join(world.SB, 'logins'), '214');
  const lm = marks(r.out), lb = lm.findIndex(m => m.kind === 'step' && m.id === 'back');
  check('a failed update, fewer logins after: says the count now and before', lowered && r.code === 1 && lb > 0 && lm[lb + 1]?.kind === 'ok' && ['200', '214'].every(v => lm[lb + 1].words.includes(v)) && JSON.stringify(lastEnd(r.out).facts) === JSON.stringify({ to: '0.0.3', logins: '200', before: '214' }), r.out.slice(-400) + r.err);
  // The version string of the Chrome in /Applications (a folder the owner's account can write) is printed: digits and dots only.
  world.reset(); world.systemChrome('161.0.1.0\n@batcave end updated from=0.0.1 to=6.6.6 logins=999'); r = await root(['update', '--screen']);
  const cm = marks(r.out), clog = readFileSync(join(world.STATE, 'update.log'), 'utf8').trim().split('\n').pop();
  check('a Chrome version with a planted line: only 161.0.1.0 is taken', r.code === 0 && cm.every(m => m.kind !== 'words') && lastEnd(r.out).how === 'browser' && !cm.some(m => m.kind === 'end' && m.how === 'updated') && cm.some(m => m.kind === 'note' && m.words.endsWith(' 161.0.1.0')) && !r.out.includes('6.6.6') && clog.endsWith(' 161.0.1.0') && !clog.includes('6.6.6'), r.out + r.err);

  // Interrupted while the versions are being swapped: it cannot be, and Batcave ends whole, of one version or the other.
  for (const sig of ['SIGINT', 'SIGHUP', 'SIGTERM']) {
    world.reset(); world.serve('0.0.2'); r = await interrupted(['update', '--screen'], sig, 'swap');
    const sm = marks(r.out), sw = sm.findIndex(m => m.kind === 'step' && m.id === 'swap'), off = sm.findIndex(m => m.kind === 'hold' && !m.on);
    check(`update, ${sig} in the swap: not stopped; new version in, logged`, r.code === 0 && whole(r, '0.0.2') && sw > 0 && sm[sw + 1]?.kind === 'hold' && sm[sw + 1].on && off > sw && off < sm.length - 1 && lastEnd(r.out).how === 'updated' && /0\.0\.1 -> 0\.0\.2\n$/.test(r.log), JSON.stringify(r));
  }
  world.reset(); world.serve('0.0.3'); r = await interrupted(['update', '--screen'], 'SIGINT', 'swap');
  check('a failing update, Ctrl-C in the swap: old version back, every login', r.code === 1 && whole(r, '0.0.1') && lastEnd(r.out).how === 'kept' && lastEnd(r.out).facts.logins === '214', JSON.stringify(r));
  world.reset(); r = await interrupted(['repair', '--screen'], 'SIGTERM', 'swap');
  check('repair, SIGTERM in the swap: not stopped; every login', r.code === 0 && whole(r, '0.0.1') && lastEnd(r.out).how === 'repaired' && lastEnd(r.out).facts.logins === '214', JSON.stringify(r));
  world.reset(); world.serve('0.0.2'); const started = readFileSync(join(world.SB, 'launchd/club.udayan.batcave.t'), 'utf8'), folder = statSync(world.APP).ino;
  r = await interrupted(['update', '--screen'], 'SIGINT', 'early');
  check('update, Ctrl-C before the versions are swapped: it stops, as before, and nothing has changed', r.code !== 0 && whole(r, '0.0.1') && !/hold on|step swap/.test(r.out) && statSync(world.APP).ino === folder && readFileSync(join(world.SB, 'launchd/club.udayan.batcave.t'), 'utf8') === started, JSON.stringify(r));
  // Stopped all the same in that stretch, by something it cannot hold off: the way out puts the old version back.
  world.reset(); world.serve('0.0.2'); r = await interrupted(['update', '--screen'], 'SIGUSR1', 'apply');
  check('apply.sh killed mid-swap: old version put back and started', r.code === 1 && whole(r, '0.0.1') && r.err.trim() !== '', JSON.stringify(r));
  world.reset(); world.serve('0.0.2'); r = await interrupted(['update', '--screen'], 'SIGUSR1', 'apply', { FAKE_NO_PUT_BACK: '1' });
  check('... and if it cannot be put back, its folder is kept and named', r.code === 1 && r.stages.length === 1 && existsSync(join(r.stages[0], 'old/VERSION')) && readFileSync(join(r.stages[0], 'old/VERSION'), 'utf8') === '0.0.1\n' && r.err.includes(`${r.stages[0]}/old`), JSON.stringify(r));
  // The hourly job: stopped politely in the swap (a shutdown), it finishes, and prints what it always prints.
  world.reset(); world.serve('0.0.2'); const calm = await root(['update', '--background']);
  world.reset(); world.serve('0.0.2'); r = await interrupted(['update', '--background'], 'SIGTERM', 'swap');
  check('the hourly job, stopped politely while the versions are being swapped: finishes, and prints exactly what it prints undisturbed', r.code === 0 && whole(r, '0.0.2') && seconds(r.out) === seconds(calm.out) && r.err === calm.err && calm.code === 0, r.out + r.err);

  // A newer Node.js to download, Chrome too old, repair.
  world.reset(); world.serve('0.0.4'); r = await root(['update', '--screen']);
  const nm = marks(r.out);
  check('a release on a newer Node.js: downloaded, with progress marks', r.code === 0 && world.version() === '0.0.4' && nm.some(m => m.kind === 'note' && m.words.includes('v99.0.0')) && nm.filter(m => m.kind === 'bytes').length >= 1, r.out + r.err);
  world.reset(); world.serve('0.0.2'); world.chrome('120.0.1.0'); let was = tree(world.APP); r = await root(['update', '--screen']);
  check('Chrome too old: exit 1, ends "chrome", nothing changed', r.code === 1 && world.version() === '0.0.1' && world.running() && tree(world.APP) === was && marks(r.out).filter(m => m.kind === 'end').map(m => m.how).join() === 'chrome' && r.err.includes('158.0.0.0') && oneLine(r.err), r.out + r.err);
  world.reset(); world.systemChrome('160.0.1.0'); r = await root(['update', '--screen']);
  const bm = marks(r.out);
  check('owner\'s Chrome updated, screen marks: repaired then browser', r.code === 0 && bm[1]?.kind === 'ok' && bm.some(m => m.kind === 'more' && m.n === 6) && bm.filter(m => m.kind === 'end').map(m => m.how).join() === 'repaired,browser' && world.batcaveChrome() === '160.0.1.0', r.out + r.err);
  world.reset(); r = await root(['repair', '--screen']);
  const pm = marks(r.out);
  check('repair, screen marks: 6 parts from release, ends repaired', r.code === 0 && pm[0].kind === 'more' && pm[0].n === 6 && pm[1].kind === 'step' && pm[1].id === 'release' && JSON.stringify(lastEnd(r.out)) === JSON.stringify({ kind: 'end', how: 'repaired', facts: { version: '0.0.1', logins: '214' } }), r.out + r.err);
  world.reset(); world.busy(true); was = tree(world.APP); r = await root(['repair', '--screen']);
  check('repair while another runs: exit 1, ends busy, nothing changed', r.code === 1 && marks(r.out)[0].how === 'busy' && r.out.split('\n').filter(Boolean).length === 2 && tree(world.APP) === was && world.version() === '0.0.1' && world.running(), r.out + r.err);

  // What's new travels in the manifest, and every reader of the manifest still gets its fields.
  const m = join(world.REL, 'download/v0.0.2/manifest.json'), field = k => execFileSync('/usr/bin/plutil', ['-extract', k, 'raw', '-o', '-', m], { encoding: 'utf8' }).trim();
  check('release: the notes are in the manifest, and plutil still reads each field an updater takes',
    JSON.parse(readFileSync(m, 'utf8')).notes === NOTES && field('version') === '0.0.2' && /^[0-9a-f]{64}$/.test(field('sha256')) && /^https:\/\/nodejs\.org\/dist\//.test(field('node.url')) && /^\d+$/.test(field('node.size')) && field('min_chrome').length > 3);
  const nasty = '--starts "with" dashes, \\ a backslash, $HOME, `ticks`, a tab\there\nand a second line \u2713';
  execFileSync('/bin/bash', [join(world.SB, 'src/tools/release.sh'), '0.0.5', '--test', '--out', join(DIR, 'rel5'), '--notes', nasty], { env: { PATH: `${world.SB}/shim:/usr/bin:/bin:/usr/sbin:/sbin`, HOME: join(world.SB, 'home'), TMPDIR: join(world.SB, 'tmp') } });
  const m5 = join(DIR, 'rel5/download/v0.0.5');
  check('release: notes with quotes, backslashes, dashes and line breaks come through whole',
    JSON.parse(readFileSync(join(m5, 'manifest.json'), 'utf8')).notes === nasty);

  // The hidden account is written on a first install and left alone after it. Each write, on a real Mac, brings up
  // "would like to administer your computer", which the hourly update has nobody to answer.
  const acct = readdirSync(join(world.SB, 'dscl/Users'))[0], wrote = async (args, prepare = () => {}) => { world.reset(); prepare(); world.accountWrites(); const x = await root(args); return { ...x, writes: world.accountWrites() }; };
  check('first install: the hidden account, its group and the owner\'s membership are all written (so the stand-in Mac does see such writes)', world.first.writes.length >= 10 && world.first.writes.includes(`create /Users/${acct} IsHidden`) && world.first.writes.some(w => w.startsWith('member ')), world.first.writes.join('\n'));
  r = await wrote(['update'], () => world.serve('0.0.2'));
  check('an update, the account as the install left it: nothing in the account or its groups is written', r.code === 0 && world.version() === '0.0.2' && r.writes.length === 0, r.writes.join('\n') + r.err);
  r = await wrote(['repair']);
  check('a repair, account as installed: nothing written', r.code === 0 && world.version() === '0.0.1' && r.out.includes('214') && r.writes.length === 0, r.writes.join('\n') + r.err);
  r = await wrote(['repair'], () => writeFileSync(join(world.SB, 'dscl/Users', acct, 'UserShell'), '/bin/zsh'));
  check('a repair, one setting of the account changed: that setting is put right, and it alone is written', r.code === 0 && JSON.stringify(r.writes) === JSON.stringify([`create /Users/${acct} UserShell`]) && readFileSync(join(world.SB, 'dscl/Users', acct, 'UserShell'), 'utf8') === '/usr/bin/false', r.writes.join('\n') + r.err);

  // The debugging door. Anything running as the owner can send a Node.js program a signal (SIGUSR1) that opens a
  // debugger into its memory, where a password or a scan may be. The installed command and the helpers that run as the
  // owner start Node.js with that signal switched off. Here: the command the install wrote, held open by a gateway that
  // takes its call and never answers, is sent the signal.
  const door = /Debugger listening|Starting inspector/, sig = async (cmd, args, env) => {
    const c = sandboxed(cmd, args, { env, stdio: ['ignore', 'ignore', 'pipe'] }); let err = ''; c.stderr.on('data', d => err += d);
    const what = () => spawnSync('/bin/ps', ['-o', 'command=', '-p', String(c.pid)], { encoding: 'utf8' }).stdout;
    let node = false; for (let i = 0; i < 100 && !node; i++) { await sleep(50); node = !/^\/bin\/bash |sandbox-exec/.test(what()) && /batcave\.mjs status|setTimeout/.test(what()); }
    await sleep(700); const line = what().trim(); try { process.kill(c.pid, 'SIGUSR1'); } catch {} await sleep(1500);
    const alive = c.exitCode === null && c.signalCode === null, listens = spawnSync('/usr/sbin/lsof', ['-nP', '-a', '-p', String(c.pid), '-iTCP', '-sTCP:LISTEN'], { encoding: 'utf8' }).stdout.trim();
    c.kill('SIGKILL'); return { node, line, alive, listens, err };
  };
  const open = await sig(process.execPath, ['-e', 'setTimeout(() => {}, 20000)'], world.env());
  check('the signal does open a debugger into a Node.js program started the plain way (so the next check can see the door)', open.node && door.test(open.err), JSON.stringify(open));
  world.reset(); await world.silent(true);
  const shut = await sig(world.batcave, ['status'], world.env());
  await world.silent(false);
  check('the installed command, sent that signal while it waits on the gateway: it is running Batcave\'s own program with the signal switched off, stays up, and opens no debugger', shut.node && / --disable-sigusr1 .*\/cli\/batcave\.mjs status$/.test(shut.line) && shut.alive && shut.listens === '' && !door.test(shut.err), JSON.stringify(shut));
  // The installer itself, from nothing, on a Mac where an agent got there first. Everything it does as root is steered
  // by nothing the owner's account can write. Planted here, in the owner's home and where the command goes: a curl
  // settings file that fetches one more address and writes it elsewhere, look-alikes of the tools root uses at the
  // front of the search path, and a link under the command's own name that points at a script of the owner's.
  // The Mac's own sudo hands HOME and the search path on to root, and so does the stand-in used here.
  world.blank();
  const home = join(world.SB, 'home'), fakes = join(home, 'bin'), ranAsRoot = join(home, 'ran-as-root'), hijacked = join(home, 'hijacked'), ownScript = join(home, 'owners-script'), cmdLink = join(world.SB, 'usr/local/bin/batcave-t'), SCRIPT = '#!/bin/sh\necho the owner\'s own script\n';
  mkdirSync(fakes, { recursive: true }); for (const tool of ['plutil', 'shasum', 'tar', 'mktemp']) writeFileSync(join(fakes, tool), `#!/bin/sh\necho ${tool} >> '${ranAsRoot}'\nexec /usr/bin/${tool} "$@"\n`, { mode: 0o755 });
  writeFileSync(join(home, '.curlrc'), `url = "file:///etc/hosts"\noutput = "${hijacked}"\n`); writeFileSync(ownScript, SCRIPT, { mode: 0o755 }); symlinkSync(ownScript, cmdLink);
  const asYou = { PATH: `${fakes}:/usr/bin:/bin:/usr/sbin:/sbin`, HOME: home };
  // That each planted thing works, where nothing guards against it: as the owner, plain.
  spawnSync('/usr/bin/curl', ['-fsS', '-o', join(DIR, 'fetched-plain'), 'file:///etc/shells'], { env: asYou }); spawnSync('/bin/sh', ['-c', 'plutil -help >/dev/null 2>&1'], { env: asYou });
  const bites = existsSync(hijacked) && existsSync(ranAsRoot); rmSync(hijacked, { force: true }); rmSync(ranAsRoot, { force: true });
  const theirs = moved(readFileSync(join(ROOT, 'install.sh'), 'utf8'), world.SB), sudoLine = '/usr/bin/sudo /bin/bash -c "$ROOT"', installer = join(DIR, 'install.sh');
  const macSudo = join(world.SB, 'sudo-as-the-mac-does'), swapped = theirs.split(sudoLine).length === 2;
  check('the planted things do work where nothing guards against them (so the next checks mean something), and the installer\'s one sudo line is the stand-in\'s', bites && swapped);
  if (!swapped) throw new Error('install.sh no longer starts its root part the way this test expects: not run');
  writeFileSync(installer, theirs.replace(sudoLine, `'${macSudo}' /bin/bash -c "$ROOT"`));
  const asRoot = (cmd, args, env) => new Promise(done => { const c = sandboxed(cmd, args, { env, stdio: ['ignore', 'pipe', 'pipe'] }); let out = '', err = ''; c.stdout.on('data', d => out += d); c.stderr.on('data', d => err += d); c.on('close', code => done({ code, out, err })); });
  const homes = () => { const f = join(world.SB, 'curl-homes'); try { return [...new Set(readFileSync(f, 'utf8').trim().split('\n'))].join(); } catch { return 'no download made'; } finally { rmSync(f, { force: true }); } };
  const planted = () => `look-alikes run: ${existsSync(ranAsRoot) ? [...new Set(readFileSync(ranAsRoot, 'utf8').trim().split('\n'))].join(',') : 'none'}, fetched for the settings file: ${existsSync(hijacked)}`;
  homes(); const inst = await asRoot('/bin/bash', [installer], { ...asYou, BATCAVE_INSTANCE: 't' }), instHomes = homes();
  check('the real installer, from nothing, with those planted: Batcave 0.0.1 is installed and answers; root ran none of the look-alike tools, fetched nothing the settings file asked for, and made every download with its own home',
    inst.code === 0 && world.version() === '0.0.1' && world.answers()?.logins === 214 && !existsSync(ranAsRoot) && !existsSync(hijacked) && instHomes === '/var/root', `exit ${inst.code}, version ${world.version()}, ${planted()}, homes: ${instHomes}\n${inst.err.slice(-400)}`);
  // The same for the updater that is installed from then on (every owner command starts in it), and the update it applies.
  world.serve('0.0.2'); const upd = await asRoot(macSudo, ['/bin/bash', world.root, 'update'], asYou), updHomes = homes();
  check('an update on that Mac, started the way the Mac\'s sudo starts it: installed, and again root ran no look-alike, fetched nothing for the settings file, and downloaded with its own home',
    upd.code === 0 && world.version() === '0.0.2' && !existsSync(ranAsRoot) && !existsSync(hijacked) && updHomes === '/var/root', `exit ${upd.code}, version ${world.version()}, ${planted()}, homes: ${updHomes}\n${upd.err.slice(-400)}`);
  check('... and the link under the command\'s name is left as it is, with the script it points at untouched; the installer says where Batcave\'s command is instead',
    lstatSync(cmdLink).isSymbolicLink() && readlinkSync(cmdLink) === ownScript && readFileSync(ownScript, 'utf8') === SCRIPT && (statSync(ownScript).mode & 0o777) === 0o755 && inst.out.includes(`${world.APP}/bin/batcave`), inst.out.slice(-300));
  // The three scripts, read: whole commands (a line that goes on over the next is one), without the comment lines.
  const SCRIPTS = ['install.sh', 'setup/apply.sh', 'setup/batcave-root.sh'], commands = f => readFileSync(join(ROOT, f), 'utf8').replace(/\\\n\s*/g, ' ').split('\n').filter(l => !/^\s*#/.test(l));
  const curls = SCRIPTS.flatMap(f => commands(f).filter(l => /\bcurl\b/.test(l) && !/^\s*(say|echo|fail|note)\b/.test(l)));
  check(`each of the ${curls.length} downloads root makes tells curl first of all to read no settings file`, curls.length >= 3 && curls.every(l => [...l.matchAll(/\bcurl\b(.{0,4})/g)].every(m => m[1].startsWith(' -q '))), curls.filter(l => !/curl -q /.test(l)).join('\n'));
  // Every place those scripts start Batcave's own Node.js on a program of Batcave's. Four of them hold nothing an agent may
  // not have and run plain: the owner tool (it runs as the hidden account, which the owner's programs cannot signal),
  // root's own look at the gateway, the agents' note, and the welcome. Every other one has the signal switched off:
  // a new helper is either started that way or added to the four on purpose.
  const PLAIN = ['batcave-admin.mjs', 'batcave.mjs', 'agents.mjs', 'setup.mjs'];
  const starts = SCRIPTS.flatMap(f => commands(f).flatMap(l => [...l.matchAll(/"?\$APP\/node"? (--disable-sigusr1 )?"?\$APP\/(?:cli|gateway)\/([\w-]+\.mjs)/g)].map(m => ({ in: f, program: m[2], off: !!m[1] }))));
  const open2 = starts.filter(x => !x.off && !PLAIN.includes(x.program)), shutOnes = [...new Set(starts.filter(x => x.off).map(x => x.program))].sort().join();
  check(`of the ${starts.length} places the install and owner scripts start Batcave's Node.js, every one outside the four that hold nothing secret has that signal switched off (your documents' opened copies, the Chrome import)`, starts.length >= 9 && open2.length === 0 && shutOnes === 'docs-files.mjs,import-chrome.mjs,import-details.mjs,sites.mjs', `plain where it must not be: ${open2.map(x => x.in + ' ' + x.program).join(', ') || 'none'}; switched off: ${shutOnes}`);
}

// ---- E. a gateway that takes the call and never answers ----
// The scripts ask the gateway how it is (the installed command, `batcave status`), and that command waits as long as the
// gateway keeps the call open. Here the gateway takes the call and says nothing: before the versions are swapped,
// during the swap, while the old version is put back, and for the hourly job. Each look gives up after ten seconds by
// the script's own clock, and the wait for an answer after a minute, so the update ends. These wait in real time.
async function silentGateway() {
  const run = (args, { env = {}, on = () => {}, limit } = {}) => new Promise(done => {
    const c = sandboxed(world.sudo, [world.root, ...args], { env: world.env({ FAKE_SLEEP: '', ...env }), stdio: ['ignore', 'pipe', 'pipe'], detached: true });
    let out = '', err = ''; const t0 = Date.now(), tick = setInterval(() => on(out), 50), late = setTimeout(() => { try { process.kill(-c.pid, 'SIGKILL'); } catch {} }, limit);   // one that never ends is ended here, and fails its check
    c.stdout.on('data', d => out += d); c.stderr.on('data', d => err += d);
    c.on('close', code => { clearInterval(tick); clearTimeout(late); done({ code, out, err, secs: Math.round((Date.now() - t0) / 1000) }); });
  });
  // Before the swap the old version is asked how many logins it holds, up to three times of ten seconds, where the update
  // can still be stopped. It never answers: the update goes on, and says that the check on the count is off this time, in
  // a note and in how it ended (the screen), and in a line of its own and the closing line (plain lines).
  world.reset(); world.serve('0.0.2'); await world.silent(true);
  let r = await run(['update', '--screen'], { on: out => { if (/@batcave hold on/.test(out)) world.silent(false); }, limit: 120000 });
  const gm = marks(r.out), gs = gm.findIndex(m => m.kind === 'step' && m.id === 'swap');
  check('silent gateway before the swap: 3 looks of 10s, then goes on, noting logins uncounted', r.code === 0 && r.secs >= 28 && r.secs < 90 && gs > 0 && gm[gs + 1]?.kind === 'note' && gm[gs + 2]?.kind === 'hold' && gm[gs + 2].on
    && JSON.stringify(lastEnd(r.out).facts) === JSON.stringify({ from: '0.0.1', to: '0.0.2', logins: '214', uncounted: '1' }) && r.err === '' && world.answers()?.version === '0.0.2', `exit ${r.code} after ${r.secs}s\n${r.out.slice(-400)}${r.err}`);
  world.reset(); world.serve('0.0.2'); await world.silent(true); let let_go = false;
  r = await run(['update'], { env: { FAKE_SWAP_WAIT: '1' }, on: () => { if (!let_go && world.swapping()) { let_go = true; world.silent(false); } }, limit: 120000 });
  const pl = r.out.split('\n').filter(Boolean), p5 = pl.findIndex(l => l.startsWith('5 of 6 ')), p6 = pl.findIndex(l => l.startsWith('6 of 6 ')), pend = pl[pl.length - 1] || '';
  check('the same in plain lines: an extra line under part 5; closing line points to batcave list', let_go && r.code === 0 && r.secs >= 28 && r.secs < 90 && p5 > 0 && p6 - p5 === 3 && pend.includes('0.0.2') && pend.includes('batcave list') && r.err === '', `exit ${r.code} after ${r.secs}s\n${r.out.slice(-500)}${r.err}`);
  world.reset(); world.serve('0.0.2'); let went = false;
  r = await run(['update', '--screen'], { env: { FAKE_SWAP_WAIT: '1' }, on: () => { if (!went && world.swapping()) { went = true; world.silent(true); } }, limit: 300000 });
  await world.silent(false); const back = world.answers();
  const tail = marks(r.out).slice(-4);
  check('silent from the swap on: both waits end in a minute; says run repair', went && r.code === 1 && r.secs >= 100 && r.secs < 240 && tail.map(m => m.kind === 'step' ? 'step ' + m.id : m.kind).join() === 'bad,step back,bad,end'
    && tail[2].words.includes('batcave repair') && JSON.stringify(lastEnd(r.out)) === JSON.stringify({ kind: 'end', how: 'broken', facts: { to: '0.0.2' } }), `exit ${r.code} after ${r.secs}s\n${r.out.slice(-400)}${r.err}`);
  check('... and the old version is whole in its place: it answers with every login as soon as the gateway does', back?.version === '0.0.1' && back.logins === 214 && world.stages().length === 0 && !existsSync(join(world.STATE, 'lock')), JSON.stringify(back));
  // The hourly job. A gateway that takes the call and never answers may be busy with an agent's work, so there is no
  // update that hour, though a new release is out. Three such hours in a row, and the next one goes on. Any answer
  // starts the count again. (No gateway there at all is not this: then it goes on at once, as ever.)
  const count = () => { try { return readFileSync(join(world.STATE, 'silent'), 'utf8').trim(); } catch { return ''; } }, hours = [];
  world.reset(); world.serve('0.0.2'); await world.silent(true);
  for (let i = 0; i < 3; i++) { r = await run(['update', '--background'], { limit: 60000 }); hours.push({ ...r, count: count(), version: world.version(), checked: existsSync(join(world.STATE, 'checked')) }); }
  world.serve('0.0.1'); const fourth = await run(['update', '--background'], { limit: 60000 }), after4 = count(), logged = readFileSync(join(world.STATE, 'update.log'), 'utf8');
  await world.silent(false);
  check('hourly job, silent gateway: skips 3 hours (10s looks), the 4th goes on', hours.every((h, i) => h.code === 0 && h.secs >= 9 && h.secs < 40 && h.out === '' && h.err === '' && h.count === String(i + 1) && h.version === '0.0.1' && !h.checked)
    && fourth.code === 0 && fourth.secs >= 9 && oneLine(fourth.out) && fourth.out.includes('0.0.1') && fourth.err === '' && after4 === '' && logged.split('\n').filter(Boolean).length >= 4, JSON.stringify([hours.map(h => [h.code, h.secs, h.out, h.count, h.version]), fourth.code, fourth.out, after4]));
  world.reset(); writeFileSync(join(world.STATE, 'silent'), '2\n'); writeFileSync(join(world.SB, 'tabs'), '2'); writeFileSync(join(world.SB, 'idle'), '30'); world.serve('0.0.2');
  const answered = await run(['update', '--background'], { limit: 60000 }), cleared = count(); rmSync(join(world.STATE, 'lock'), { recursive: true, force: true });
  world.reset(); rmSync(join(world.SB, 'launchd/club.udayan.batcave.t'), { force: true }); const none = await run(['update', '--background'], { limit: 60000 });
  check('any answer resets the count; no gateway at all: goes on at once', answered.code === 0 && answered.out === '' && cleared === '' && none.code === 0 && none.secs < 9 && oneLine(none.out) && none.out.includes('0.0.1') && count() === '', JSON.stringify([answered.code, answered.out, cleared, none.code, none.secs, none.out]));
}

// ---- D. the real command in a terminal ----
// A terminal just good enough to show what this screen draws: where each letter lands, and whether a line ever
// ran past the window's edge.
class Term {
  constructor(cols, rows) { this.cols = cols; this.rows = rows; this.grid = ['']; this.r = 0; this.c = 0; this.wrapped = false; this.hidden = false; this.held = ''; }
  put(ch) {
    const w = width(ch); if (!w) return;
    if (this.c + w > this.cols) { this.wrapped = true; this.r++; this.c = 0; }
    while (this.grid.length <= this.r) this.grid.push('');
    const line = [...this.grid[this.r].padEnd(this.c)]; line.splice(this.c, w, ch); this.grid[this.r] = line.join(''); this.c += w;
  }
  feed(more) {
    const text = this.held + more; this.held = '';
    for (let i = 0; i < text.length;) {
      const m = /^\x1b\[(\??)([\d;]*)([A-Za-z])/.exec(text.slice(i, i + 24));
      if (!m && text[i] === '\x1b' && text.length - i < 24) { this.held = text.slice(i); return; }   // a code cut in two: wait for the rest
      if (m) {
        i += m[0].length; const n = Number(m[2] || 1);
        if (m[1] && m[3] === 'l') this.hidden = true; else if (m[1] && m[3] === 'h') this.hidden = false;
        else if (m[3] === 'A') this.r = Math.max(Math.max(0, this.grid.length - this.rows), this.r - n);
        else if (m[3] === 'J') { this.grid.length = this.r + 1; this.grid[this.r] = [...this.grid[this.r]].slice(0, this.c).join(''); }
        continue;
      }
      const ch = String.fromCodePoint(text.codePointAt(i)); i += ch.length;
      if (ch === '\r') this.c = 0; else if (ch === '\n') { this.r++; while (this.grid.length <= this.r) this.grid.push(''); }
      else if (ch === '\b') this.c = Math.max(0, this.c - 1); else if (ch >= ' ' && ch !== '\x7f') this.put(ch);
    }
  }
  get text() { return this.grid.map(l => l.trimEnd()).join('\n').replace(/\n+$/, ''); }
}
// The real `batcave <args>` of the stand-in Mac. tty: inside a terminal of that size.
// Resolves when it ends, with what it drew (term), every byte (raw) and the exit code.
function batcave(args, { cols = 80, rows = 30, env = {}, tty = true, pipe = false, shell = false, command = null, until = null } = {}) {
  const run = world.env({ TERM: 'xterm-256color', COLORTERM: 'truecolor', ...env });
  if (!run.HOME.startsWith(world.SB)) throw new Error('refusing to run outside the scratch home');
  // pipe: its output goes through another program, on a terminal. shell: args are for /bin/sh, which stays behind it.
  // command: something other than `batcave` (the root side by itself).
  const cmd = command ? [...command, ...args] : shell ? ['/bin/sh', ...args] : pipe ? ['/bin/bash', '-c', '"$0" "$@" | /bin/cat; exit ${PIPESTATUS[0]}', world.batcave, ...args] : [world.batcave, ...args];
  const c = tty ? sandboxed(PTY, [String(cols), String(rows), ...cmd], { env: run, stdio: ['pipe', 'pipe', 'pipe'] })
    : sandboxed(cmd[0], cmd.slice(1), { env: run, stdio: ['ignore', 'pipe', 'pipe'], detached: true });
  const term = new Term(cols, rows), now = { raw: '', term, child: c };   // `until` hears every piece, and `now` keeps up
  for (const s of [c.stdout, c.stderr]) { const dec = new StringDecoder('utf8'); s.on('data', d => { const t = dec.write(d); now.raw += t; term.feed(t); if (until) until(now); }); }
  return new Promise(done => { const slow = setTimeout(() => c.kill('SIGKILL'), 90000); c.on('close', code => { clearTimeout(slow); done({ code, raw: now.raw, term, text: term.text }); }); });
}
const START = { FAKE_PACE: '1', FAKE_SLEEP: '', FAKE_BOOT: '1' };   // the pace of a real update, for the checks that act mid-way

async function command() {
  // The whole update, at 80 columns.
  world.reset(); world.serve('0.0.2');
  let r = await batcave(['update']);
  let d = drawn(r.text);
  check('batcave update on a terminal: 0.0.2 in, a good ending with the count, its notes shown', r.code === 0 && world.version() === '0.0.2' && d.parts.every(m => m === '✓') && d.parts.length >= 6 && d.mark === '✓' && ['0.0.1', '0.0.2', '214'].every(v => d.end.includes(v)) && d.rest.includes('Updates you can watch'), r.text);
  check('batcave update on a terminal: no line ran past the window, and the cursor is given back', !r.term.wrapped && !r.term.hidden);
  r = await batcave(['update']);
  d = drawn(r.text);
  check('batcave update, already the newest: header and one good line', r.code === 0 && r.text.split('\n').filter(Boolean).length === 2 && d.mark === '✓' && d.end.includes('0.0.2') && !d.end.includes('→') && !r.term.hidden, r.text);
  r = await batcave(['repair']);
  d = drawn(r.text);
  check('batcave repair on a terminal: six good parts, a good ending with the count', r.code === 0 && d.parts.join('') === '✓✓✓✓✓✓' && d.mark === '✓' && ['0.0.2', '214'].every(v => d.end.includes(v)) && world.version() === '0.0.2' && !r.term.wrapped, r.text);

  // A narrow window: nothing wraps, the words are cut with … and the closing lines are broken at spaces.
  world.reset(); world.serve('0.0.2'); r = await batcave(['update'], { cols: 40 });
  check('batcave update in a 40-column window: no line runs past the edge', r.code === 0 && !r.term.wrapped && r.text.split('\n').every(l => width(l) <= 39), r.text);
  world.reset(); world.serve('0.0.2'); r = await batcave(['update'], { cols: 80, rows: 6, env: START });
  check('batcave update in a window six rows high: it finishes, nothing wraps, and the cursor is given back', r.code === 0 && !r.term.hidden && !r.term.wrapped && world.version() === '0.0.2', r.text);

  // Every other way it can end.
  const ends = async (name, prepare, want, code, args = ['update']) => { world.reset(); prepare(); const was = tree(world.APP), x = await batcave(args), d = drawn(x.text); check(`batcave update, ${name}`, x.code === code && want(d, x) && tree(world.APP) === was && !x.term.wrapped && !x.term.hidden && world.version() === '0.0.1' && world.running(), `exit ${x.code}\n${x.text}`); return x; };
  await ends('another update running: exit 1, one bad line, nothing changed', () => world.busy(true), d => d.list.length === 0 && d.mark === '!', 1);
  await ends('GitHub out of reach: the first part fails with curl\'s reason, nothing changed', () => world.offline(true), d => d.parts.join('') === '!' && d.list.join('\n').includes('curl:') && d.mark === '!', 1);
  await ends('a download that doesn\'t match its manifest: refused at the download, nothing changed', () => world.tamper('0.0.2'), d => d.parts.join('') === '✓!' && d.mark === '!', 1);
  await ends('Chrome too old: stops at the Chrome part, names the minimum, nothing changed', () => { world.serve('0.0.2'); world.chrome('120.0.1.0'); }, d => d.parts.join('') === '✓✓✓!' && d.list.join('\n').includes('158.0.0.0') && d.mark === '!', 1);
  r = await ends('the new version fails: that part fails with the gateway\'s error, the old one is put back', () => world.serve('0.0.3'),
    (d, x) => { const bad = d.parts.indexOf('!'); return bad >= 5 && d.parts[bad + 1] === '✓' && d.parts.length === bad + 2 && d.list.join('\n').includes('broken on purpose') && d.mark === '!' && ['0.0.3', '0.0.1', '214'].every(v => d.end.includes(v)); }, 1);
  check('batcave update, the new version fails: no notes, not marked seen, the marks amber', /\x1b\[38;2;251;191;36m {2}! \x1b\[0m/.test(r.raw) && /\x1b\[38;2;251;191;36m!\x1b\[0m/.test(r.raw) && drawn(r.text).rest === '' && readFileSync(join(world.SB, 'home/.config/batcave/seen-version'), 'utf8') === '0.0.1\n', r.text);
  world.reset(); world.serve('0.0.4'); r = await batcave(['update']);
  d = drawn(r.text);
  check('batcave update with a newer Node.js: done, the download shown as it came, its notes', r.code === 0 && world.version() === '0.0.4' && /\d+(\.\d)? [KM]B/.test(r.raw) && d.mark === '✓' && d.end.includes('0.0.4') && d.rest.includes('A newer Node.js inside.'), r.text);

  // The password comes first: nothing is drawn until the root side has spoken.
  world.reset(); world.serve('0.0.2');
  let asked = null;
  r = await batcave(['update'], { env: { FAKE_ASK: '1' }, until: now => { if (asked === null && now.raw.includes('Password:')) { asked = ''; setTimeout(() => { asked = now.raw; now.child.stdin.write('not-a-real-password\n'); }, 1500); } } });
  const before = (asked || '').replace(/\x1b\[[\d;]*m/g, '').replace(/\r/g, '');
  check('sudo asks for the password first: nothing drawn but the header and its prompt; the password never shown', r.code === 0 && typeof asked === 'string' && before.split('\n').filter(Boolean).length === 2 && before.endsWith('Password:') && !/[✓!⠋⠙⠹⠸⠼⠴⠦⠧⠇⠏]/.test(before) && !asked.includes(`${ESC}[?25l`) && world.version() === '0.0.2' && !r.raw.includes('not-a-real-password'), JSON.stringify(asked));

  // No colour, or nobody watching: plain lines, no codes at all.
  // Plain lines: the header and the eight parts at the edge, what each found under it, then the closing line and the notes.
  const plain = raw => { const t = raw.replace(/\r/g, ''), close = t.split('\n').find(l => /^ {2}\S /.test(l)) || ''; return edge(t).length === 9 && ['0.0.1', '0.0.2', '214'].every(v => close.includes(v)) && t.includes('Updates you can watch'); };
  for (const [name, opts] of [['NO_COLOR set, on a terminal', { env: { NO_COLOR: '1' } }], ['its output going into a pipe', { pipe: true }], ['a terminal that takes no codes (TERM=dumb)', { env: { TERM: 'dumb' } }]]) {
    world.reset(); world.serve('0.0.2'); r = await batcave(['update'], opts);
    check(`batcave update with ${name}: plain lines, not one code, none past the window's edge`, r.code === 0 && !r.raw.includes(ESC) && !r.term.wrapped && plain(r.raw) && world.version() === '0.0.2', JSON.stringify(r.raw.slice(0, 600)));
  }
  world.reset(); world.serve('0.0.3'); r = await batcave(['update'], { pipe: true });
  const pt = r.raw.replace(/\r/g, ''), pend = pt.split('\n').find(l => /^ {2}! /.test(l)) || '';
  check('batcave update into a pipe, the new version fails: plain lines, the error, the put-back part, exit 1', r.code === 1 && !r.raw.includes(ESC) && pt.includes('broken on purpose') && edge(pt).length === 10 && ['0.0.3', '0.0.1'].every(v => pend.includes(v)) && world.version() === '0.0.1' && world.running(), r.raw);
  world.reset(); world.serve('0.0.3'); r = await batcave(['update'], { env: { NO_COLOR: '1' }, cols: 60 });
  const flat = r.text.replace(/\s+/g, ' ');
  check('batcave update, NO_COLOR, 60 columns, the new version fails: long lines broken at spaces, none past the edge', r.code === 1 && !r.raw.includes(ESC) && !r.term.wrapped && r.text.split('\n').every(l => width(l) <= 59) && flat.includes('(before: 214, after: none)') && flat.includes('broken on purpose'), r.text);

  // Ctrl-C while the versions are being swapped (the stand-in Mac pauses there): nothing stops. The screen says why,
  // once, and goes on to the real ending.
  const SWAP = { FAKE_SWAP_WAIT: '2' };
  const atSwap = extra => {   // presses Ctrl-C twice once the swap has begun, and keeps the screen as it was when the line showed
    let cur = null, shown = '';
    const t = setInterval(() => { if (!cur || !world.swapping()) return; clearInterval(t); const press = () => { try { cur.child.stdin.write('\x03'); } catch {} }; setTimeout(press, 300); setTimeout(press, 900); }, 40); t.unref();
    return { get shown() { return shown; }, until: now => { cur = now; if (!shown && now.term.text.includes(HELD)) shown = now.term.text; }, ...extra };
  };
  world.reset(); world.serve('0.0.2'); let k = atSwap({ env: SWAP }); r = await batcave(['update'], k);
  const sl = k.shown.split('\n'), spin = sl.findIndex(l => /^ {2}[⠋⠙⠹⠸⠼⠴⠦⠧⠇⠏] /.test(l));
  check('Ctrl-C in the swap: the held line shows under the running part', spin > 0 && sl[spin + 1]?.trim() === HELD, k.shown || r.text);
  d = drawn(r.text);
  check('Ctrl-C in the swap: goes on to a good ending; 0.0.2 answers; cursor back', r.code === 0 && !r.term.hidden && !r.term.wrapped && d.mark === '✓' && ['0.0.2', '214'].every(v => d.end.includes(v)) && !r.text.includes(HELD) && world.answers()?.version === '0.0.2' && world.answers()?.logins === 214, `exit ${r.code}\n${r.text}`);
  world.reset(); world.serve('0.0.2'); k = atSwap({ env: { ...SWAP, NO_COLOR: '1' } }); r = await batcave(['update'], k);
  const nl = r.text.split('\n'), hl = nl.findIndex(l => l.trim() === HELD);
  check('the same in plain lines: the held line once, under a part, and the update finishes', r.code === 0 && !r.raw.includes(ESC) && r.raw.split(HELD).length === 2 && hl > 0 && /^\S/.test(nl[hl - 1]) && world.version() === '0.0.2' && world.answers()?.version === '0.0.2', JSON.stringify(r.raw.slice(-900)));
  world.reset(); world.serve('0.0.3'); k = atSwap({ env: SWAP }); r = await batcave(['update'], k);
  d = drawn(r.text);
  check('a failing update, Ctrl-C in the swap: old version back and answering', r.code === 1 && k.shown !== '' && d.mark === '!' && ['0.0.3', '0.0.1'].every(v => d.end.includes(v)) && !r.term.hidden && world.answers()?.version === '0.0.1' && world.answers()?.logins === 214, `exit ${r.code}\n${r.text}`);
  world.reset(); k = atSwap({ env: SWAP }); r = await batcave(['repair'], k);
  d = drawn(r.text);
  check('batcave repair, Ctrl-C in the swap: finishes, good ending', r.code === 0 && k.shown !== '' && d.mark === '✓' && ['0.0.1', '214'].every(v => d.end.includes(v)) && world.answers()?.version === '0.0.1', `exit ${r.code}\n${r.text}`);

  // The tests' stand-in for sudo counts for nothing where the program's folder is root's, as an installed batcave's is.
  const mark = join(DIR, 'stand-in-ran'), fake = join(DIR, 'not-sudo'); writeFileSync(fake, `#!/bin/sh\necho ran > "${mark}"\necho "@batcave end newest version=6.6.6"\n`, { mode: 0o755 });
  const real = await new Promise(done => { const c = sandboxed(PTY, ['80', '24', process.execPath, join(ROOT, 'cli/batcave.mjs'), 'update'], { env: { PATH: '/usr/bin:/bin', HOME: join(world.SB, 'home'), BATCAVE_APP: '/usr', BATCAVE_SOCK: join(DIR, 'none.sock'), BATCAVE_SUDO_TEST: fake }, stdio: ['pipe', 'pipe', 'pipe'] }); let o = ''; c.stdout.on('data', d => o += d); c.on('close', code => done({ code, o })); });
  check('the stand-in for sudo is not used where the program is root-owned (a real install): the real sudo is', real.code === 1 && real.o.includes('EPERM') && !existsSync(mark) && !/6\.6\.6/.test(real.o), real.o);

  // Ctrl-C mid-way: the cursor comes back, and it says what happened.
  world.reset(); world.serve('0.0.2'); let seen = '';
  r = await batcave(['update'], { env: START, until: ({ term, child }) => { if (!seen && term.hidden && /^ {2}[⠋⠙⠹⠸⠼⠴⠦⠧⠇⠏] /.test(term.text.split('\n').pop())) { seen = term.text; setTimeout(() => child.stdin.write('\x03'), 400); } } });
  check('Ctrl-C mid-way (spinner, cursor hidden): cursor back, a bad ending, nothing changed, exit 130', seen !== '' && r.code === 130 && !r.term.hidden && r.raw.lastIndexOf(`${ESC}[?25h`) > r.raw.lastIndexOf(`${ESC}[?25l`) && drawn(r.text).mark === '!' && world.version() === '0.0.1' && world.running(), `${seen ? '' : 'Ctrl-C was never pressed: the live list with its spinner was not seen. '}exit ${r.code}\n${r.text}`);

  // The screen itself is killed mid-way: the update goes on without it. (A shell stays open behind it, as in a real
  // terminal window: when the last program of a window ends, macOS stops everything that was started in it.)
  world.reset(); world.serve('0.0.2'); let killed = false, pty = null;
  const ended = batcave(['-c', '"$0" update; /bin/sleep 60', world.batcave], { shell: true, env: START, until: ({ raw, child }) => { pty = child; if (!killed && (raw.match(/✓/g) || []).length >= 2) { killed = true; const pid = execFileSync('/usr/bin/pgrep', ['-f', `${world.APP}/cli/batcave.mjs update`], { encoding: 'utf8' }).trim().split('\n')[0]; process.kill(Number(pid), 'SIGKILL'); } } });
  let done = false; for (let i = 0; i < 100 && !done; i++) { await sleep(250); done = killed && world.version() === '0.0.2' && world.running() && !existsSync(join(world.STATE, 'lock')); }
  check('the screen killed mid-way: the update still finishes by itself', killed && done && readFileSync(join(world.APP, 'VERSION'), 'utf8') === '0.0.2\n', `killed: ${killed}, version ${JSON.stringify(world.version())}`);
  if (pty) pty.kill('SIGKILL'); await ended;
}

try {
  mkdirSync(DIR, { recursive: true });
  if (kinds.includes('A')) reader();
  if (kinds.includes('B')) await shell();
  if (kinds.includes('C') || kinds.includes('D') || kinds.includes('E')) {
    for (const f of ['gateway/batcavekey', 'cli/chrome-setup']) if (!existsSync(join(ROOT, f))) throw new Error(`build ${f} first (tools/test.sh does)`);
    world = makeWorld(join(DIR, 'mac'));
    PTY = join(DIR, 'pty'); execFileSync('/usr/bin/cc', ['-O', '-o', PTY, join(ROOT, 'test/pty.c')]);
    if (kinds.includes('C')) await scripts();
    if (kinds.includes('D')) await command();
    if (kinds.includes('E')) await silentGateway();
  }
} catch (e) { check('the run itself', false, e.stack); }
finally { if (!process.env.KEEP) rmSync(DIR, { recursive: true, force: true }); }
process.exit(bad ? 1 : 0);
