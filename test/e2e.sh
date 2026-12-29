#!/bin/bash
# End to end: the real installer, then the installed product, on a second test copy of Batcave (batcave-t: its own
# account, folders and daemons) that never touches a real batcave.
# Two Mac password / Touch ID prompts: the checks that need administrator, then the installer inside them.
#   test/e2e.sh
set -euo pipefail
cd "$(dirname "$0")/.."
W=$(mktemp -d "${TMPDIR:-/tmp}/batcave-e2e.XXXXXX")
for v in 0.0.1 0.0.2 0.0.6; do tools/release.sh "$v" --test --out "$W/rel" >/dev/null; done
tools/release.sh 0.0.3 --test --out "$W/rel" --broken >/dev/null
cp "$W/rel/download/v0.0.1/manifest.json" "$W/rel/latest/download/"   # the installer gets 0.0.1
mkdir "$W/tampered"; cp "$W/rel/download/v0.0.6/manifest.json" "$W/tampered/"
sed -i '' "s/\"sha256\":\"[0-9a-f]*\"/\"sha256\":\"$(printf '0%.0s' {1..64})\"/" "$W/tampered/manifest.json"   # the first sha256 is the tarball's: 0.0.6's no longer matches
echo "== as administrator (one Mac password or Touch ID; the installer inside asks once more)"
rc=0; /usr/bin/sudo /bin/bash test/e2e-root.sh "$W" "$PWD" || rc=$?
rm -rf "$W" "$HOME/.config/batcave/seen-version"
exit $rc
