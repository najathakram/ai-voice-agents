# UX audit 2026-12-09: ranked result

Method: five seats (owner and office week, the caller's side, market comparison, heuristic evaluation of built
screens from real screenshots, failure-state code read), then a refute-first verifier over 26 claims:
17 confirmed, 9 partly, 0 refuted. Nothing was run live; the persona walk in a real browser is still to do on the
merged build. Seat files and `verified.md` are in this folder. Built screens scored 66/100; no dark patterns.

## A. Bugs in what is built (fix before a first customer)
| # | What a person hits | Verdict | Sev | Smallest fix |
|---|---|---|---|---|
| A1 | A transferred call is filed as handled even if it reached voicemail; it never shows on Today | Confirmed | 3 | Transfers stay on Today as "Transferred, check it connected" until someone marks them |
| A2 | Today says "N callers need you" but counts calls; one person calling three times is three cards | Confirmed | 3 | Group cards by caller; count callers |
| A3 | Open screens never refresh; a 7 am "all caught up" is still shown at 11 am; two people call the same customer | Partly (deploy case untested) | 3 | Refresh on tab focus and on a timer; show "updated at" |
| A4 | Every job says "Written as the caller said it", even staff text; consent shows "Not asked" when it is unknown | Confirmed / partly | 2 | Say who wrote it; show "Not recorded" until a real value exists |
| A5 | Calls search ignores names and short input and shows everything; Customers search cannot find O'Brien | Confirmed | 2 | Say what was searched; keep apostrophes |
| A6 | A merge can be undone only from an 8 second toast; the merged person's second number is hidden | Confirmed / partly | 2 | "Undo merge" on the history row; keep other numbers on the customer |
| A7 | Sign-in always lands on Today and drops the page asked for | Confirmed | 2 | Carry a safe return path through sign-in (needed before email links) |
| A8 | Recording panel says none exists when its link is missing; player dies after 5 minutes silently | Confirmed | 2 | Honest message; renew the link on play |
| A9 | A stale edit form overwrites a colleague's change; failure messages vanish after 8 seconds | Partly / confirmed | 2 | Version check on save; failure messages stay until dismissed |
| A10 | Today card's only button is Done; "Not yet" saves nothing | Confirmed (softened) | 2 | Tap-to-call on the card; "Not yet" records a snooze |
| A11 | No root error or not-found page; removed users loop; signed-out Save says only "Try again" | Partly | 2 | Add the pages; send signed-out saves to sign-in and back |
| A12 | With every job closed, the customer list ranks a customer by an old overdue next step instead of the newest job (ADR-004 says newest) | Confirmed by a pgTAP test (marked todo) | 2 | In the view, the overdue and no-next-step tiers apply to open jobs only; closing a job clears its next step |

## B. Gaps in the plans (not built yet; fold into the briefs)
| # | Gap | Verdict | Sev | Goes to |
|---|---|---|---|---|
| B1 | The caller gets nothing in writing (UC05 requires a confirmation; the calendar adapter sends no updates) | Confirmed | 3 | S2/S4; channel is an owner decision |
| B2 | No per-call urgency: no field, no Today sort, no list of which alerts are urgent; no fixed safety line for gas or CO | Partly (alert flag and emergency script exist) | 3 | S3/S4 |
| B3 | "Publish changes" says callers will hear it, but greeting, emergency script and transfer numbers need an admin release | Confirmed | 3 | S3 wording and status |
| B4 | Call detail will not show what the receptionist promised: price said, slots offered, callback time | Seat claim, not in verifier list | 3 | S3 |
| B5 | Repeat callers: no tool finds the caller's existing visit, so moving a visit can create a second one | Confirmed | 2 | S3 |
| B6 | Spam: nothing sets it, no way to block a number, spam minutes are billable | Confirmed | 2 | S3/S5 |
| B7 | The owner cannot pause the receptionist (admin only) | Market seat | 2 | S3; owner decision |
| B8 | Usage and payment-failed alerts have no notification kind | Partly | 1 | S5 brief |

## C. Owner decisions these raise
1. Text messages: to the owner for urgent calls, and to the caller for confirmations. Costs money per message and
   needs US carrier registration (lead time unverified). Free alternative for callers who give an email: a calendar
   invitation or an email confirmation.
2. Spanish-speaking callers: answer, hand off, or take a message?
3. May the owner pause the receptionist themselves, and what do callers hear while it is paused?
4. Setup fee: what is the refund rule?
