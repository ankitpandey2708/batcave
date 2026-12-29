#!/bin/bash
# Every check that needs no administrator, now in tools/test.mjs (one runner for a Mac and Windows): on a Mac it builds
# batcavekey and chrome-setup, then runs each suite with its own folder, ports and home, as many at the same time as half
# this Mac's cores (AT_ONCE), and prints one line per suite and the log of any that failed.
# Uses Node from NODE (default: node on PATH; the release pins Node 26). Arguments go to test/run.mjs (e.g. --bot-check).
set -euo pipefail
cd "$(dirname "$0")/.."
exec "${NODE:-node}" tools/test.mjs -- "$@"
