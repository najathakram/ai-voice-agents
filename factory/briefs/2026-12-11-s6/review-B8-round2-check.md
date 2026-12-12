VERDICT: PASS

Check of 88bc171 (B8 fix round 2) against review-B8-round2.md, read-only, `git diff d8ed93f 88bc171`.
Run: `corepack pnpm vitest run --project unit tests/unit/pwa-headers.test.ts tests/unit/google-row-model.test.ts`: 2 files, 21 tests, exit 0.
`node scripts/validate-lessons.mjs`: exit 0 (40/40 entries, 31.1/40 KB, archived 18, nextId 61).
Not run: integration, pgTAP, Playwright. CI must show them green.

## Findings closed

- B1 closed. next.config.ts:28 is `form-action 'self' https://accounts.google.com`; it is the only changed line in the
  file, so the rest of the CSP is unchanged. tests/unit/pwa-headers.test.ts:18-24 pins the directive to exactly those two
  sources. The e2e (tests/e2e/settings-google.spec.ts:232-248) learns the URL only through `page.route` on
  accounts.google.com. Chromium checks form-action on the redirect before it sends the request, so a blocked hop never
  reaches the route and the poll at :242 times out.
- n1 closed. google-model.ts:60-73: the dialog now starts "<name>'s calendar will stop syncing with oiee." and never says
  "gives up". The shared note says oiee keeps its access for the others. Both cases are true. No en or em dash was added
  anywhere in the diff. Unit (google-row-model.test.ts:140-156) and e2e (settings-google.spec.ts:164-172) assert both texts.
- n2 closed. connect.ts:228-240 `connectedElsewhereOnAccount`:
  - It is not exported, sits in a `server-only` module, and runs on the service client.
  - It selects only account_email and provider_calendar_id, and returns a boolean or "error".
  - Nothing reaches the page or an audit row: `disconnectConnection` is called as before, with only a null or real config.
  - On a read error, connect.ts:275 returns "failed" before any write, so there is no remote or local revoke.
  - The matching rule is the in-business rule. Rows come from `eq provider_calendar_id` plus `ilike account_email`
    (escaped), which together cover every row `sameGoogleAccount` accepts. The final call is `sameGoogleAccount`
    itself, and status is `connected` only, like `othersOnSameAccount`.
  - The integration test (google-oauth.test.ts:654) proves the case: zero revoke calls in A, B still connected with its
    token, and B's later Disconnect revokes once.
- L-060 is a real, generalizable rule: check each CSP directive against every hop of a new flow, and a form-action covers
  the redirect. L-053 moved to ARCHIVE.md whole and verbatim, matching d8ed93f LESSONS.md:194-198 exactly, and its reason
  is noted in the archive header.

## Nits (non-blocking)

- n2 tests do not cover the fail-closed path (a read error in `connectedElsewhereOnAccount`). They also do not cover the
  calendar-id-only match across businesses when one email is unknown (connect.ts:230-234). The code is correct by reading;
  a test would pin it.
- The ilike match does not trim the stored email, but the rule does (connect.ts:234). Emails come from the id token, so
  this does not happen in practice.
