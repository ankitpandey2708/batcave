#!/bin/bash
# Batcave installer. Paste into Terminal:
#   curl -fsSL https://raw.githubusercontent.com/ankitpandey2708/batcave/main/install.sh | bash
# It asks for your Mac password (or Touch ID) once, then downloads the newest release as administrator and sets up
# the walled-off batcave account. Run it again any time: it updates, or repairs what is there. Remove with: batcave uninstall
# Batcave comes from this repository's GitHub releases and trusts the GitHub account that publishes them: a release is
# taken only if it matches the checksum in its manifest.
#
# Needs: a Mac with Apple silicon on macOS 26 or newer, and Google Chrome in /Applications.
# Everything that runs as administrator is in this file and handed to sudo whole, so nothing in a folder another
# program could change runs as root. No EXIT trap: on macOS's bash 3.2 a trap makes a cut-short download exit 0.
set -euo pipefail

say() { printf '  %s\n' "$*"; }
stop() { say "$*" >&2; exit 1; }

[ "$(uname -s)" = Darwin ] || stop "Batcave runs on macOS only."
[ "$(uname -m)" = arm64 ] || stop "Batcave needs a Mac with Apple silicon (its encryption lives in the chip's Secure Enclave)."
MAJOR=$(sw_vers -productVersion | cut -d. -f1)
[ "$MAJOR" -ge 26 ] || stop "Batcave needs macOS 26 or newer (for its post-quantum encryption). This Mac has $(sw_vers -productVersion)."
[ -d "/Applications/Google Chrome.app" ] || stop "Batcave needs Google Chrome in /Applications: its own browser is a copy of it."
[ "$(id -u)" != 0 ] || stop "Run this as yourself, not with sudo. It asks for your password when it needs it."
INST=${BATCAVE_INSTANCE:-}   # tests only: a second copy, which reads its releases from a folder root owns
case "$INST" in ''|[a-z]|[a-z][a-z0-9]|[a-z][a-z0-9][a-z0-9]) ;; *) stop "BATCAVE_INSTANCE must be a short lowercase name." ;; esac

echo
say "Batcave: your agents sign in to websites with your saved passwords and"
say "authenticator codes, without ever seeing them."
echo
if [ -f "/Library/Batcave${INST:+-$INST}/config" ]; then
  # An agent running this again must not make the Mac ask out of nowhere (an agent's own shell has no terminal).
  [ -n "$INST" ] || { : </dev/tty; } 2>/dev/null || stop "Batcave is already installed here, and updates itself. Updating or repairing it now asks for the owner's Mac password or Touch ID, so it runs only in their own Terminal. Nothing was asked and nothing changed."
  say "Batcave is already installed here: this updates it, or repairs it if it is the newest."
else
  say "As administrator (your Mac password or Touch ID, once), this will:"
  say "  - download the newest Batcave release from GitHub and check it matches its checksum"
  say "  - make a hidden account, _batcave${INST:+_$INST}, that nobody logs in to: the batcave and its browser live there"
  say "  - install the program in /Library/Batcave${INST:+-$INST}, with its own copies of Node.js and Google Chrome"
  say "  - start it at boot, and check GitHub once a day for a newer release"
  say "  - add the batcave command to /usr/local/bin"
  say "  - tell your agents about it: a skill, a short note and one small check in Claude Code and Codex, in your own"
  say "    account (no administrator needed), so they use Batcave at a login page by themselves. batcave nudges off undoes it"
  say ""
  say "  macOS may then ask to let your terminal app \"administer your computer\": that is for making the hidden"
  say "  account, so allow it. A \"Verifying Google Chrome\" window may also show for a moment, for Batcave's own copy."
  say ""
  say "  Then one question: bring in your Chrome passwords? If you say yes, macOS asks for your Mac password once more."
  say "  After that your agents sign in, and Batcave updates itself, without asking you."
fi
echo

