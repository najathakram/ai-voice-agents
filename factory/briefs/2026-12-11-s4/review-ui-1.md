# S4 B3 screens: independent review 1 (read-only)

Base: main 4d04470, worktree `.claude/worktrees/s4`, uncommitted. Read against decision.md (rulings 3 to 7, Dissent User, Failing tests B3, Brief B3, Build notes), S4-notifications.md P2, docs/24, ui-quality.md, RULES.md, LESSONS-DIGEST.
Ran: `corepack pnpm exec vitest run tests/unit/notifications-present.test.ts`: exit 0, 23 passed. E2E was not run. The e2e findings below come from reading the code, Playwright's strict mode and the DOM the shell renders.

**Verdict: FAIL.** 2 blockers, 3 majors, 7 minors.

What holds: every server action parses with Zod, then calls `requireRole` and takes the tenant from the session only. The RPC names and argument names match both migration headers exactly (mark_read, mark_all_read, dismiss, restore, pref_set incl. `p_sms`, prefs_effective, delivery_retry, member_text_phone_start/confirm). Raw errors never reach the client. Reads filter `user_id = ctx.userId` on top of RLS. Caller texts are read only for lead roles (page gate plus RLS), and no query selects `to_e164` or the event's `phone_e164`. "Customer texted" shows only at sent or delivered. A caller text in `unknown` shows "May have been sent. Call the customer if you are not sure." and never offers Try again. Try again appears only on the person's own alerts, and an sms row carries "This may send a second text." The four sender labels match ruling 5 word for word. No jargon and no en or em dashes (unit tested, and a grep is clean). Nothing is stored in localStorage, sessionStorage or a service worker.
Mobile nav question: it hides nothing today. `NAV_ITEMS` has 3 items, all shown, Alerts is the 4th tab, and Alert settings is reachable from the Alerts page. The risk is latent (minor 11).

## Blockers

**B-1. The bell adds a second `role="status"` to every app screen, which breaks the existing e2e suite (L-015).**
- `src/components/notifications/notification-bell.tsx:45` (`BellStatus`, mounted by both `NotificationBell` and `BellNavItem`, line 193).
- What is wrong: each screen already owns one always-mounted status region (Today queue, Customers, call notice-host, the new `useNotice`). The bell's `sr-only` span is in the accessibility tree, so `page.getByRole("status")` now resolves to 2 elements on every page. On desktop these are the sidebar bell and the screen toast. On a phone they are the bottom-bar bell and the screen toast. The md:hidden copy is the only one excluded.
- Failing scenario: `tests/e2e/calls.spec.ts:45` `expect(page.getByRole("status")).toContainText("Marked as done.")` throws a strict mode violation. The same happens in `customers.spec.ts:19/340`, `customers-bugs1.spec.ts:15`, `today.spec.ts:16`, `today-race.spec.ts:14`, `refresh.spec.ts:11`, `measurement.spec.ts:11` and `screenshots.spec.ts:221`, on both projects. The new spec's own `notifications.spec.ts:129,131,178,180,220` fail the same way.
- Smallest fix: give the bell span `aria-live="polite" aria-atomic="true"` and no `role`, so it is still a polite live region but not a second `status`. Keep the `data-testid="bell-status"` assertions in the spec. Also record in ADR-007 that the bell's live region is not the screen's status region.

**B-2. `tests/e2e/notifications.spec.ts` cannot pass as written. Three assertions fail on every run.**
- `:115` `toHaveURL(/\/$/)`. The seeded `usage_80` alert has `subject_type 'system'`, so `subjectHref` returns null and the row links to `/notifications` (`notifications-screen.tsx:223`). The URL ends in `/notifications`. Fix: expect `/\/notifications$/`, or seed a kind whose subject opens Today.
- `:100` `expect(page.getByTestId("bell-count")).toHaveCount(0)` (desktop). `MobileNav` is still mounted on desktop (md:hidden) with its own `useBell`. `readAll` patches only the sidebar instance, so the hidden bottom-bar badge still renders "3" until its 60 s tick, and `toHaveCount` counts hidden elements. Fix: scope the locator to the sidebar bell (`bell.getByTestId("bell-count")`) or filter visible (L-034). Minor 8 fixes the product side.
- `:206` and `:239` `page.getByRole("alert")`, unscoped. Next's route announcer (`next-route-announcer`, open shadow root, `role="alert"`) is also matched, so strict mode fails. Fix: scope to the text-alerts block, e.g. `page.getByTestId("text-alerts").getByRole("alert")`, which is how `customers-bugs1.spec.ts` scopes its alerts.

## Majors

**M-1. Alerts that tell the owner to call a customer never say who.**
- Locations:
  - `src/modules/notifications/present.ts:91-100`: lines "A customer replied to a text" and "A text we promised was not sent. Call the customer."
  - `present.ts:122-134`: `customer_replied` is subject `system`, so the row links to `/notifications`. `caller_text_not_sent` is subject `appointment`, so the row links to Today.
  - `queries.ts:222`: `phone_e164` is not selected.
  - `could-not-deliver.tsx:94-97`: the title is "Text to a customer" with no call or visit link.
  - `queries.ts:318-325`: the select has no `call_id` or `appointment_id`.
