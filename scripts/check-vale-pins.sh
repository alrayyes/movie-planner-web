#!/usr/bin/env bash
# Fails when .vale.ini names a style package without a version. A bare name makes
# `vale sync` fetch the latest release, so an upstream release can turn CI red on
# an unchanged tree.
set -euo pipefail

ini=${1:-$(dirname "$0")/../.vale.ini}
# Vale also reads an indented line and the "Packages :" form, and the last wins.
if [ "$(grep -cE '^[[:space:]]*Packages[[:space:]]*[=:]' "$ini")" -gt 1 ]; then
  echo "$ini: more than one Packages line" >&2
  exit 1
fi

packages=$(sed -n 's/^Packages[[:space:]]*=[[:space:]]*//p' "$ini" | tr ',' ' ')

if [ -z "$packages" ]; then
  echo "$ini: no Packages line to check" >&2
  exit 1
fi

status=0
for package in $packages; do
  if ! [[ $package =~ ^https://.+/releases/download/v?[0-9]+\.[0-9]+\.[0-9]+/[^/]+\.zip$ ]]; then
    echo "$ini: '$package' is not pinned to a versioned release URL" >&2
    status=1
  fi
done
exit "$status"
