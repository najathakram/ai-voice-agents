#!/usr/bin/env bash
# TEMPORARY (Q118), reverted next. Runs the three cases 100 times, then breaks each protection ON PURPOSE.
set -uo pipefail
db=$(docker ps --filter publish=54322 --format '{{.Names}}')
apply() { docker exec -i "$db" psql -U postgres -q -v ON_ERROR_STOP=1 < "scripts/q118-tmp/$1.sql" || exit 1; }
run() { pnpm exec vitest run --project integration tests/integration/scheduling-concurrency.test.ts -t "$1"; }
fail=0
echo "=== Q118 STRESS: (vi), (vii), (xi), 100 runs each"
STRESS=100 run '\((vi|vii|xi)\)' || { echo "=== Q118 STRESS FAILED"; fail=1; }
for m in vii xi vi; do
  echo "=== Q118 BREAK $m ON PURPOSE"
  apply "$m-break"
  if run "\\($m\\)"; then echo "=== Q118 $m: NOT CAUGHT"; fail=1; else echo "=== Q118 $m: the case failed, as it must"; fi
  apply "$m-restore"
done
echo "=== Q118 restored, the three cases once more"
run '\((vi|vii|xi)\)' || fail=1
exit $fail
