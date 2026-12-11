# S3 independent review, round 1 (Opus, high effort): FAIL

Checks: tsc 0; the S3 unit tests pass (11 files, 130 tests). A full unit run had one timeout in tests/unit/unmeasured-merges.test.ts. That file is not part of S3, and the timeout is likely from machine load.

## Blockers
- **B1 compile.ts:** the system prompt always included the draft Spanish safety lines and the language switch line, even with the Spanish gate off. **Owner:** S3-C.
- **B2 tool routes:** `line()` returned Spanish text without a review check, so draft Spanish could reach callers. **Owner:** S3-B.
  - **Fix rule:** while `spanishLinesReviewed()` is false, every tool speaks English fixed lines only.
- **B3 emergency route:** it ordered by a column that does not exist, so it never read the release snapshot. The integration test also never published the release. **Owner:** S3-B.

## Major
- **M1 tool-handler:** the safety tool could say the error line instead. Three causes: the time limit started too late, the pending shortcut, and the lookup failure path. **Owner:** S3-B.
- **M2 transfer SQL:** the transfer check was lost when the call had already been marked needs_action. **Owner:** L7.
- **M3 compile:** when Spanish is on, the model could translate the English facts live. **Lead ruling:** for a Spanish caller, facts come from the tools only. **Owner:** S3-C.

## Minor
- **S3-A**
  - forwarding_did can be written by members; it should be service only.
  - The pgTAP time checks are always true inside one transaction.
- **S3-B**
  - An unknown unit defaults to "job".
  - say.ts rounds money values.
  - "1 dollars".
  - The real reason is overwritten by lang_missing.
  - Timestamp precision.
  - The trimmed hash does not match the database hash.
  - The test files contain literal dash characters.
- **S3-C:** the release does not store the transfer result.
- **L7**
  - The digit range differs from the SQL.
  - An RPC name is written as a string literal.
  - The test covers a helper that production does not use.
  - The loop dedupe has no index.
  - Test numbers fall outside 555-01xx.
  - Nothing sets follow_up_need callback.

## Passed
- RLS, composite tenant foreign keys, and SECURITY DEFINER with an empty search_path.
- Grants are limited to service_role.
- Idempotency, the partial unique indexes, and migration order.
- The pgTAP plan counts (123 and 30).
- Auth with a timing-safe compare and a dummy digest.
- The /api/tools/ prefix.
- Price rules.
- The createRelease argument shape.
- The order of steps in process.ts.
- No dashes, no "warm" wording, and no real numbers in shipped strings.
