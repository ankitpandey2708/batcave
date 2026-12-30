// test/owner.mjs on Windows (it runs this file there). Owner commands never put Windows' administrator prompt on the
// owner's screen when no person is at a terminal. Every such run here is walled off from starting any program at all
// (Node's permission model, with no --allow-child-process), so even a broken version can't make this PC ask: getting as
// far as asking shows as "could not ask Windows for an administrator's approval (ERR_ACCESS_DENIED)". No run here ever
// shows Windows' administrator prompt, Windows Hello or a window.
// Also here: the stand-ins the tests use can't apply to an installed Batcave; the owner side refuses to run unless
// Windows started it as administrator, and takes a relay only of its own kind; what the administrator prompt starts
// empties Node's settings first and carries every argument whole; Windows Hello is asked through the right interfaces;
// the allow window's words; batcave uninstall leaves the owner's own notes.
import { spawn, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { testCopy, uacLine, uacScript, powershell, CLEARED } from '../cli/owner-win.mjs';
import { ASYNC_RESULT_IID, helloAvailable } from '../setup/hello-win.mjs';
import { allowText, ownerSays, ownerSaves, proposeText, showWindow, frameText, cannotPayText, noticeWindow } from '../setup/allow-win.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..'), CLI = join(ROOT, 'cli/batcave.mjs');
const T = mkdtempSync(join(tmpdir(), 'batcave-owner-')), HOME = join(T, 'home'), APP = join(T, 'app');
mkdirSync(HOME); mkdirSync(APP); writeFileSync(join(APP, 'VERSION'), '0.0.1\n'); writeFileSync(join(T, 'scan.pdf'), '%PDF-1.4\n');
const SANDBOX = { HOME, USERPROFILE: HOME, LOCALAPPDATA: join(HOME, 'AppData', 'Local'), APPDATA: join(HOME, 'AppData', 'Roaming'), TEMP: join(T, 'tmp'), TMP: join(T, 'tmp'), BATCAVEKEY_SOFTWARE: '1' };
mkdirSync(SANDBOX.TEMP);
let bad = 0;
// An administrator's process (GitHub's Windows runners): two checks below are about an account that is not one.
const ADMIN = spawnSync('net', ['session'], { stdio: 'ignore', windowsHide: true }).status === 0;
const check = (name, ok, more = '') => { console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${more ? '  [' + more + ']' : ''}`); if (!ok) bad++; };
const WALL = ['--permission', '--allow-fs-read=*', '--allow-fs-write=*', '--allow-net', '--no-warnings'];

// detached: no console, like an agent's shell. person: a console, stood in for (BATCAVE_TERMINAL_TEST, a test copy only).
// free: without the wall (for the stand-ins, which are programs of their own). input: typed once the command waits.
function run(args, person, { more = {}, free = false, input } = {}) {
  return new Promise(done => {
    const c = spawn(process.execPath, [...(free ? [] : WALL), CLI, ...args], { detached: true, windowsHide: true, stdio: [input === undefined ? 'ignore' : 'pipe', 'pipe', 'pipe'],
      env: { SystemRoot: process.env.SystemRoot, PATH: process.env.PATH, ...SANDBOX, BATCAVE_APP: APP, BATCAVE_SOCK: join(T, 'none.sock'), ...(person ? { BATCAVE_TERMINAL_TEST: '1' } : {}), ...more } });
    let out = '', sent = false; const hear = d => { out += d; if (input !== undefined && !sent && /Type yes to go on: $/.test(out)) { sent = true; c.stdin.end(input + '\n'); } };
    c.stdout.on('data', hear); c.stderr.on('data', hear);
    const slow = setTimeout(() => c.kill(), 40000);
    c.on('close', code => { clearTimeout(slow); done({ code, out: out.trim() }); });
  });
}
const SITE = 'https://site.example', ME = 'you@example.com', scan = join(T, 'scan.pdf');
const ways = join(T, 'ways.txt'), badWays = join(T, 'bad-ways.txt'), twice = join(T, 'twice.txt');
writeFileSync(ways, `# how I think you sign in\n${SITE} google ${ME}\nhttps://other.example owner\n`); writeFileSync(badWays, `${SITE} google ${ME}\nhttps://other.example by magic\n`);
writeFileSync(twice, `${SITE}/login google ${ME}\nhttps://other.example owner\n${SITE}/account off\n`);
const OWNERS = [['list'], ['add', SITE, ME], ['add', SITE], ['add', SITE, '--same-as', 'https://www.site.example'], ['how', '--from', ways], ['2fa', SITE, ME], ['codes'], ['codes', 'stop'], ['remove', SITE, ME], ['unlock'], ['update'], ['updates', 'off'], ['repair'], ['uninstall'],
  ['browser', '9222'], ['browser', 'chrome'], ['share', SITE, '9222'], ['docs', 'open', 'Passport'], ['docs', 'remove', 'Passport'], ['docs', 'allow', SITE, 'Passport'], ['docs', 'number', 'Passport'], ['docs', 'number'], ['docs', 'add', 'Passport', scan, '--replace'], ['docs', 'add', 'Passport', scan, '--number'], ['import', '--yes'], ['import', '--all', '--yes'],
  ['items', 'open', 'Main card'], ['items', 'remove', 'Main card'], ['items', 'allow', SITE, 'Main card'], ['items', 'set', 'Main card'], ['items', 'add', 'Main card', '--category', 'Card', '--replace'],
  ['categories', 'add', 'Loyalty card', 'tier', '--pays'], ['categories', 'add', 'Loyalty card', '--cannot-pay', 'tier'], ['categories', 'remove', 'Loyalty card'], ['frames', 'add', 'https://pay.example', '--on', SITE], ['frames', 'remove', 'https://pay.example']];
const ASKED = /could not ask Windows for an administrator's approval \(ERR_ACCESS_DENIED\)/;
const refusedChrome = r => r.code === 1 && /for the owner to ask for[^]*Nothing was asked/.test(r.out) && !/could not ask Windows/.test(r.out);
const refused = r => r.code === 1 && /only in their own terminal\. Nothing was asked/.test(r.out) && !/could not ask Windows/.test(r.out) || refusedChrome(r);
const csv = existsSync(join(ROOT, 'cli/import-csv.mjs'));
try {
  const alone = await Promise.all(OWNERS.map(a => run(a)));
  const through = OWNERS.filter((_, i) => !refused(alone[i])).map(a => a.join(' '));
  check(`no terminal: all ${OWNERS.length} owner commands refuse before Windows can ask`, through.length === 0, through.join(', '));
  check('no terminal: batcave list says what to run instead', /run batcave login/.test(alone[0].out));
  // Starting any program is walled off here, so getting as far as Windows' prompt shows as ERR_ACCESS_DENIED.
  // (batcave add --same-as asks the person to type yes first: its own check is below. batcave import reads the file
  // Chrome exports first, cli/import-csv.mjs: CHECKLIST.md, import.)
  const goes = OWNERS.filter(a => a[2] !== '--same-as' && a[0] !== 'import');
  const person = await Promise.all(goes.map(a => run(a, true))), stuck = goes.filter((a, i) => !ASKED.test(person[i].out)).map(a => a.join(' '));
  check(`a person at a terminal: all ${goes.length} others go on to Windows' administrator prompt`, stuck.length === 0, stuck.join(', '));
  const imports = await Promise.all([['import', '--yes'], ['import', '--all', '--yes']].map(a => run(a, true)));
  check(`a person at a terminal: batcave import goes on to the file Chrome exports${csv ? '' : ' (cli/import-csv.mjs, not in this build: it says so)'}, and never to the prompt before that`,
    imports.every(r => !ASKED.test(r.out) && (csv || (r.code === 1 && /not in this build yet\. Nothing changed/.test(r.out)))), imports[0].out.slice(0, 90));
  const sameAs = OWNERS.find(a => a[2] === '--same-as'), [yes, no, enter, none] = await Promise.all([run(sameAs, true, { input: 'yes' }), run(sameAs, true, { input: 'y' }), run(sameAs, true, { input: '' }), run(sameAs, true)]);
  check('batcave add --same-as shows both addresses and goes on to the prompt only after yes is typed', /saved for\s+https:\/\/www\.site\.example\s+on this address too:\s+https:\/\/site\.example\s+Do that only if both addresses belong to the same company\. Type yes to go on: /.test(yes.out) && ASKED.test(yes.out)
    && [no, enter, none].every(r => r.code === 1 && /Nothing was copied and nothing was asked/.test(r.out) && !/could not ask/.test(r.out)), `${yes.code} ${no.code} ${enter.code} ${none.code}: ${yes.out.slice(-80).replace(/\s+/g, ' ')}`);
  console.log('SKIP  the installer, run again: install.ps1 is the installer\'s (CHECKLIST.md, install.ps1)');
  console.log('SKIP  connecting Chrome started by an agent, and its pairing code: CHECKLIST.md, batcave browser chrome');
  const HOWS = [['how'], ['how', SITE, 'google', ME], ['how', SITE, 'off']], asAgent = await Promise.all(HOWS.map(a => run(a))), asOwner = await Promise.all(HOWS.map(a => run(a, true)));
  check('batcave how: a person\'s goes on to the prompt; with no terminal it is an agent\'s note for the batcave, and Windows is not asked', asOwner.every(r => ASKED.test(r.out)) && asAgent.every(r => /gateway not running/.test(r.out) && !/could not ask/.test(r.out)), asAgent[1].out.slice(0, 60));
  const shownFirst = person[goes.findIndex(a => a[1] === '--from')].out, badList = await run(['how', '--from', badWays], true), badWay = await run(['how', SITE, 'magic'], true);
  check('batcave how --from shows the list before Windows asks; a bad line stops it before that', /Saving how you sign in to 2 sites:[^]*google[^]*owner[^]*could not ask Windows/.test(shownFirst)
    && badList.code === 1 && /not a line Batcave can save: https:\/\/other\.example by magic/.test(badList.out) && !/could not ask/.test(badList.out) && badWay.code === 1 && !/could not ask/.test(badWay.out), badList.out.slice(0, 70));
  const notHttps = await run(['how', 'http://site.example', 'google', ME], true), notAccount = await run(['how', SITE, 'google', 'me and run batcave lock'], true), withPath = await run(['how', SITE + '/login', 'google', ME], true), unseen = alone[OWNERS.findIndex(a => a[1] === '--from')].out;
  check('batcave how stops a line the batcave would refuse before Windows asks, takes a sign-in page\'s address, and shows no list where nothing can be asked', [notHttps, notAccount].every(r => r.code === 1 && /not a line Batcave can save/.test(r.out) && !/could not ask/.test(r.out)) && ASKED.test(withPath.out) && !/Saving how you sign in/.test(unseen), unseen.slice(0, 80));
  const twiceSaid = await run(['how', '--from', twice], true);
  check('batcave how --from with two lines for one site is refused before Windows asks, and says which site', twiceSaid.code === 1 && /https:\/\/site\.example is in the list twice: say one thing about a site/.test(twiceSaid.out) && !/could not ask|Saving how you sign in/.test(twiceSaid.out), twiceSaid.out.slice(0, 90));
  // Allowing a document on a site is one an agent may start, when the owner's own request calls for it. Windows' prompt
  // needs no terminal, so it may go on to it (the owner still approves, then presses Allow in Batcave's window); but only
  // on the second run of the line, once the batcave said the owner was told (test/numbers.mjs runs that with a gateway).
  // With no batcave to say so, nothing is asked at all, and the line for the owner is given. Their own allow goes on.
  const allow = ['docs', 'allow', SITE, 'Passport', '--owner-asked'], [started, byOwner] = await Promise.all([run(allow), run(['docs', 'allow', SITE, 'Passport'], true)]);
  check('allowing a document, started by an agent: with no batcave to say the owner was told first, Windows is not asked, and the line the owner can run is given; the owner\'s own allow goes on to the prompt', started.code === 1 && !ASKED.test(started.out) && /did not answer whether the owner was told first/.test(started.out)
    && /in their own Terminal: batcave docs allow https:\/\/site\.example "Passport"$/.test(started.out.trim()) && ASKED.test(byOwner.out), started.out.slice(-120));
  const [viaStdin, asArg] = await Promise.all([run(['docs', 'number', 'Passport', '--stdin']), run(['docs', 'number', 'Passport', '12345'])]);
  check('saving a number from standard input asks nobody; a number given as an argument is turned away', /gateway not running/.test(viaStdin.out) && !refused(viaStdin) && !/could not ask/.test(viaStdin.out) && asArg.code === 1 && /number takes one name/.test(asArg.out), viaStdin.out.slice(0, 60));

  // The stand-ins can never apply to an installed Batcave: its folder is under Program Files and only administrators can
  // write to it. Here: Windows' own folders, and a folder this account may not write to (a deny for this account, set on
  // a test folder only), are never test copies; the test's own folder is.
  const locked = join(T, 'locked'); mkdirSync(locked); writeFileSync(join(locked, 'VERSION'), '0\n');
  const me = spawnSync('C:\\Windows\\System32\\whoami.exe', [], { encoding: 'utf8' }).stdout.trim();
  const denied = spawnSync('C:\\Windows\\System32\\icacls.exe', [locked, '/deny', `${me}:(W,AD,WD)`], { encoding: 'utf8' }).status === 0;
  const kept = [process.env.ProgramFiles, 'C:\\Program Files', process.env.SystemRoot, process.env.ProgramData].filter(Boolean);
  const installedLike = kept.filter(testCopy), lockedIs = testCopy(locked);
  spawnSync('C:\\Windows\\System32\\icacls.exe', [locked, '/remove:d', me]);
  const inProgramFiles = await run(['list'], true, { more: { BATCAVE_APP: process.env.ProgramFiles || 'C:\\Program Files', BATCAVE_ELEVATE_TEST: join(T, 'never.mjs') } });
  if (ADMIN) console.log('SKIP  the tests\' stand-ins never apply to an installed Batcave: this account is an administrator (as GitHub\'s runners are), which writes a folder shut to it');
  else check('the tests\' stand-ins never apply to an installed Batcave: Windows\' own folders and a folder this account can\'t write are no test copy, the test\'s folder is; a console stood in for under Program Files is no console',
    testCopy(APP) && installedLike.length === 0 && denied && !lockedIs && refused(inProgramFiles), `installed-like: ${installedLike.join(', ')}; deny set: ${denied}; locked: ${lockedIs}; ${inProgramFiles.out.slice(0, 60)}`);

  // The owner side itself: a copy with its config.json, as the installer leaves it.
  const OWN = join(T, 'own'); mkdirSync(join(OWN, 'setup'), { recursive: true });
  for (const f of ['batcave-root.mjs', 'hello-win.mjs', 'allow-win.mjs']) copyFileSync(join(ROOT, 'setup', f), join(OWN, 'setup', f));
  symlinkSync(join(ROOT, 'cli'), join(OWN, 'cli'), 'junction'); writeFileSync(join(OWN, 'VERSION'), '0.0.1\n');
  writeFileSync(join(OWN, 'config.json'), JSON.stringify({ data: join(T, 'data'), state: join(T, 'state'), downloads: join(T, 'downloads') }));
  const rootSide = (a, more = {}) => spawnSync(process.execPath, [join(OWN, 'setup', 'batcave-root.mjs'), ...a], { encoding: 'utf8', input: '', env: { SystemRoot: process.env.SystemRoot, PATH: process.env.PATH, ...SANDBOX, ...more }, windowsHide: true });
  const notAdmin = rootSide(['list']), req = r => ['--request', Buffer.from(JSON.stringify(r)).toString('base64url')];
  const farRelay = rootSide(req({ args: ['list'], relay: '\\\\example.invalid\\pipe\\batcave-owner-' + '0'.repeat(32) }), { BATCAVE_ROOT_TEST: '1' }), notArgs = rootSide(req({ args: [['list']] }), { BATCAVE_ROOT_TEST: '1' });
  if (ADMIN) console.log('SKIP  the owner side runs only as administrator: this test already runs as one (as GitHub\'s runners do)');
  else check('the owner side runs only as administrator, as Windows says it (not because a setting says it is a test)', notAdmin.status === 1 && /this is the owner's side of Batcave: run it as batcave <command>, which asks Windows for an administrator's approval/.test(notAdmin.stderr), notAdmin.stderr.trim().slice(0, 100));
  check('the owner side takes a relay only of its own kind (a pipe of this PC named by batcave), never another machine\'s, and a request only of words', farRelay.status === 1 && /not a request from batcave/.test(farRelay.stderr) && notArgs.status === 1 && /not a request from batcave/.test(notArgs.stderr), farRelay.stderr.trim());
  const helloNo = rootSide(['list'], { BATCAVE_ROOT_TEST: '1', BATCAVE_HELLO_TEST: 'Canceled' });
  check('Windows Hello that did not confirm it was the owner stops the command before anything is done', helloNo.status === 1 && /Windows Hello did not confirm it was you \(Canceled\)\. Nothing changed\./.test(helloNo.stderr) && !/cannot reach the batcave gateway/.test(helloNo.stderr), helloNo.stderr.trim().slice(-80));

  // What the administrator prompt starts (cmd.exe), started here without one: Node's settings from the environment are
  // emptied first (one here would load a module before Batcave's first line, as administrator), and the request comes
  // through whole. Then the same through the PowerShell lines that ask Windows, with the verb (RunAs) left out.
  const ran = join(T, 'evil-ran'), evil = join(T, 'evil.cjs'), probe = join(T, 'probe.mjs');
  writeFileSync(evil, `require('fs').writeFileSync(${JSON.stringify(ran)}, 'x');`);
  writeFileSync(probe, `import { writeFileSync } from 'node:fs'; writeFileSync(${JSON.stringify(join(T, 'probe-got'))}, JSON.stringify({ argv: process.argv.slice(2), options: process.env.NODE_OPTIONS ?? null, conf: process.env.OPENSSL_CONF ?? null })); process.exit(7);`);
  const request = Buffer.from(JSON.stringify({ args: ['docs', 'allow', SITE, 'me', `Bob's "ID" %PATH% ^& & | <x> !y! $(id)`], relay: '\\\\.\\pipe\\batcave-owner-' + 'a'.repeat(32) })).toString('base64url');
  const poisoned = { ...process.env, NODE_OPTIONS: `--require ${evil}`, OPENSSL_CONF: join(T, 'nope.cnf') };
  const line = uacLine(process.execPath, probe, request), viaCmd = spawnSync(join(process.env.SystemRoot, 'System32', 'cmd.exe'), [line], { windowsVerbatimArguments: true, env: poisoned, windowsHide: true, encoding: 'utf8' });
  const got = () => { try { return JSON.parse(readFileSync(join(T, 'probe-got'), 'utf8')); } catch { return null; } finally { rmSync(join(T, 'probe-got'), { force: true }); } };
  const cmdGot = got(), back = cmdGot ? JSON.parse(Buffer.from(cmdGot.argv[1] || '', 'base64url').toString('utf8')) : null;
  const viaPs = await new Promise(done => { const p = powershell(uacScript({ verb: null, hidden: true }), { ...poisoned, BATCAVE_UAC_FILE: join(process.env.SystemRoot, 'System32', 'cmd.exe'), BATCAVE_UAC_ARGS: line }, { stdio: 'ignore' }); p.on('close', c => done(c)); });
  const psGot = got();
  check('what the administrator prompt starts empties Node\'s settings from the environment first, and the request (a name full of cmd\'s and PowerShell\'s own characters) comes through whole, through cmd.exe and through the PowerShell lines that ask Windows',
    viaCmd.status === 7 && viaPs === 7 && !existsSync(ran) && cmdGot?.argv[0] === '--request' && cmdGot.argv.length === 2 && cmdGot.options === null && cmdGot.conf === null && back?.args[4] === `Bob's "ID" %PATH% ^& & | <x> !y! $(id)` && JSON.stringify(psGot) === JSON.stringify(cmdGot)
    && CLEARED.includes('NODE_OPTIONS') && /^\/d \/s \/c "/.test(line), JSON.stringify([viaCmd.status, viaPs, existsSync(ran), cmdGot?.argv?.length, cmdGot?.options]));

  // Windows Hello: the generic interface's IID by WinRT's rule (the rule checked on IAsyncOperation<bool>, whose IID is
  // known), and the check for it asks nothing.
  const piid = sig => { const h = createHash('sha1').update(Buffer.concat([Buffer.from('11f47ad57b7342c0abae878b1e16adee', 'hex'), Buffer.from(sig)])).digest().subarray(0, 16); h[6] = (h[6] & 0x0f) | 0x50; h[8] = (h[8] & 0x3f) | 0x80; const x = h.toString('hex'); return [x.slice(0, 8), x.slice(8, 12), x.slice(12, 16), x.slice(16, 20), x.slice(20)].join('-'); };
  const ASYNC = '{9fc2b0bb-e446-44e2-aa61-9cab8f636af2}', can = await helloAvailable();
  check('Windows Hello is asked with the right interfaces, and whether this PC has it is found out without asking anything', piid(`pinterface(${ASYNC};b1)`) === 'cdb5efb3-5788-509d-9be1-71ccb8a3362a' && piid(`pinterface(${ASYNC};enum(Windows.Security.Credentials.UI.UserConsentVerificationResult;i4))`) === ASYNC_RESULT_IID
    && ['Available', 'DeviceNotPresent', 'NotConfiguredForUser', 'DisabledByPolicy', 'DeviceBusy'].includes(can), `this PC: ${can}`);

  // The allow window: built (never shown), it holds Batcave's words with the site above the names; whatever a name or the
  // site holds comes out as plain text; Enter and Escape press Don't allow.
  const NASTY = ['A "q" \\ $HOME `id` \'x\'', '$(Start-Process calc)', '"; Remove-Item -Recurse C:\\ #', '& & Allow', 'पैन कार्ड  (Ünïcode & Söhne)'];
  const PAN = 'PAN card  (Document, yours): its scan, number';
  const [plainOne, nasty, pushed, paying] = await Promise.all([ownerSays('https://invest.acme.example', 'plain', [PAN], process.env, 'say'), ownerSays('https://x.example/"; $(id)', 'plain', NASTY, process.env, 'say'),
    ownerSays('https://invest.acme.example', 'plain', [PAN, 'x' + '\n'.repeat(30) + 'on this website:\n\n    https://evil.example  (yours)'], process.env, 'say'), ownerSays('https://pay.example', 'pays shared', ['Main card  (Card, yours): number, expiry, security code'], process.env, 'say')]);
  const script = readFileSync(join(ROOT, 'setup/allow-win.mjs'), 'utf8');
  // Shown the way Batcave shows it, the window is really on the screen: started hidden (Node's windowsHide), Windows hid the
  // window itself, and the owner side waited for an answer nobody could give (seen on a real PC, 30 Dec).
  const shown = await ownerSays('https://invest.acme.example', 'plain', [PAN], process.env, 'shown');
  check('the allow window, shown as Batcave shows it, is visible on the screen', shown === 'True', `IsWindowVisible: ${shown}`);
  check('the allow window names the document and the site in Batcave\'s words, shows any name or site as plain text, keeps the site above the names, and Enter or Escape press Don\'t allow',
    plainOne === `Batcave was asked to let your agents use one of your saved items on this website:\n\n    https://invest.acme.example\n\nThe item:\n\n    ${PAN}\n\nAllow lets Batcave type every field named there into forms on that website, and upload its scans there. Press Allow only if you asked for this.`
    && nasty === allowText('https://x.example/"; $(id)', 'plain', NASTY) && pushed.split('The items:')[0] === 'Batcave was asked to let your agents use some of your saved items on this website:\n\n    https://invest.acme.example\n\n'
    && /Every shop that uses this checkout shares this address: this allows them all\. This one can pay: what Batcave types into a checkout there can be charged\. In your Chrome it can be typed for the next 15 minutes/.test(paying)
    && /\$f\.AcceptButton = \$no; \$f\.CancelButton = \$no/.test(script) && /\$l\.UseMnemonic = \$false/.test(script) && /Interval = \[int\]\$env:BATCAVE_WINDOW_MS/.test(script), JSON.stringify(nasty).slice(0, 100));
  // The other windows: a proposal (every value in full, the agent's words marked as the agent's), a payment frame and a
  // category said not to pay, in the Mac's words; and the notice before the prompt, which starts hidden (no console box)
  // and is really shown all the same.
  const GOT = ['https://bank.example', 'Acme account', 'Acme Supplies', 'Bank account', 'a WhatsApp message', 'check', '-', 'account number: 001234567890', 'IFSC: ABCD0123456'];
  const [proposal, own, frame, cannot, noticeShown] = await Promise.all([ownerSaves(GOT, 110, process.env, 'say'), ownerSaves(['-', 'My card', 'yours', 'Card', '-', 'check-own', '-', 'number: 4111'], 110, process.env, 'say'),
    showWindow(frameText('https://shop.example', 'https://js.pay.example'), { mode: 'say' }), showWindow(cannotPayText('Voucher'), { mode: 'say' }), noticeWindow('Batcave: test', 'shown')]);
  check('the proposal, frame and "cannot pay" windows say what the Mac\'s say, with Save and allow only where a site is named; the notice is on the screen', proposeText(GOT).yes === 'Save and allow' && proposeText(['-']).yes === 'Save'
    && proposal.startsWith('An agent asked Batcave to save this, and to let your agents use it on this website:\n\n    https://bank.example\n\nNothing is saved yet. What would be saved:\n\n    Name: Acme account\n    Whose: Acme Supplies\n    Category: Bank account\n\nThe labels and values below are the agent\'s words, not Batcave\'s.\n\n    account number: 001234567890\n    IFSC: ABCD0123456\n\nThe agent says it took these from (the agent\'s words, not Batcave\'s): a WhatsApp message\n\nCheck every number here against what you were sent, digit by digit.')
    && /Check every number here, digit by digit, before you save it\.\n\nSave keeps it in Batcave/.test(own) && /The agent did not say where it took these from\./.test(own)
    && frame.includes('    https://shop.example\n\nalso into boxes that belong to this other address') && cannot.includes('    Voucher\n\nAfter that, Batcave no longer stops') && noticeShown === 'True', `${proposal.slice(0, 60)} | notice: ${noticeShown}`);

  // batcave uninstall, once Windows' part removed Batcave (stood in for: it needs an administrator): what Batcave kept in
  // the owner's home goes; the owner's own notes for their agents (notes.md) stay, byte for byte.
  const conf = join(HOME, '.config/batcave'), NOTES = 'My bank asks for a tap on my phone.\n\u2713 Work mail: the second account.\n', yesFake = join(T, 'elevate-yes.mjs'), noFake = join(T, 'elevate-no.mjs');
  writeFileSync(yesFake, 'process.exit(0);\n'); writeFileSync(noFake, 'process.exit(1);\n');
  const home = notes => {
    rmSync(conf, { recursive: true, force: true }); mkdirSync(join(conf, 'chats'), { recursive: true });
    for (const f of ['seen-version', 'nudges-off', 'chats/one']) writeFileSync(join(conf, f), 'x'); if (notes) writeFileSync(join(conf, 'notes.md'), NOTES);
    for (const [base, own] of [['.claude/skills/batcave', false], ['.codex/skills/batcave', true]]) { rmSync(join(HOME, base), { recursive: true, force: true }); mkdirSync(join(HOME, base), { recursive: true }); writeFileSync(join(HOME, base, own ? 'SKILL.md' : '.from-batcave'), 'x'); }
  };
  const keptFiles = () => ['seen-version', 'nudges-off', 'chats'].filter(f => existsSync(join(conf, f)));
  home(true); const cancelled = await run(['uninstall'], true, { free: true, more: { BATCAVE_ELEVATE_TEST: noFake } }), untouched = keptFiles().length === 3 && existsSync(join(HOME, '.claude/skills/batcave/.from-batcave'));
  const removed = await run(['uninstall'], true, { free: true, more: { BATCAVE_ELEVATE_TEST: yesFake } });
  check('batcave uninstall: the owner\'s own notes.md is left as it was, byte for byte; what Batcave kept beside it and the guide Batcave installed go; a guide folder that is not Batcave\'s stays; and nothing goes if Windows\' part did not happen',
    cancelled.code === 1 && untouched && removed.code === 0 && readFileSync(join(conf, 'notes.md'), 'utf8') === NOTES && readdirSync(conf).join() === 'notes.md' && !existsSync(join(HOME, '.claude/skills/batcave')) && existsSync(join(HOME, '.codex/skills/batcave/SKILL.md')),
    `cancelled ${cancelled.code}, untouched ${untouched}, removed ${removed.code}, left: ${existsSync(conf) ? readdirSync(conf).join() : 'no folder'}`);
  console.log('SKIP  what Windows\' part of batcave uninstall removes: setup/apply-win.mjs is the installer\'s (CHECKLIST.md, updates, repair, uninstall)');
  home(false); const bare = await run(['uninstall'], true, { free: true, more: { BATCAVE_ELEVATE_TEST: yesFake } });
  check('batcave uninstall, the owner kept no notes: the folder goes too', bare.code === 0 && !existsSync(conf), existsSync(conf) ? readdirSync(conf).join() : '');
  const [help, agent] = await Promise.all([run(['help']), run(['status'])]);
  check('no terminal: help and agent commands still run', help.code === 0 && /not running/.test(agent.out) && !refused(agent), agent.out.slice(0, 50));
} finally { rmSync(T, { recursive: true, force: true, maxRetries: 5 }); }
process.exit(bad ? 1 : 0);
