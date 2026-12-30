#!/bin/bash
# Builds a Batcave release and publishes it. Installs take it from GitHub, checked against the checksum in its manifest
# (Batcave trusts the GitHub account that publishes it).
#   tools/release.sh 0.1.0 --notes "what changed"     the real thing: uploaded to GitHub Releases from a clean, pushed main. The
#                                                     notes also go into the manifest, and `batcave update`
#                                                     shows them as "What's new": plain words, for the people who use it.
#                                                     Normally GitHub runs this by itself: raise VERSION in a commit whose
#                                                     message says what's new, push to main (test.yml's release job)
#   tools/release.sh 0.0.1 --test --out <dir>         a test release, written to <dir>
#                                                     laid out like GitHub (<dir>/latest/download, <dir>/download/v…)
set -euo pipefail
cd "$(dirname "$0")/.."
fail() { echo "release: $*" >&2; exit 1; }
V=${1:-}; [ $# -gt 0 ] && shift
[[ "$V" =~ ^[0-9]+\.[0-9]+\.[0-9]+$ ]] || fail "usage: tools/release.sh <x.y.z> [--notes text | --test --out <dir>]"
OUT='' TEST='' NOTES='' BROKEN=''
while [ $# -gt 0 ]; do
  case "$1" in
    --test) TEST=1; shift ;;
    --out) OUT=$2; shift 2 ;;
    --notes) NOTES=$2; shift 2 ;;
    --broken) BROKEN=1; shift ;;
    *) fail "unknown option $1" ;;
  esac
done
. tools/node.pin
if [ -z "$TEST" ]; then
  [ -z "$(git status --porcelain)" ] || fail "commit everything first"
  [ "$(git rev-parse --abbrev-ref HEAD)" = main ] || fail "release from main"
  # This commit must be on GitHub's main; commits after it may only change notes (*.md), which no test run looks at, so a
  # checklist push while the tests run doesn't hold the release back (it did for 0.1.7, 30 Dec).
  git fetch -q origin main && git merge-base --is-ancestor HEAD origin/main || fail "this commit is not on GitHub's main"
  [ -z "$(git diff --name-only HEAD origin/main | grep -v '\.md$')" ] || fail "main has newer code than this commit: release that instead"
  [ -n "$NOTES" ] || fail "give --notes"
else
  [ -n "$OUT" ] || fail "--test needs --out"
fi

