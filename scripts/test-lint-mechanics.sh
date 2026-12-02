#!/usr/bin/env bash
# lint-mechanics.sh checks the whole tree when run bare (CI), and only the
# Markdown it is given when the pre-push hook passes the pushed files, so a push
# that changed one document doesn't start a JVM over all of them. A fake
# ltex-cli-plus records what it was handed, and a fake docker stands in for the
# image runs. The hook's glob is checked statically.
set -euo pipefail

# A hook run from a linked worktree exports GIT_DIR, and git obeys it over the
# directory it is told to work in, so the git commands below would hit the real
# repository.
for var in $(git rev-parse --local-env-vars); do unset "$var"; done

root=$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)
tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT

failed=0
fail() {
  echo "FAIL: $1"
  failed=1
}

# Where the script reads the image it runs under docker.
pin=.github/ltex/Dockerfile

mkdir -p "$tmp/home" "$tmp/repo/scripts" "$tmp/repo/.claude" "$tmp/repo/$(dirname "$pin")"
cp "${SCRIPT:-$root/scripts/lint-mechanics.sh}" "$tmp/repo/scripts/lint-mechanics.sh"
cp "$root/$pin" "$tmp/repo/$pin"

# Shim directories stand in for PATH, so a docker or an ltex-cli-plus on this
# machine is never picked up: the tools the script calls, a fake ltex-cli-plus
# and a fake docker.
mkdir -p "$tmp/tools" "$tmp/tool" "$tmp/docker"
for t in bash dirname git grep id; do
  ln -s "$(command -v "$t")" "$tmp/tools/$t"
done
cat >"$tmp/tool/ltex-cli-plus" <<FAKE
#!/usr/bin/env bash
printf '%s\n' "\$@" | grep -v '^--' >"$tmp/seen"
FAKE
chmod +x "$tmp/tool/ltex-cli-plus"

cd "$tmp/repo"
git init -q
echo '{}' >.ltex.json
for f in README.md docs.md CHANGELOG.md .claude/y.md; do
  mkdir -p "$(dirname "$f")"
  echo hi >"$f"
done
echo hi >docs.md.bak
git add -A

# run [args…]: what the fake ltex saw, space-joined and sorted.
run() {
  rm -f "$tmp/seen"
  set +e
  HOME="$tmp/home" PATH="$tmp/tool:$tmp/tools" scripts/lint-mechanics.sh "$@" >/dev/null 2>&1
  echo "$?" >"$tmp/status"
  set -e
  if [ -f "$tmp/seen" ]; then LC_ALL=C sort "$tmp/seen" | tr '\n' ' '; else echo none; fi
}

all="README.md docs.md "
[ "$(run)" = "$all" ] || fail "bare run is not the whole tree minus exclusions: $(run)"
[ "$(run docs.md)" = "docs.md " ] || fail "a pushed file is not the only one checked: $(run docs.md)"
[ "$(run docs.md src/main.go)" = "docs.md " ] || fail "a non-Markdown file reached ltex: $(run docs.md src/main.go)"
[ "$(run CHANGELOG.md .claude/y.md)" = "none" ] || fail "excluded files were checked"
[ "$(run README.md docs.md)" = "README.md docs.md " ] || fail "only one of two pushed files was checked: $(run README.md docs.md)"
[ "$(run docs.md.bak)" = "none" ] || fail "a file that merely contains a Markdown name was checked"
run CHANGELOG.md >/dev/null
[ "$(cat "$tmp/status")" = 0 ] || fail "a push with no prose must exit 0"
[ "$(run README.md .ltex.json)" = "$all" ] || fail "Markdown plus .ltex.json did not check the whole tree: $(run README.md .ltex.json)"
[ "$(run docs.md scripts/lint-mechanics.sh)" = "$all" ] || fail "Markdown plus the script did not check the whole tree"
[ "$(run .ltex.json)" = "$all" ] || fail "a config-only push did not check the whole tree: $(run .ltex.json)"
[ "$(run scripts/lint-mechanics.sh)" = "$all" ] || fail "a script-only push did not check the whole tree"

[ "$(run "$pin")" = "README.md docs.md " ] || fail "a pin-only push did not check the whole tree: $(run "$pin")"

# Without ltex-cli-plus on PATH the pinned image runs, under docker.
cat >"$tmp/docker/docker" <<FAKE
#!/usr/bin/env bash
printf '%s\n' "\$*" >>"$tmp/docker.log"
[ "\$1" != image ] || exit "\${NO_IMAGE:-0}"
[ "\$1" != pull ] || exit "\${NO_PULL:-0}"
FAKE
chmod +x "$tmp/docker/docker"

