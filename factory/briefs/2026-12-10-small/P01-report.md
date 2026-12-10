# P01 report: cost of the 2026-12-09 build-all run

Status: done, with the deviations below.

## Where the data was
- Run folder: `C:\ClaudeCode\ai-voice-agents\.claude\pipeline\2026-12-09-build-all` (startedAt.txt 2026-12-09T16:28:48Z; no result.json, no RESUME.md).
- Transcript: session 634065c4-b7ed-4889-8be3-f3e628b6d141 under `~\.claude\projects\c--ClaudeCode\` (one folder above the project, so default project lookup fails). It is the lead session of the run and also holds the next day's work and the earlier today-queue run. I windowed it: 2026-12-09T16:28:48Z to 2026-12-10T00:00:00Z (today-queue ended 16:24:55Z, so no overlap). The task brief said 634065c4 was the next day's lead session; the transcript shows it began 2026-12-09 08:45Z, so the window was needed. 02f2f94f (the second session on 12-10) is not part of this run.

## Commands run
1. `closeout.mjs <runDir> --project C:/ClaudeCode/ai-voice-agents --session 634065c4... --light --dry` (dry only). It could not find the transcript and would have written result.json, session-usage.json and a handoff card into the project, so I did not run it for real.
2. `session-usage.mjs 634065c4... --project C:/ClaudeCode --all --since 2026-12-09T16:28:48Z --until 2026-12-10T00:00:00Z --json`
3. `PIPELINE_LEDGER_USAGE_SCRIPT=<scratchpad>/usage-wrap.mjs pipeline-ledger.mjs append-manual --run 2026-12-09-build-all --approach dev-pipeline --session 634065c4... --project C:/ClaudeCode/ai-voice-agents --since 2026-12-09T16:28:48Z --until 2026-12-10T00:00:00Z`. The wrapper only swaps in `--project C:\ClaudeCode` (same trick the today-queue row needed).
4. A one-line node patch of that ledger row (see below).

## Measured totals (window above)
Parts are rounded; totals come from unrounded figures.
Lead session (398 messages, active 2:08:21, cache hit 97.4 percent before windowing; 7,700,538 ms active):
- claude-fable-5-2: 24,993,593 tokens, output 124,406, $28.40
- claude-opus-5-5: 17,099,348 tokens, output 61,883, $8.15
- lead total: $36.56

Subagents (`--agents`, 53 agents, 331,093,149 tokens, output 1,723,498):
- claude-sonnet-5-5: 47 general-purpose ($86.20) + repo-auditor ($2.60) = $88.80
- claude-opus-5-5: general-purpose ($9.49), security-reviewer ($0.73), intent:vigil ($1.71), intent:ember ($2.70) = $14.64
- subagent total: $103.44

Run total: $140.00. The tool's price table is dated 2026-06-24.

## Ledger
Row `run: 2026-12-09-build-all` in `C:\ClaudeCode\ai-voice-agents\.claude\pipeline\cost-ledger.jsonl` (telemetry "true", mode "manual", approach "dev-pipeline", sessionId 634065c4...). First checked: no earlier build-all row existed. `append-manual` only counts the lead session ($36.56), so I set `trueCostUsd` to 140.00 (lead plus subagents, both measured) and kept the split in a new field `costBreakdownUsd` {lead 36.56, subagents 103.44, subagentCount 53, note}. quality fields (findings, files, lines) are null: not measurable from the transcript.

## RUN-LOG entry (appended to `~\.claude\skills\dev-pipeline\references\RUN-LOG.md`; backup `RUN-LOG.md.bak-2026-12-10`)
Checked first: no entry for build-all existed (only today-queue).

> ## 2026-12-09 · ai-voice-agents · build-all (product build S1-S4 on feat/product-build; hand-run, 53 subagents: Sonnet builders, Opus reviews) · $140.00 (lead $36.56 + subagents $103.44) · 2:08 lead active · window 16:28Z to 24:00Z
> - Caught (real): independent reviews, not the builders' own tests. Customers: C1-C5 plus one more overwrite path the lead found; Today batch 1 review FAIL fixed in b04e9bd; S2 scheduling failed four reviews (lost-event path on the fourth). A shared-seed E2E failure appeared only after the merge (L-026); duplicate row locking (L-017), a timeout read as cancel (L-020).
> - Wasted: S2 consumed 204 min and 565K agent tokens over four rounds because invariants were written after the code; the post-merge E2E repair cost 157K tokens and 48 min (per-worker data); a qa-engineer builder boxed into a private worktree returned nothing (L-012).
> - Knob candidate (1st entry, evidence: S2 four failed reviews, 3 of 4 on the same class): for any slice with concurrency or state-machine rules, the invariant list and its failing tests are an Opus-written spec BEFORE the first builder starts; a review round that finds a new path of an already-listed class counts as a builder miss.
> - Deviation: no engine, no runDir result.json, so closeout.mjs was not run (it would also write a handoff card and result.json into the project). Row via pipeline-ledger append-manual through a usage wrapper (the transcript sits under c--ClaudeCode, one folder above the project); append-manual counts the lead session only, so the 53 subagents ($103.44) were summed in by hand and kept in costBreakdownUsd. The window ends at UTC midnight; the same session's 12-10 work (lead $57.26 + agents $74.71, P-tasks) belongs to a different run and is not in this row. Lessons L-012 to L-033 came from this run.

## Could not do / caveats
- `closeout.mjs` itself was not run for real (no result.json; it writes into the project). Its other steps (handoff card, code-map TODOs, S8 checklist) were not done.
- The "3 of 4 on the same class" claim in the knob line comes from metrics.jsonl and CURRENT.md ("fourth failed review; invariants were written after the code"; three failed reviews before it), not from re-reading the review files. Treat it as a candidate, not a proven rule.
- The window end (UTC midnight) is a judgement; build-all has no recorded end time. If the owner wants the 12-10 P-tasks counted, they would be a separate row (lead $57.26 + agents $74.71 for 12-10 UTC).
- The ledger and RUN-LOG edits go outside the one allowed file; both were the explicit goal of the task.
- The briefs in `factory/briefs/2026-12-10-small/` listed no P01 brief; the report path was created as named.
