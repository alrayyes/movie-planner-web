#!/usr/bin/env bash
# CI's end-to-end run. The suite runs a second time only when its web server
# died: wrangler/workerd has crashed under runner load, which fails every test
# still queued (#501, #526). A failing or flaky test is never rerun (#1143).
set -uo pipefail

log=$(mktemp)
trap 'rm -f "$log"' EXIT

bun run test:e2e "$@" 2>&1 | tee "$log"
status=${PIPESTATUS[0]}
[ "$status" -eq 0 ] && exit 0

dead='net::ERR_CONNECTION_REFUSED at http://localhost:4321|ECONNREFUSED (127\.0\.0\.1|::1):4321'
grep -qE "$dead" "$log" || exit "$status"

echo "the web server stopped answering: running e2e once more"
bun run test:e2e "$@"