# bare [dir…]: runs the script with only those shims and the tools on PATH, and
# prints its status.
bare() {
  : >"$tmp/docker.log"
  if HOME="$tmp/home" PATH="$(printf '%s:' "$@")$tmp/tools" scripts/lint-mechanics.sh >"$tmp/log" 2>&1; then
    echo 0
  else
    echo "$?"
  fi
}

image=$(grep -oE -m 1 'ghcr\.io/alrayyes/ltex-cli-plus:[^[:space:]]+@sha256:[0-9a-f]{64}' "$pin") || true
[ -n "$image" ] || fail "$pin pins no ltex-cli-plus image by tag and digest"
[ "$(bare "$tmp/docker")" = 0 ] || fail "the image run failed: $(cat "$tmp/log")"
grep -Fq -- "run --rm --user $(id -u):$(id -g) -v $tmp/repo:/work:ro -w /work --entrypoint /usr/local/bin/ltex-cli-plus $image --client-configuration=.ltex.json README.md docs.md" "$tmp/docker.log" ||
  fail "the pinned image was not run over the tree: $(cat "$tmp/docker.log")"
! grep -q '^pull' "$tmp/docker.log" || fail "an image already here was pulled again"
[ "$(NO_IMAGE=1 bare "$tmp/docker")" = 0 ] || fail "a missing image was not pulled: $(cat "$tmp/log")"
grep -Fxq "pull $image" "$tmp/docker.log" || fail "the pinned image was not the one pulled"
[ "$(NO_IMAGE=1 NO_PULL=1 bare "$tmp/docker")" != 0 ] || fail "a failed pull passed"
grep -Fq "could not pull $image" "$tmp/log" || fail "a failed pull is not named: $(cat "$tmp/log")"
! grep -Fq 'ltex found' "$tmp/log" || fail "a failed pull is reported as a prose failure"
! grep -q '^run' "$tmp/docker.log" || fail "ltex ran without its image"
[ "$(bare)" != 0 ] || fail "passed with neither docker nor ltex-cli-plus"
grep -Fq 'needs docker, or ltex-cli-plus on PATH' "$tmp/log" || fail "the missing tool is not named: $(cat "$tmp/log")"
: >"$pin"
[ "$(bare "$tmp/docker")" != 0 ] || fail "passed with no image pinned"
grep -Fq "no ltex-cli-plus image in $pin" "$tmp/log" || fail "the missing pin is not named: $(cat "$tmp/log")"
cp "$root/$pin" "$pin"

cd "$root"
job=$(awk '/^    - name: mechanics$/{p=1;print;next} /^    - (name|run):/{p=0} p' lefthook.yml)
grep -q 'glob:' <<<"$job" || fail "the mechanics hook has no glob, so every push starts a JVM"
grep -Fq '{push_files}' <<<"$job" || fail "the mechanics hook does not pass the pushed files"
grep -Fq '.ltex.json' <<<"$job" || fail "the mechanics hook ignores a change to .ltex.json"
grep -Fq 'lint-mechanics.sh' <<<"$job" || fail "the mechanics hook does not run lint-mechanics.sh"
grep -Fq "$pin" <<<"$job" || fail "the mechanics hook ignores a change to the image pin"

# A hook's environment points git at the repository being pushed. These cases
# may not touch it: here a throwaway one stands in.
if [ -z "${LINT_TEST_IN_HOOK:-}" ]; then
  decoy="$tmp/decoy"
  git init -q "$decoy"
  echo kept >"$decoy/kept"
  git -C "$decoy" add kept
  git -C "$decoy" -c user.name=t -c user.email=t@example.invalid -c commit.gpgsign=false commit -qm kept
  snapshot() {
    cat "$decoy/.git/config"
    git -C "$decoy" for-each-ref
    git -C "$decoy" ls-files --stage
  }
  before=$(snapshot)
  LINT_TEST_IN_HOOK=1 GIT_DIR="$decoy/.git" "$root/scripts/test-lint-mechanics.sh" >/dev/null 2>&1 || fail "the cases fail under a hook's GIT_DIR"
  [ "$(snapshot)" = "$before" ] || fail "the cases changed the repository a hook's GIT_DIR names"
fi

exit "$failed"
