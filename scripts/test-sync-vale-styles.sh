#!/usr/bin/env bash
# Cases for sync-vale-styles.sh, with a fake vale so none of them needs a network.
set -euo pipefail

cd "$(dirname "$0")/.."
tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT
mkdir -p "$tmp/scripts" "$tmp/bin"
cp scripts/sync-vale-styles.sh "$tmp/scripts/"

# Records each call, and fetches what a real `vale sync` would unless told to
# fail. FAKE_VALE_FAILS_UNTIL: calls up to this number fail, each leaving one
# package behind. FAKE_VALE_SHORT: exit 0 without the second package.
cat >"$tmp/bin/vale" <<'FAKE'
#!/usr/bin/env bash
echo "$*" >>calls
mkdir -p styles/Google
[ "$(wc -l <calls)" -gt "${FAKE_VALE_FAILS_UNTIL:-0}" ] || exit 1
[ -n "${FAKE_VALE_SHORT:-}" ] || mkdir -p styles/proselint
sed -n 's/^Packages = //p' .vale.ini >styles/Google/release
FAKE
# Records each wait instead of waiting.
cat >"$tmp/bin/sleep" <<'FAKE'
#!/usr/bin/env bash
echo "$1" >>sleeps
FAKE
chmod +x "$tmp/bin/vale" "$tmp/bin/sleep"

failed=0

pin() { printf 'StylesPath = styles\nPackages = %s\n' "$1" >"$tmp/.vale.ini"; }

sync_styles() { PATH="$tmp/bin:$PATH" "$tmp/scripts/sync-vale-styles.sh" >/dev/null 2>"$tmp/errors"; }

# $1: what is being checked, $2 onwards: a command that has to succeed
expect() {
  local name=$1
  shift
  if ! "$@"; then
    echo "FAIL: $name"
    failed=1
  fi
}

# $1: what is being checked, $2: expected number of `vale sync` calls so far
expect_calls() {
  local got=0
  [ ! -f "$tmp/calls" ] || got=$(wc -l <"$tmp/calls")
  if [ "$got" -ne "$2" ]; then
    echo "FAIL: $1: want $2 calls to vale, got $got"
    failed=1
  fi
}

pin one
sync_styles
expect_calls "a fresh checkout fetches" 1

sync_styles
expect_calls "matching styles need no network" 1

pin two
touch "$tmp/styles/Google/dropped-upstream.yml"
sync_styles
expect_calls "a changed pin fetches again" 2
if [ -e "$tmp/styles/Google/dropped-upstream.yml" ]; then
  echo "FAIL: a file from the old release survived"
  failed=1
fi

rm "$tmp/styles/.vale-packages"
sync_styles
expect_calls "styles of unknown release are fetched again" 3

rm -r "$tmp/styles/proselint"
sync_styles
expect_calls "a missing style is fetched again" 4

pin three
rm -f "$tmp/sleeps"
expect "two failures then a success exits 0" env FAKE_VALE_FAILS_UNTIL=6 PATH="$tmp/bin:$PATH" "$tmp/scripts/sync-vale-styles.sh" >/dev/null 2>&1
expect_calls "a failed fetch is retried until it works" 7
expect "waiting longer each time" [ "$(tr '\n' ' ' <"$tmp/sleeps")" = "2 4 " ]
expect "and the stamp is written" [ -f "$tmp/styles/.vale-packages" ]

pin four
rm -f "$tmp/sleeps"
if FAKE_VALE_FAILS_UNTIL=99 sync_styles; then
  echo "FAIL: a fetch that kept failing exited 0"
  failed=1
fi
expect_calls "it gives up after four tries" 11
expect "after waits of 2, 4 and 8 seconds" [ "$(tr '\n' ' ' <"$tmp/sleeps")" = "2 4 8 " ]
expect "saying what failed" grep -q "style packages couldn't be fetched" "$tmp/errors"
expect "leaving no half-fetched style" [ ! -e "$tmp/styles/Google" ]
expect "and no stamp" [ ! -e "$tmp/styles/.vale-packages" ]

sync_styles
expect_calls "the next run fetches again" 12

pin five
if FAKE_VALE_SHORT=1 sync_styles; then
  echo "FAIL: a fetch that left a package out exited 0"
  failed=1
fi
expect "a missing package leaves no stamp" [ ! -e "$tmp/styles/.vale-packages" ]

exit "$failed"
