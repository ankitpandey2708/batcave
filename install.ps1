# Batcave installer for Windows. Paste into PowerShell:
#   irm https://raw.githubusercontent.com/ankitpandey2708/batcave/main/install.ps1 | iex
# It asks once for an administrator's approval (Windows Hello, or the password), then downloads the newest release as
# administrator and sets up the walled-off Batcave service. Run it again any time: it updates, or repairs what is there.
# Remove with: batcave uninstall
# Batcave comes from this repository's GitHub releases and trusts the GitHub account that publishes them: a release is
# taken only if it matches the checksum in its manifest, and Node.js only if it matches the release's pin and carries the
# OpenJS Foundation's own Windows signature.
#
# Needs: 64-bit Windows 10 (1809) or 11, on an Intel/AMD or ARM processor, with a TPM (every Windows 11 PC has one).
# Everything that runs as administrator is in this file and handed to the elevated PowerShell whole (-EncodedCommand),
# so nothing in a folder another program could change runs as administrator.
#
# Tests only: BATCAVE_DRYRUN=1 runs every check, downloads the release and checks it against its manifest, then stops
# before anything is installed, and never asks for an administrator. BATCAVE_RELEASES (a file:/// folder laid out like
# GitHub) and BATCAVE_CACHE (a folder with the Node.js zip) are read only with BATCAVE_DRYRUN or
# BATCAVE_INSTANCE (a second, test copy, whose releases must sit in a folder only administrators can change).
& {
$ErrorActionPreference = 'Stop'
# Releases come from this repository's GitHub releases, over HTTPS: the download must match the checksum in the
# release's manifest. Batcave trusts the GitHub account that publishes them (SECURITY.md).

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
$Cache = ''
if ($Dry -or $Inst) {
  if ($env:BATCAVE_RELEASES) { $Releases = $env:BATCAVE_RELEASES.TrimEnd('/') }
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
  Say '  - download the newest Batcave release from GitHub and check it matches its checksum'
  Say "  - add a Windows service, Batcave$Sfx, under its own account (NT SERVICE\Batcave$Sfx) that nobody logs in to:"
  Say '    the batcave and its browser live there, out of reach of your programs and agents'
  Say "  - install the program in $App, with its own Node.js and Chrome for Testing"
  Say '  - start it at boot, and check GitHub once a day for a newer release'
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
    # Installed already: its own updater does it (a newer release, or a repair).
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
    try { Get-File "$Releases/latest/download/manifest.json" "$D\manifest.json" }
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
    New-Item -ItemType Directory -Path "$D\x" | Out-Null
    & "$env:SystemRoot\System32\tar.exe" -xzf "$D\$T" -C "$D\x" setup/apply-win.mjs gateway/door.mjs
    if ($LASTEXITCODE -ne 0) { Say 'The release could not be unpacked.'; return 1 }
    Say "Batcave $V downloaded from GitHub; it matches its checksum."
    if ($Dry) { Say 'Dry run: stopping here, before anything is installed.'; return 0 }
    $more = @(); if ($Inst) { $more += '--instance', $Inst }; if ($Releases -like 'file:*') { $more += '--releases', $Releases }
    & "$D\node.exe" "$D\x\setup\apply-win.mjs" apply --release $D --cache $D --owner-sid $OwnerSid --owner-name $OwnerName @more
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
$values = "`$Releases = $(& $q $Releases); `$OwnerSid = $(& $q $OwnerSid); `$OwnerName = $(& $q $OwnerName); `$Inst = $(& $q $Inst); `$Cache = $(& $q $Cache); `$Dry = `$$Dry; `$Installed = `$$Installed`n"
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