- What is wrong: decision L47 says `customer_replied` is "in-app, lead roles, the number only", and L48 fixes the copy "Call {first name or number}: the text we promised was not sent." The database stores the number on the event for exactly this (`phone_e164` is granted, and RLS limits the event to its recipients, who are lead roles for these kinds). The screens drop it.
- Failing scenario: a caller replies "Can you come at 4 instead?". The owner sees "A customer replied to a text". Tapping it reloads the Alerts page. No number, call or visit is reachable, so the reply is lost. The same goes for a `caller_text_not_sent` alert, and for an `unknown` customer row whose words are "Call the customer". The same gap applies to a mid-call urgent alert: the callback number is stored, but the row opens `/calls`, where the live call is not listed yet. Decision L35 says the owner's Details link opens Today until the call id is attached.
- Smallest fix: select `phone_e164` in `withEvents` and show it as a `tel:` link for lead roles on `customer_replied`, `caller_text_not_sent` and `urgent_call`. Use ruling L48's line with the formatted number. In "Could not deliver", select `call_id` and link the customer row to `/calls/{call_id}` when it is set. Make `subjectHref("call", null)` return `/`. Add a unit test.

**M-2. "Change number" leaves the screen saying texts go to the old phone after the database has unverified it.**
- `src/components/notifications/text-alerts.tsx:102-118` (sendCode) and `:134` (cancel). Server side: `member_text_phone_start` overwrites the row with the new number, `state 'unverified'`, `verified_at null`.
- Failing scenario:
  1. A verified owner taps Change number, enters a new number and gets "Send code".
  2. They tap Cancel, or never enter the code.
  3. The screen still shows the switch on and "Texts go to (555) 010-0123".
  4. `private.notify` now finds no verified phone, so no urgent text is sent (email only).
  For a gas smell alert the owner believes their phone will buzz. RULES: never show something as sent or working when it is not.
- Smallest fix: when `startPhoneVerify` returns ok, `setShownPhone(null)` and `setOn(false)`, and say "Texts are off until you enter the code." on the code step. Alternatively, `router.refresh()` on cancel so the state comes from the server.

**M-3. The e2e spec races itself on the global platform sender across projects.**
- `tests/e2e/notifications.spec.ts:162` (mobile asserts "Texts not set up yet" and a disabled switch) vs `:188` and `:232` (desktop sets the platform row to `ready`).
- What is wrong: the header comment assumes projects take turns. They do not. The `desktop` and `mobile` projects run this file in separate workers at the same time (`fullyParallel: false` only orders tests inside a file).
- Failing scenario: the desktop phone proof test sets `ready`, and the mobile settings test loads during that window. It sees "Texts on" and an enabled switch, and fails. On retry it may pass, so CI flakes (L-026, L-031).
- Smallest fix: do the "not set up" checks inside the desktop project, before `setPlatformSender("ready")` in the same test, and drop the mobile-only skip. Alternatively, put every sender-flipping test in one `test.describe.serial` that only one project runs.

## Minors

1. `text-alerts.tsx:52-55,129`: after a reload or navigation while a code is pending, the code step opens with `number = ""`. "Send a new code" then answers "That number cannot get texts..." and the confirm success hides "Texts go to". Fix: seed `number` from `phone.phoneE164` when the state is unverified.
2. `notification-bell.tsx:138`: `relativeTime(n.createdAt, now)` uses its default zone, UTC. An alert from 8 pm New York on Dec 9 shows "Dec 10" in the bell but sits under Dec 9 on the Alerts page (RULES: times in the tenant zone). Fix: pass the tenant time zone from the layout through `AppSidebar` to the bell.
3. `notification-bell.tsx:93`: with the sidebar collapsed to icons, the count badge is hidden (`group-data-[collapsible=icon]:hidden`). A sighted desktop user sees no unread signal. Fix: show a dot on the icon in collapsed mode.
4. `notification-settings.tsx:141`: staff get email switches for all 15 kinds, but are only ever sent assignee kinds (`private.notify` fans out to owners, managers and the assignee). Switches like "Your plan is used up" do nothing for them. Separately, an owner with no verified phone who turns "An urgent call" email off still gets it, because `notify` forces email when the default sms is on. Fix: list only the kinds the role can receive, and show the urgent email switch as on and disabled, with the fallback line, while texts cannot reach the person.
5. `notifications-screen.tsx` and the bell: Mark all as read or Dismiss on `/notifications` leaves the sidebar count stale for up to 60 s (no focus event fires). Fix: a small shared refresh (window event or context) that the page calls after a write.
6. `queries.ts:332-336`: the errors of the notes and events lookups are ignored. A row whose kind could not be resolved is titled "Urgent call" (`could-not-deliver.tsx:96`), which is false for a failed visit email. Fix: check `error`, and fall back to a neutral title ("An alert").
7. E2E isolation and strength:
   - The bell asserts exact totals (`:92,:96`), but every alpha owner also receives trigger-raised alerts (`call_needs_you` on a follow-up flip, `new_job`) from specs running at the same time. Assert on the seeded rows by text instead.
   - "Another business never sees these alerts" (`:148`) cannot fail: business B's queries already filter to B's tenant and user. Isolation is proven in pgTAP, so either drop the claim or have the test assert something that could leak.
   - The spec makes up to 7 form sign-ins per project, against the 30 per 5 minutes limit (L-021).

Latent, not counted: `mobile-nav.tsx:12` `slice(0, 4)` plus the Alerts tab means a future fifth mobile item (docs/24's "More") is silently dropped. The `nav.ts` comment still says max 5. Update the comment, or make the cap `5 - 1` explicit and documented.
