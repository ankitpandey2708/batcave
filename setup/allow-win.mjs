// Batcave's own windows on Windows (on a Mac, batcave-root.sh shows them with AppleScript), in the same words:
//   - the "allow" window: before agents may use items on a site (a document, a card, an address), Batcave itself shows the
//     owner the site and each item, with its category, whose it is and its fields, exactly as they will be saved;
//   - the proposal window: every value an agent proposed to save (batcave items confirm), shown in full, Save or Don't save;
//   - the frame window: a payment company's form frame the owner is adding for one shop (batcave frames add);
//   - the "cannot pay" window: a category the owner says can't pay (batcave categories add ... --cannot-pay).
// Nothing is allowed or saved unless the owner presses the yes button. The no button is what Enter and Escape press; no
// answer in time (two minutes, or what is left of a proposal's), or a window that can't be shown, mean no.
//
// These are shown by the owner side, which runs as administrator, so the window runs as administrator too: programs of the
// owner's account (an agent's included) can't press its buttons, type into it or read it (Windows keeps lower programs from
// reaching a higher one's windows). On a Mac, anything switched on under Accessibility could press Allow.
//
// The words are Batcave's, made here. What comes from elsewhere (a site, a name, an agent's labels and values) is put into
// them as text and handed to PowerShell through the environment, so whatever it holds is shown as text and never read as
// PowerShell; & stays an & (no shortcut keys). The site stands above the names, so nothing a name holds can move it or pass
// for it.
//
// And one window that is not the owner side's: the notice `batcave` shows as the owner, before Windows' administrator prompt,
// when an agent started an owner command (noticeScript; cli/owner-win.mjs warnOwner). A courtesy, not a guard.
import { join } from 'node:path';
import { spawn } from 'node:child_process';

// The allow window's words (the same words the Mac's window shows). kind: Batcave's own word from the gateway (pays: one
// of the items can pay; shared: the site is a checkout every shop of a payment company uses; plain: neither). lines: each
// item as the gateway gave it, with its category, whose it is and its fields.
export function allowText(site, kind, lines) {
  const many = lines.length > 1;
  const pays = !/pays/.test(kind) ? '' : many ? ' One of these can pay: what Batcave types into a checkout there can be charged. In your Chrome it can be typed for the next 15 minutes; in Batcave\'s own browser until you take this back.'
    : ' This one can pay: what Batcave types into a checkout there can be charged. In your Chrome it can be typed for the next 15 minutes; in Batcave\'s own browser until you take this back.';
  const shared = /shared/.test(kind) ? ' Every shop that uses this checkout shares this address: this allows them all.' : '';
  return `Batcave was asked to let your agents use ${many ? 'some of your saved items' : 'one of your saved items'} on this website:\n\n    ${site}\n\n${many ? 'The items:' : 'The item:'}\n\n`
    + lines.map(n => `    ${n}\n`).join('') + `\nAllow lets Batcave type every field named there into forms on that website, and upload ${many ? 'their scans' : 'its scans'} there.${shared}${pays} Press Allow only if you asked for this.`;
}

// The proposal window's words. got: what the gateway gave for it (cli/batcave-admin.mjs propose-check, after its first
// line): the site or "-", the name, whose, the category, where the agent says it took them from or "-", "check",
// "check-own" or "-", Batcave's line about one like it that is already there or "-", then every field with its value.
// Gives back the words and the yes button's name.
export function proposeText(got) {
  const at = i => got[i] ?? '';
  const fields = got.slice(7).filter(l => l !== '').map(l => `    ${l}\n`).join('');
  let top = 'An agent asked Batcave to save this. Nothing is saved yet.', end = 'Save keeps it in Batcave, as yours to use. Press it only if every line is right.', yes = 'Save';
  if (at(0) !== '-') {
    top = `An agent asked Batcave to save this, and to let your agents use it on this website:\n\n    ${at(0)}\n\nNothing is saved yet. What would be saved:`;
    end = 'Save and allow keeps it in Batcave, as yours to use, and lets Batcave type it into forms on that website. Press it only if every line is right and you asked for this.';
    yes = 'Save and allow';
  }
  const from = at(4) !== '-' ? `The agent says it took these from (the agent's words, not Batcave's): ${at(4)}` : 'The agent did not say where it took these from.';
  // Batcave's own lines hold no word of the agent's: the warning names nobody, and the line about one that is already
  // there is made by the batcave from what it holds.
  const check = at(5) === 'check' ? '\n\nCheck every number here against what you were sent, digit by digit. A changed account number sends your money to someone else.'
    : at(5) === 'check-own' ? '\n\nCheck every number here, digit by digit, before you save it.' : '';
  const held = at(6) !== '-' ? `\n${at(6)}\n` : '';
  return { text: `${top}\n\n    Name: ${at(1)}\n    Whose: ${at(2)}\n    Category: ${at(3)}\n${held}\nThe labels and values below are the agent's words, not Batcave's.\n\n${fields}\n${from}${check}\n\n${end}`, yes };
}