B=$(mktemp -d "${TMPDIR:-/tmp}/batcave-release.XXXXXX")
# A real release is built from the commit that is on GitHub (git archive), never from loose files in the folder.
# Tests build from the folder as it is.
SRC=$B/src; mkdir -p "$SRC"
if [ -z "$TEST" ]; then COMMIT=$(git rev-parse HEAD); git archive "$COMMIT" | tar -x -C "$SRC"
else COMMIT=test; cp -R gateway cli setup skill addon tools LICENSE "$SRC/"; fi
mkdir -p "$B/pkg/gateway" "$B/pkg/cli" "$B/pkg/setup" "$B/pkg/skill"
# Built for Apple silicon whatever Mac builds it (GitHub's Intel Macs are the ones free): Batcave needs Apple silicon.
MAC_TARGET=arm64-apple-macos26.0
swiftc -O -target "$MAC_TARGET" "$SRC/gateway/batcavekey.swift" -o "$B/pkg/gateway/batcavekey"
swiftc -O -target "$MAC_TARGET" "$SRC/cli/chrome-setup.swift" -o "$B/pkg/cli/chrome-setup"
cp "$SRC"/gateway/*.mjs "$SRC"/gateway/*.json "$B/pkg/gateway/"; cp "$SRC"/cli/*.mjs "$B/pkg/cli/"
cp "$SRC/setup/apply.sh" "$SRC/setup/batcave-root.sh" "$SRC"/setup/*.mjs "$B/pkg/setup/"; cp "$SRC/skill/SKILL.md" "$B/pkg/skill/"
cp -R "$SRC/setup/win" "$B/pkg/setup/win"   # Windows: the service host, compiled at install by Windows' own C# compiler
cp "$SRC/LICENSE" "$B/pkg/"; cp -R "$SRC/addon" "$B/pkg/addon"
sed -i '' "s/\"version\": \"[0-9.]*\"/\"version\": \"$V\"/" "$B/pkg/addon/manifest.json"   # so a Chrome that has it loaded starts the new one
# Tests only: a release whose gateway can't start, to prove an update that fails is rolled back.
[ -n "$TEST" ] && [ -n "$BROKEN" ] && echo "throw new Error('broken on purpose (test release)');" >> "$B/pkg/gateway/server.mjs"
printf '%s\n' "$V" > "$B/pkg/VERSION"
T=batcave-$V.tar.gz
# The seal Apple silicon wants before it runs a program (made here, as Bruce's helper is), then checked: Apple silicon only, sealed.
for h in gateway/batcavekey cli/chrome-setup; do
  codesign --force --sign - "$B/pkg/$h" || fail "could not seal $h"
  [ "$(lipo -archs "$B/pkg/$h")" = arm64 ] && codesign --verify "$B/pkg/$h" || fail "$h is not a sealed Apple silicon program"
done
COPYFILE_DISABLE=1 tar --no-mac-metadata --uid 0 --gid 0 -czf "$B/$T" -C "$B/pkg" gateway cli setup skill addon LICENSE VERSION
SHA=$(shasum -a 256 "$B/$T" | awk '{print $1}')
[[ "${NODE_SIZE:-0}" =~ ^[0-9]+$ ]] || fail "NODE_SIZE in tools/node.pin is not a number"
# Windows reads node_win (by processor) and chrome_win; a Mac reads node and min_chrome. Each ignores the other's.
NW="https://nodejs.org/dist/$NODE_VERSION/node-$NODE_VERSION-win"
CW="https://storage.googleapis.com/chrome-for-testing-public/$CHROME_WIN_VERSION/win64/chrome-win64.zip"
printf '{"name":"batcave","version":"%s","commit":"%s","tarball":"%s","sha256":"%s","min_chrome":"%s","node":{"version":"%s","url":"https://nodejs.org/dist/%s/node-%s-darwin-arm64.tar.gz","sha256":"%s","size":%s},"node_win":{"x64":{"version":"%s","url":"%s-x64.zip","sha256":"%s","size":%s},"arm64":{"version":"%s","url":"%s-arm64.zip","sha256":"%s","size":%s}},"chrome_win":{"version":"%s","url":"%s","sha256":"%s","size":%s}}\n' \
  "$V" "$COMMIT" "$T" "$SHA" "$CHROME_MIN" "$NODE_VERSION" "$NODE_VERSION" "$NODE_VERSION" "$NODE_SHA256" "${NODE_SIZE:-0}" \
  "$NODE_VERSION" "$NW" "$NODE_WIN_X64_SHA256" "$NODE_WIN_X64_SIZE" "$NODE_VERSION" "$NW" "$NODE_WIN_ARM64_SHA256" "$NODE_WIN_ARM64_SIZE" \
  "$CHROME_WIN_VERSION" "$CW" "$CHROME_WIN_SHA256" "$CHROME_WIN_SIZE" > "$B/manifest.json"
# What is new, in the manifest too: `batcave update` shows it after the update (cli/update.mjs). plutil writes
# the words in as proper JSON, whatever is in them. Everything that reads the manifest takes single fields by name
# (plutil in batcave-root.sh, apply.sh and install.sh), so one more field changes nothing for an older install.
if [ -n "$NOTES" ]; then plutil -insert notes -string "$NOTES" "$B/manifest.json" || fail "could not put the notes into the manifest"; fi
[ "$(plutil -extract version raw -o - "$B/manifest.json")" = "$V" ] && [ "$(plutil -extract sha256 raw -o - "$B/manifest.json")" = "$SHA" ] || fail "the manifest does not read back"

if [ -n "$TEST" ]; then
  mkdir -p "$OUT/latest/download" "$OUT/download/v$V"
  cp "$B/$T" "$B/manifest.json" "$OUT/download/v$V/"
  cp "$B/manifest.json" "$OUT/latest/download/"
  echo "test release $V in $OUT"
else
  gh release create "v$V" "$B/$T" "$B/manifest.json" \
    --repo ankitpandey2708/batcave --title "Batcave $V" --notes "$NOTES" --target main
  echo "released $V"
  # The repo's one-line description on GitHub is the README's opening line, so it keeps up as features are added:
  # change that line in the same pull request as the feature, and each release copies it across.
  LINE=$(awk 'NR>1 && NF {print; exit}' README.md); ABOUT="$LINE"
  if [[ -z "$LINE" || "$LINE" =~ ^[[:space:]]*[\[\!\<\#\`\|\>] ]]; then
    echo "release: the README's opening line is not a plain sentence, so the GitHub description was left as it is" >&2
  else
    gh api -X PATCH repos/ankitpandey2708/batcave -f description="$ABOUT" >/dev/null \
      && echo "GitHub description: $ABOUT" || echo "release: could not set the GitHub description; set it to: $ABOUT" >&2
  fi
fi
rm -rf "$B"
