#!/usr/bin/env bash
# Fetches Vale's style packages, and again whenever the pins in .vale.ini change.
#
# Vale ships no opinions of its own; the styles it checks against are downloaded
# rather than committed. A checkout that only fetched the missing ones kept its
# first releases for good, and disagreed with CI after a pin moved.
set -euo pipefail

cd "$(dirname "$0")/.."

packages=$(grep -E '^[[:space:]]*Packages[[:space:]]*[=:]' .vale.ini)
# The Packages line the downloaded styles came from.
stamp=styles/.vale-packages

if [ -d styles/Google ] && [ -d styles/proselint ] &&
  [ -f "$stamp" ] && [ "$(cat "$stamp")" = "$packages" ]; then
  exit 0
fi

echo "Fetching Vale's style packages"
# The download host answers badly now and then, so this tries four times,
# waiting longer each time.
delay=2
for attempt in 1 2 3 4; do
  # Cleared first, so a rule the new release dropped doesn't linger and a failed
  # fetch can't leave the old release behind looking current.
  rm -rf styles/Google styles/proselint "$stamp"
  if vale sync && [ -d styles/Google ] && [ -d styles/proselint ]; then
    printf '%s\n' "$packages" >"$stamp"
    exit 0
  fi
  [ "$attempt" -lt 4 ] || break
  echo "vale sync failed (attempt $attempt of 4), retrying in ${delay}s" >&2
  sleep "$delay"
  delay=$((delay * 2))
done

rm -rf styles/Google styles/proselint
echo "vale sync failed 4 times: the Google and proselint style packages couldn't be fetched, so nothing was linted. Check the network and run this again." >&2
exit 1