// The frame window's words: the shop, then the frame's address, as they will be saved.
export const frameText = (shop, frame) => `Batcave was asked to type what you allowed on this website:\n\n    ${shop}\n\nalso into boxes that belong to this other address, inside that website's pages:\n\n    ${frame}\n\nWhoever runs that other address gets what is typed there: a card, if you allowed one. Press Allow only if you know it is the company this website takes payments through.`;

// The "cannot pay" window's words: the category by name.
export const cannotPayText = name => `Batcave was asked to stop treating what is saved in this category as something that can pay:\n\n    ${name}\n\nAfter that, Batcave no longer stops an agent before a button is pressed once something from it was typed, and types it in your Chrome for as long as it is allowed. An item that holds a card number, or a value in a field an agent added to the category, stays one that can pay all the same. Press Allow only if you asked for this.`;

const SCRIPT = `$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = New-Object System.Text.UTF8Encoding $false
Add-Type -AssemblyName System.Windows.Forms, System.Drawing
[System.Windows.Forms.Application]::EnableVisualStyles()
$f = New-Object System.Windows.Forms.Form
$f.Text = 'Batcave'; $f.TopMost = $true; $f.StartPosition = 'CenterScreen'; $f.FormBorderStyle = 'FixedDialog'
$f.MaximizeBox = $false; $f.MinimizeBox = $false; $f.ShowInTaskbar = $true; $f.AutoSize = $true; $f.AutoSizeMode = 'GrowAndShrink'
$f.Padding = New-Object System.Windows.Forms.Padding(16)
$t = New-Object System.Windows.Forms.TableLayoutPanel; $t.AutoSize = $true; $t.ColumnCount = 1; $t.RowCount = 2
$icon = New-Object System.Windows.Forms.PictureBox; $icon.Image = [System.Drawing.SystemIcons]::Warning.ToBitmap(); $icon.SizeMode = 'AutoSize'
$l = New-Object System.Windows.Forms.Label; $l.UseMnemonic = $false; $l.AutoSize = $true; $l.MaximumSize = New-Object System.Drawing.Size(560, 0)
$l.Text = $env:BATCAVE_ALLOW_TEXT
$b = New-Object System.Windows.Forms.FlowLayoutPanel; $b.FlowDirection = 'RightToLeft'; $b.AutoSize = $true; $b.Dock = 'Fill'
$no = New-Object System.Windows.Forms.Button; $no.Text = $env:BATCAVE_WINDOW_NO; $no.AutoSize = $true; $no.DialogResult = 'No'; $no.UseMnemonic = $false
$yes = New-Object System.Windows.Forms.Button; $yes.Text = $env:BATCAVE_WINDOW_YES; $yes.AutoSize = $true; $yes.DialogResult = 'Yes'; $yes.UseMnemonic = $false
$b.Controls.Add($no); if ($env:BATCAVE_WINDOW_YES) { $b.Controls.Add($yes) }
$top = New-Object System.Windows.Forms.FlowLayoutPanel; $top.AutoSize = $true; $top.Controls.Add($icon); $top.Controls.Add($l)
$t.Controls.Add($top, 0, 0); $t.Controls.Add($b, 0, 1); $f.Controls.Add($t)
$f.AcceptButton = $no; $f.CancelButton = $no; $f.ActiveControl = $no
if ($env:BATCAVE_ALLOW_MODE -eq 'say') { [Console]::Out.Write($l.Text); exit 0 }
Add-Type -Namespace B -Name W -MemberDefinition '[DllImport("user32.dll")] public static extern bool IsWindowVisible(System.IntPtr h); [DllImport("user32.dll")] public static extern bool ShowWindow(System.IntPtr h, int c);'
# Started hidden (the notice: no console box comes up), Windows hides the first window shown: show it again, once.
$f.Add_Shown({ if (-not [B.W]::IsWindowVisible($f.Handle)) { [void][B.W]::ShowWindow($f.Handle, 5) }; $f.Activate() })
if ($env:BATCAVE_ALLOW_MODE -eq 'shown') {   # tests: shown, then whether Windows really shows it, and closed at once
  $f.Add_Shown({ [Console]::Out.Write([B.W]::IsWindowVisible($f.Handle)); $f.Close() }); [void]$f.ShowDialog(); exit 0 }
$script:late = $false
$timer = New-Object System.Windows.Forms.Timer; $timer.Interval = [int]$env:BATCAVE_WINDOW_MS
$timer.Add_Tick({ $script:late = $true; $timer.Stop(); $f.Close() }); $timer.Start()
$r = $f.ShowDialog()
if ($script:late) { 'timed out' } elseif ($r -eq 'Yes') { $env:BATCAVE_WINDOW_YES } else { $env:BATCAVE_WINDOW_NO }`;

