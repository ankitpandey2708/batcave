# Batcave installer for Windows. Paste into PowerShell:
#   irm https://raw.githubusercontent.com/ankitpandey2708/batcave/main/install.ps1 | iex
# It asks once for an administrator's approval (Windows Hello, or the password), then downloads the newest release as
# administrator and sets up the walled-off Batcave service. Run it again any time: it updates, or repairs what is there.
# Remove with: batcave uninstall
# Like any installer, a first install trusts GitHub for Batcave itself: its signature check runs with code from the
# download, so it proves the download is whole and matches the keys below, not who made it. Node.js, which runs that
# check, is checked first against the OpenJS Foundation's own Windows signature. From then on the installed copy checks
# every update against the keys below, which only the maker can sign with.
#
# Needs: 64-bit Windows 10 (1809) or 11, on an Intel/AMD or ARM processor, with a TPM (every Windows 11 PC has one).
# Everything that runs as administrator is in this file and handed to the elevated PowerShell whole (-EncodedCommand),
# so nothing in a folder another program could change runs as administrator.
#
# Tests only: BATCAVE_DRYRUN=1 runs every check, downloads the release and checks its signatures, then stops before
# anything is installed, and never asks for an administrator. BATCAVE_RELEASES (a file:/// folder laid out like GitHub),
# BATCAVE_KEYS_FILE and BATCAVE_CACHE (a folder with the Node.js zip) are read only with BATCAVE_DRYRUN or
# BATCAVE_INSTANCE (a second, test copy, whose releases must sit in a folder only administrators can change).
& {
$ErrorActionPreference = 'Stop'
# The maker's public keys. Every release must carry signatures from both, or nothing is installed. A first install
# pins these; every update after that must be signed by them.
$Keys = @'
# Batcave release keys: ML-DSA-65 (post-quantum) + P-256. A release installs only if both signatures check.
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
'@

function Say([string]$m) { Write-Host "  $m" }
$Dry = $env:BATCAVE_DRYRUN -eq '1'
$Inst = [string]$env:BATCAVE_INSTANCE
$why = $null
if ([Environment]::OSVersion.Platform -ne 'Win32NT') { $why = 'Batcave on this system needs Windows (on a Mac: install.sh).' }
elseif ([Environment]::OSVersion.Version.Build -lt 17763) { $why = 'Batcave needs Windows 10 version 1809 or newer.' }
elseif (-not [Environment]::Is64BitOperatingSystem) { $why = 'Batcave needs 64-bit Windows.' }
elseif ($PSVersionTable.PSVersion.Major -lt 5) { $why = 'Batcave needs PowerShell 5.1 or newer.' }
elseif (-not (Test-Path "$env:SystemRoot\Microsoft.NET\Framework64\v4.0.30319\csc.exe") -and -not (Test-Path "$env:SystemRoot\Microsoft.NET\Framework\v4.0.30319\csc.exe")) { $why = 'Batcave needs .NET Framework 4 (part of Windows), for its service.' }
elseif ($Inst -and $Inst -notmatch '^[a-z][a-z0-9]{0,11}$') { $why = 'BATCAVE_INSTANCE must be a short lowercase name.' }
if ($why) { Say $why; return }

$me = [Security.Principal.WindowsIdentity]::GetCurrent()
$OwnerSid = $me.User.Value; $OwnerName = $me.Name
$Releases = 'https://github.com/ankitpandey2708/batcave/releases'
$KeysText = $Keys; $Cache = ''
if ($Dry -or $Inst) {
  if ($env:BATCAVE_RELEASES) { $Releases = $env:BATCAVE_RELEASES.TrimEnd('/') }
  if ($env:BATCAVE_KEYS_FILE) { $KeysText = [IO.File]::ReadAllText($env:BATCAVE_KEYS_FILE) }
  if ($env:BATCAVE_CACHE) { $Cache = $env:BATCAVE_CACHE }
}
$Sfx = if ($Inst) { "-$Inst" } else { '' }
$App = Join-Path $env:ProgramFiles "Batcave$Sfx"
$Installed = Test-Path (Join-Path $App 'config.json')

Write-Host ''
Say 'Batcave: your agents sign in to websites with your saved passwords and'
Say 'authenticator codes, without ever seeing them.'
Write-Host ''
if ($Installed) {
  # An agent running this again must not make Windows ask out of nowhere (an agent's own shell has no console input).
  if (-not $Inst -and -not $Dry -and [Console]::IsInputRedirected) { Say 'Batcave is already installed here, and updates itself. Updating or repairing it now asks for an administrator''s approval, so it runs only in the owner''s own PowerShell. Nothing was asked and nothing changed.'; return }
  Say 'Batcave is already installed here: this updates it, or repairs it if it is the newest.'
} else {
  Say 'With an administrator''s approval (once), this will:'
  Say '  - download the newest Batcave release and check it is signed by its maker'
  Say "  - add a Windows service, Batcave$Sfx, under its own account (NT SERVICE\Batcave$Sfx) that nobody logs in to:"
  Say '    the batcave and its browser live there, out of reach of your programs and agents'
  Say "  - install the program in $App, with its own Node.js and Chrome for Testing"
  Say '  - start it at boot, and check once a day for a newer release signed by its maker'
  Say '  - add the batcave command to the PATH (new terminals)'
  Say '  - tell your agents about it: a skill, a short note and one small check in Claude Code and Codex, in your own'
  Say '    account (no administrator needed). batcave nudges off undoes it'
}
Write-Host ''

# ---- what runs as administrator (or, in a dry run, as you, stopping before anything is installed) ----
$Elevated = @'
$ErrorActionPreference = 'Stop'; $ProgressPreference = 'SilentlyContinue'
[Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12
function Say([string]$m) { Write-Host "  $m" }
function Invoke-Setup {
  $App = Join-Path $env:ProgramFiles ('Batcave' + $(if ($Inst) { "-$Inst" } else { '' }))
  if ($Installed -and -not $Dry) {
    # Installed already: its own updater does it (a newer signed release, or a repair).
    & (Join-Path $App 'node.exe') (Join-Path $App 'setup\apply-win.mjs') update --or-repair $(if ($Inst) { '--instance'; $Inst })
    return $LASTEXITCODE
  }
  if ($Releases -like 'file:*' -and -not $Dry) {
    # A test copy: releases and keys only from a folder that administrators own and nobody else can change.
    $acl = Get-Acl -LiteralPath ([Uri]$Releases).LocalPath
    $admins = 'BUILTIN\Administrators', 'NT AUTHORITY\SYSTEM', 'NT SERVICE\TrustedInstaller'
    $open = $acl.Access | Where-Object { $_.AccessControlType -eq 'Allow' -and $admins -notcontains $_.IdentityReference.Value -and ($_.FileSystemRights.ToString() -match 'Write|Modify|FullControl|Delete|ChangePermissions|TakeOwnership|CreateFiles|AppendData') }
    if ($admins -notcontains $acl.Owner -or $open) { Say "no administrator-only test releases in $Releases"; return 1 }
  }
  $D = Join-Path $(if ($Dry) { $env:TEMP } else { $env:ProgramFiles }) ('.Batcave-download-' + [Guid]::NewGuid().ToString('N').Substring(0, 12))
  New-Item -ItemType Directory -Path $D | Out-Null
  try {
    function Get-File([string]$url, [string]$out) {
      if ($url -like 'file:*') { Copy-Item -LiteralPath ([Uri]$url).LocalPath -Destination $out }
      elseif ($url -like 'https://*') { Invoke-WebRequest -UseBasicParsing -Uri $url -OutFile $out -UserAgent 'batcave-installer' -MaximumRedirection 10 }
      else { throw "refusing $url" }
    }
    try { Get-File "$Releases/latest/download/manifest.json" "$D\manifest.json"; Get-File "$Releases/latest/download/manifest.sig" "$D\manifest.sig" }
    catch { Say "Could not reach $Releases."; return 1 }
    $m = [IO.File]::ReadAllText("$D\manifest.json") | ConvertFrom-Json
    $V = [string]$m.version
    if ($V -notmatch '^\d+\.\d+\.\d+$') { Say 'The newest release has no proper version.'; return 1 }
    $T = "batcave-$V.tar.gz"
    try { Get-File "$Releases/download/v$V/$T" "$D\$T" } catch { Say "Could not download Batcave $V."; return 1 }
    if ((Get-FileHash -LiteralPath "$D\$T" -Algorithm SHA256).Hash.ToLower() -ne [string]$m.sha256) { Say 'The download does not match its manifest. Nothing was installed.'; return 1 }
    # Node.js, from nodejs.org: the checksum the release pins, then the OpenJS Foundation's signature on node.exe.
    $a = if ("$env:PROCESSOR_ARCHITEW6432 $env:PROCESSOR_ARCHITECTURE" -match 'ARM64') { 'arm64' } else { 'x64' }
    $n = $m.node_win.$a
    if (-not $n -or [string]$n.url -notlike 'https://nodejs.org/dist/*' -or [string]$n.version -notmatch '^v\d+\.\d+\.\d+$' -or [string]$n.sha256 -notmatch '^[0-9a-f]{64}$') { Say 'The release names no Node.js for Windows from nodejs.org.'; return 1 }
    $zipName = ([string]$n.url).Split('/')[-1]; $zip = Join-Path $D $zipName
    if ($Cache -and (Test-Path -LiteralPath (Join-Path $Cache $zipName))) { Copy-Item -LiteralPath (Join-Path $Cache $zipName) -Destination $zip }
    else { Say "downloading Node.js $($n.version)"; Get-File ([string]$n.url) $zip }
    if ((Get-FileHash -LiteralPath $zip -Algorithm SHA256).Hash.ToLower() -ne [string]$n.sha256) { Say 'The Node.js download does not match. Nothing was installed.'; return 1 }
    Add-Type -AssemblyName System.IO.Compression.FileSystem
    $z = [IO.Compression.ZipFile]::OpenRead($zip)
    try { $e = $z.GetEntry($zipName.Replace('.zip', '') + '/node.exe'); if (-not $e) { Say 'The Node.js download has no node.exe.'; return 1 }; [IO.Compression.ZipFileExtensions]::ExtractToFile($e, "$D\node.exe") } finally { $z.Dispose() }
    $sig = Get-AuthenticodeSignature -LiteralPath "$D\node.exe"
    if ($sig.Status -ne 'Valid' -or $sig.SignerCertificate.Subject -notmatch '(^|, )O=OpenJS Foundation(,|$)') { Say 'Node.js is not the OpenJS Foundation''s signed build. Nothing was installed.'; return 1 }
    [IO.File]::WriteAllText("$D\keys.pub", $KeysText)
    New-Item -ItemType Directory -Path "$D\x" | Out-Null
    & "$env:SystemRoot\System32\tar.exe" -xzf "$D\$T" -C "$D\x" setup/apply-win.mjs gateway/batcavekey-win.mjs gateway/door.mjs
    if ($LASTEXITCODE -ne 0) { Say 'The release could not be unpacked.'; return 1 }
    & "$D\node.exe" "$D\x\gateway\batcavekey-win.mjs" release-verify "$D\keys.pub" "$D\manifest.json" "$D\manifest.sig" | Out-Null
    if ($LASTEXITCODE -ne 0) { Say "Batcave $V is not signed by its maker's keys. Nothing was installed."; return 1 }
    Say "Batcave $V downloaded, signed by its maker."
    if ($Dry) { Say 'Dry run: stopping here, before anything is installed.'; return 0 }
    $more = @(); if ($Inst) { $more += '--instance', $Inst }; if ($Releases -like 'file:*') { $more += '--releases', $Releases }
    & "$D\node.exe" "$D\x\setup\apply-win.mjs" apply --release $D --keys "$D\keys.pub" --cache $D --owner-sid $OwnerSid --owner-name $OwnerName @more
    return $LASTEXITCODE
  } finally { Remove-Item -LiteralPath $D -Recurse -Force -ErrorAction SilentlyContinue }
}
$code = 1
try { $code = Invoke-Setup } catch { Say "$_" }
if ($InProcess) { return $code }
if ($code -ne 0) { Say 'Setup stopped. The line above says why.'; Read-Host '  Press Enter to close this window' | Out-Null }
exit $code
'@
$q = { param($s) "'" + ([string]$s).Replace("'", "''") + "'" }
$values = "`$Releases = $(& $q $Releases); `$KeysText = $(& $q $KeysText); `$OwnerSid = $(& $q $OwnerSid); `$OwnerName = $(& $q $OwnerName); `$Inst = $(& $q $Inst); `$Cache = $(& $q $Cache); `$Dry = `$$Dry; `$Installed = `$$Installed`n"
if ($Dry) {
  $code = & ([ScriptBlock]::Create($values + "`$InProcess = `$true`n" + $Elevated))
  Say "Dry run finished (exit $code)."; $global:LASTEXITCODE = $code; return
}
$enc = [Convert]::ToBase64String([Text.Encoding]::Unicode.GetBytes($values + "`$InProcess = `$false`n" + $Elevated))
Say 'Windows will now ask for an administrator''s approval.'
try {
  $p = Start-Process -FilePath "$env:SystemRoot\System32\WindowsPowerShell\v1.0\powershell.exe" -Verb RunAs -Wait -PassThru `
    -ArgumentList '-NoProfile', '-ExecutionPolicy', 'Bypass', '-EncodedCommand', $enc
} catch { Say 'No administrator''s approval was given. Nothing changed.'; return }
if ($p.ExitCode -ne 0) { Say 'Setup stopped. Its window said why.'; return }

$Sock = Join-Path $env:ProgramData "Batcave$Sfx\data\gateway.sock"
$Node = Join-Path $App 'node.exe'
# Your agents: the skill that explains Batcave, and what makes them use it by themselves. Only where Claude Code or Codex
# lives, never over a skill you wrote yourself. batcave nudges off takes the note and the check out again.
if (-not $Inst) {
  foreach ($base in "$HOME\.claude\skills", "$HOME\.codex\skills") {
    if (-not (Test-Path (Split-Path $base))) { continue }
    $d = Join-Path $base 'batcave'
    if ((Test-Path $d) -and -not (Test-Path "$d\.from-batcave")) { Say "Skipped the agents' skill in ${d}: one is already there."; continue }
    New-Item -ItemType Directory -Force -Path $d | Out-Null
    Copy-Item -LiteralPath (Join-Path $App 'skill\SKILL.md') -Destination "$d\SKILL.md" -Force
    New-Item -ItemType File -Force -Path "$d\.from-batcave" | Out-Null
  }
  if (Test-Path (Join-Path $App 'cli\agents.mjs')) { $env:BATCAVE_APP = $App; & $Node (Join-Path $App 'cli\agents.mjs') sync }
}
# The welcome, and the offer to bring in your Chrome passwords (cli/setup.mjs), when it is there for Windows.
if (Test-Path (Join-Path $App 'cli\setup.mjs')) { $env:BATCAVE_APP = $App; $env:BATCAVE_SOCK = $Sock; & $Node (Join-Path $App 'cli\setup.mjs') welcome }
Say 'Open a new terminal for the batcave command.'
}