read -r -d '' ROOT <<'ROOT' || true
set -euo pipefail
export PATH=/usr/bin:/bin:/usr/sbin:/sbin HOME=/var/root
cd /; umask 022
INST=$1
fail() { echo "  $*" >&2; exit 1; }
APP=/Library/Batcave${INST:+-$INST}
if [ -n "$INST" ]; then
  # A test copy: releases only from a folder that root owns and nobody else can write.
  T=/Library/Batcave-testrel
  [ -d "$T" ] && [ ! -L "$T" ] && [ -z "$(find "$T" \( ! -user root -o -perm -g+w -o -perm -o+w \) -print -quit)" ] || fail "no root-owned test releases in $T"
  RELEASES=file://$T PROTO='=file'
else
  RELEASES=https://github.com/ankitpandey2708/batcave/releases PROTO='=https'
fi
# Installed already: its own root-owned updater does it (a newer release, or a repair).
if [ -f "$APP/config" ] && [ "$(stat -f %u "$APP/config")" = 0 ] && [ -f "$APP/bin/batcave-root" ] && [ "$(stat -f %u "$APP/bin/batcave-root")" = 0 ]; then
  exec /bin/bash "$APP/bin/batcave-root" update --or-repair
fi
# A first install: download into a folder only root can open, check, apply.
D=$(mktemp -d /Library/.Batcave-download.XXXXXX)
trap 'rm -rf "$D"' EXIT
get() { curl -q -fsSL --proto "$PROTO" --proto-redir '=https' --max-time 900 -o "$2" "$1"; }
get "$RELEASES/latest/download/manifest.json" "$D/manifest.json" || fail "Could not reach $RELEASES."
V=$(plutil -extract version raw -o - "$D/manifest.json" 2>/dev/null || true)
[[ "$V" =~ ^[0-9]+\.[0-9]+\.[0-9]+$ ]] || fail "The newest release has no proper version."
get "$RELEASES/download/v$V/batcave-$V.tar.gz" "$D/batcave-$V.tar.gz" || fail "Could not download Batcave $V."
[ "$(shasum -a 256 "$D/batcave-$V.tar.gz" | awk '{print $1}')" = "$(plutil -extract sha256 raw -o - "$D/manifest.json")" ] || fail "The download does not match its manifest. Nothing was installed."
mkdir "$D/x"; tar -xzf "$D/batcave-$V.tar.gz" -C "$D/x" --no-same-owner setup/apply.sh
echo "  Batcave $V downloaded from GitHub; it matches its checksum."
/bin/bash "$D/x/setup/apply.sh" --release "$D" ${INST:+--instance "$INST"}
ROOT
/usr/bin/sudo /bin/bash -c "$ROOT" batcave-setup "$INST" </dev/null || stop "Setup stopped. Its last line above says why."

APP=/Library/Batcave${INST:+-$INST}
SOCK=/Library/Batcave${INST:+-$INST}-run/gateway.sock
# Your agents: the skill that explains Batcave, and what makes them use it by themselves (a note in front of every
# Claude Code and Codex chat, and a check in Claude Code). Only where Claude Code or Codex lives, never over a skill
# you wrote yourself. batcave nudges off takes the note and the check out again.
if [ -z "$INST" ]; then
  for base in "$HOME/.claude/skills" "$HOME/.codex/skills"; do
    [ -d "$(dirname "$base")" ] || continue
    d=$base/batcave
    if [ -e "$d" ] && [ ! -e "$d/.from-batcave" ]; then say "Skipped the agents' skill in $d: one is already there."; continue; fi
    mkdir -p "$d" && cp "$APP/skill/SKILL.md" "$d/SKILL.md" && : > "$d/.from-batcave"
  done
  # (An installer newer than the release it installs finds no such file, and skips this.)
  if [ -f "$APP/cli/agents.mjs" ]; then BATCAVE_APP="$APP" "$APP/node" "$APP/cli/agents.mjs" sync </dev/null || true; fi
fi

# The welcome, and the offer to bring in your Chrome passwords. Only when someone is watching.
if [ -t 1 ] && { : </dev/tty; } 2>/dev/null; then
  BATCAVE_APP="$APP" BATCAVE_SOCK="$SOCK" "$APP/node" "$APP/cli/setup.mjs" welcome </dev/tty || stty sane </dev/tty 2>/dev/null || true
else
  BATCAVE_APP="$APP" BATCAVE_SOCK="$SOCK" "$APP/node" "$APP/cli/setup.mjs" welcome </dev/null || true
fi
