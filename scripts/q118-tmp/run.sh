#!/usr/bin/env bash
# TEMPORARY (Q118), reverted next. Runs case (xi) 200 times, then breaks its protection ON PURPOSE.
set -uo pipefail
db=$(docker ps --filter publish=54322 --format '{{.Names}}')
apply() { docker exec -i "$db" psql -U postgres -q -v ON_ERROR_STOP=1 < "scripts/q118-tmp/$1.sql" || exit 1; }
run() { pnpm exec vitest run --project integration tests/integration/scheduling-concurrency.test.ts -t '\(xi\)'; }
fail=0
echo "=== Q118 STRESS: (xi), 200 runs"
STRESS=200 run || { echo "=== Q118 STRESS FAILED"; fail=1; }
echo "=== Q118 BREAK xi ON PURPOSE"
apply xi-break
if run; then echo "=== Q118 xi: NOT CAUGHT"; fail=1; else echo "=== Q118 xi: the case failed, as it must"; fi
apply xi-restore
echo "=== Q118 restored, once more"
run || fail=1
exit $fail
