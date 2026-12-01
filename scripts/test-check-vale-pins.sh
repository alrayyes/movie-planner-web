#!/usr/bin/env bash
# Cases for check-vale-pins.sh.
set -euo pipefail

cd "$(dirname "$0")/.."
tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT

pinned=https://github.com/errata-ai/Google/releases/download/v0.7.2/Google.zip
latest=https://github.com/errata-ai/Google/releases/latest/download/Google.zip
failed=0

# $1: expected exit status, $2: contents of the ini file
expect() {
  local got=0
  printf '%s\n' "$2" >"$tmp/vale.ini"
  ./scripts/check-vale-pins.sh "$tmp/vale.ini" 2>/dev/null || got=$?
  if [ "$got" -ne "$1" ]; then
    echo "FAIL: want exit $1, got $got for: $2"
    failed=1
  fi
}

expect 0 "Packages = $pinned"
expect 1 "Packages = Google"
expect 1 "Packages = $pinned, proselint"
expect 1 "Packages = $latest"
expect 1 "StylesPath = styles"
# Vale honours a later line in either form, so a second one hides what it fetches.
expect 1 "Packages = $pinned"$'\n'"  Packages = proselint"
expect 1 "Packages = $pinned"$'\n'"Packages : proselint"

# The repository's own config.
./scripts/check-vale-pins.sh || failed=1

exit "$failed"