// Shows a window and gives back the name of the button the owner pressed, timed out, or failed. env: the owner side's
// clean set of settings, and nothing else. mode 'say': builds the window without showing it and gives back its words (the
// tests read them that way); 'shown': shows it, says whether Windows really shows it, and closes it. hide: start
// PowerShell with no console box of its own (the notice, which runs from a command that may have none).
export function showWindow(text, { yes = 'Allow', no = "Don't allow", seconds = 120, env = process.env, mode = 'show', hide = false } = {}) {
  return new Promise(done => {
    const ps = join(env.SystemRoot || 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
    const p = spawn(ps, ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-STA', '-EncodedCommand', Buffer.from(SCRIPT, 'utf16le').toString('base64')],
      { env: { ...env, BATCAVE_ALLOW_TEXT: text, BATCAVE_ALLOW_MODE: mode, BATCAVE_WINDOW_YES: yes, BATCAVE_WINDOW_NO: no, BATCAVE_WINDOW_MS: String(Math.max(1, Math.round(seconds * 1000))) }, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: hide });
    // Not windowsHide for the owner side's windows: Windows gives that hiding to the first window the program shows, which
    // is this one (the script shows it again if so). No console box comes up there: PowerShell shares the console of the
    // administrator window it runs from.
    const out = []; p.stdout.on('data', d => out.push(d));
    p.on('error', () => done('failed'));
    p.on('close', code => { const s = Buffer.concat(out).toString('utf8'); done(mode === 'say' ? (code === 0 ? s : 'failed') : code === 0 ? s.trim() || 'failed' : 'failed'); });
  });
}

// The allow window. Gives back Allow, Don't allow, timed out, or failed.
export const ownerSays = (site, kind, lines, env, mode = 'show') => showWindow(allowText(site, kind, lines), { env, mode });
// The proposal window, for at most `seconds`. Gives back Save, Save and allow, Don't save, timed out, or failed.
export function ownerSaves(got, seconds, env, mode = 'show') { const { text, yes } = proposeText(got); return showWindow(text, { yes, no: "Don't save", seconds, env, mode }); }
// The notice before Windows' administrator prompt: Batcave's own words, an OK button, gone by itself after three seconds.
export const noticeWindow = (text, mode = 'show') => showWindow(String(text), { yes: '', no: 'OK', seconds: 3, mode, hide: true });
