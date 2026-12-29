// The "allow" window on Windows (on a Mac, batcave-root.sh shows it with AppleScript): before agents may use a document on
// a site, Batcave itself shows the owner the site and each document, with whose it is, exactly as they will be saved, and
// waits. Nothing is allowed unless the owner presses Allow. Don't allow is what Enter and Escape press; no answer in two
// minutes, or a window that can't be shown, mean no.
//
// It is shown by the owner side, which runs as administrator, so the window runs as administrator too: programs of the
// owner's account (an agent's included) can't press its buttons, type into it or read it (Windows keeps lower programs from
// reaching a higher one's windows). On a Mac, anything switched on under Accessibility could press Allow.
//
// The words are Batcave's, made here. The site and the names are put into them as text and handed to PowerShell through
// the environment, so whatever they hold is shown as text and never read as PowerShell; & stays an & (no shortcut keys).
// The site stands above the names, so nothing a name holds can move it or pass for it.
import { join } from 'node:path';
import { spawn } from 'node:child_process';

// The words the window shows (the same words the Mac's window shows).
export function allowText(site, names) {
  const many = names.length > 1;
  return `Batcave was asked to let your agents use ${many ? 'documents' : 'a document'} on this website:\n\n    ${site}\n\n${many ? 'The documents:' : 'The document:'}\n\n`
    + names.map(n => `    ${n}\n`).join('') + '\nAllow lets your agents upload a scan there and have Batcave type the number into forms there. Press Allow only if you asked for this.';
}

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
$no = New-Object System.Windows.Forms.Button; $no.Text = "Don't allow"; $no.AutoSize = $true; $no.DialogResult = 'No'
$yes = New-Object System.Windows.Forms.Button; $yes.Text = 'Allow'; $yes.AutoSize = $true; $yes.DialogResult = 'Yes'; $yes.UseMnemonic = $false
$b.Controls.Add($no); $b.Controls.Add($yes)
$top = New-Object System.Windows.Forms.FlowLayoutPanel; $top.AutoSize = $true; $top.Controls.Add($icon); $top.Controls.Add($l)
$t.Controls.Add($top, 0, 0); $t.Controls.Add($b, 0, 1); $f.Controls.Add($t)
$f.AcceptButton = $no; $f.CancelButton = $no; $f.ActiveControl = $no
if ($env:BATCAVE_ALLOW_MODE -eq 'say') { [Console]::Out.Write($l.Text); exit 0 }
if ($env:BATCAVE_ALLOW_MODE -eq 'shown') {   # tests: shown, then whether Windows really shows it, and closed at once
  Add-Type -Namespace B -Name W -MemberDefinition '[DllImport("user32.dll")] public static extern bool IsWindowVisible(System.IntPtr h);'
  $f.Add_Shown({ [Console]::Out.Write([B.W]::IsWindowVisible($f.Handle)); $f.Close() }); [void]$f.ShowDialog(); exit 0 }
$script:late = $false
$timer = New-Object System.Windows.Forms.Timer; $timer.Interval = 120000
$timer.Add_Tick({ $script:late = $true; $timer.Stop(); $f.Close() }); $timer.Start()
$f.Add_Shown({ $f.Activate() })
$r = $f.ShowDialog()
if ($script:late) { 'timed out' } elseif ($r -eq 'Yes') { 'Allow' } else { "Don't allow" }`;

// Shows the window and gives back what the owner answered: Allow, Don't allow, timed out, or failed. env: the owner side's
// clean set of settings, and nothing else. mode 'say': builds the window without showing it and gives back its words (the
// tests read them that way).
export function ownerSays(site, names, env, mode = 'show') {
  return new Promise(done => {
    const ps = join(env.SystemRoot || 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
    const p = spawn(ps, ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-STA', '-EncodedCommand', Buffer.from(SCRIPT, 'utf16le').toString('base64')],
      { env: { ...env, BATCAVE_ALLOW_TEXT: allowText(site, names), BATCAVE_ALLOW_MODE: mode }, stdio: ['ignore', 'pipe', 'pipe'] });
    // Not windowsHide: Windows gives that hiding to the first window the program shows, which is this one, and it waited
    // unseen for two minutes. No console box comes up: PowerShell shares the console of the administrator window it runs from.
    const out = []; p.stdout.on('data', d => out.push(d));
    p.on('error', () => done('failed'));
    p.on('close', code => { const s = Buffer.concat(out).toString('utf8'); done(mode === 'say' ? (code === 0 ? s : 'failed') : code === 0 ? s.trim() || 'failed' : 'failed'); });
  });
}
