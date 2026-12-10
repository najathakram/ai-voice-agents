# Report: P06, P23, P05

## P06 done
Cause: `pause` (a per-render function) was used in the reduced-motion effect but missing from its deps.
Fix: `pause` is now `useCallback(..., [sticky])`, defined above the effect, which lists `pause`. `sticky` was already a dep, so the effect re-runs exactly when it did before; behaviour unchanged. No eslint-disable.
Proof: lint 0 warnings/0 errors; typecheck clean; unit 27 files / 335 tests pass.
File: src/components/today/queue-toast.tsx

## P23 done
Added `actions/cache@55cc8345863c7cc4c66a329aec7e433d2d1c52a9 # v6.1.0` (SHA from `gh api repos/actions/cache/git/ref/tags/v6.1.0`: lightweight tag, object type commit; v6.1.0 is the latest release). Path `~/.cache/ms-playwright`, key `playwright-${{ runner.os }}-${{ hashFiles('pnpm-lock.yaml') }}`. Miss: `playwright install --with-deps chromium`; hit: `playwright install-deps chromium`. Only the e2e job changed (+10 lines). YAML parses (js-yaml 4.3.3).
File: .github/workflows/ci.yml

## P05 SKIPPED (rule would raise the limit)
Slowest single test, both runs: screenshots.spec.ts:71 "capture customers at target widths" 32.8 s (run 48626876244) and 33.7 s (48624877905). Next: screenshots.spec.ts:13 22.1/22.4 s; customers-bugs1.spec.ts:162 19.3-19.5 s (it waits 9.5 s on purpose). Everything else is below that. Suites: 104 desktop / 96 mobile passed, no retries seen.
4x slowest = 135 s > current 90 s, so the brief's rule raises the timeout, against the task's intent. I left `timeout: 90_000`, `expect.timeout: 10_000` and the comment unchanged. Decision for lead: keep 90 s (2.7x), or 4x the typical slow test (~20 s -> 80 s) and give the two screenshot specs `test.slow()`.
Other limits: vitest.config.ts has `testTimeout: 30_000` (the floor, not 90 s); no other 90 s test limits (the 90_000 hits in tests/ are data values). Not changed.
