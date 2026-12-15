# Q76 evidence pack: stale tab writes into the other business (tenancy)
All refs `path @70b3d42` in worktree `.claude/worktrees/hunt2` (paths relative to it). Facts only.

## 1. Problem and proof
- Active business = one shared cookie `active_tenant`, read on every request; no action learns which business its page was rendered for.
- Owner of 2 businesses: tab A on business 1, tab B switches to business 2; tab A saves land in business 2.
- Hunter proof (`scratchpad/hunt2-a-report.md` F1, BLOCKER): (1) tab A Settings>Receptionist "Demo Roofing"; (2) tab B switcher > Other Plumbing; (3) tab A add price $300-$500 > Save draft -> DB row in Other Plumbing, tab A says "Saved as a draft" under Demo; Approve in tab A would approve it in Other; (4) tab A Scheduling Monday 7:00 > Save hours -> Other gets Demo's whole week; tab A re-renders in Other's zone; (5) tab A Team invite manager -> invitation row in Other Plumbing, "Email sent". Row-naming actions (Today "Done") refused but only "That change could not be saved." (no reason).

## 2. src/modules/tenancy/context.ts + model.ts
- `loadContext` context.ts:31-65 (React `cache`, per request). Reads memberships via user's client (RLS) :37-41; cookie read :61 `(await cookies()).get(ACTIVE_TENANT_COOKIE)`; `chooseActiveMembership(rows, preferred)` :62.
- `chooseActiveMembership` model.ts:34-45: drops suspended; cookie id if usable, else first by name (so a stale/forged/missing cookie silently falls back).
- `requireMembership` context.ts:68-80 (pages; redirects: /auth/login, /admin, /join, /auth/error?reason=no_membership).
- `requireRole(allowed)` context.ts:83-91 (actions/routes): throws `AuthorizationError("unauthenticated"|"no_membership"|"forbidden")` :20-25; returns ctx with `.active`. Takes NO tenant argument.
- `setActiveTenant(tenantId)` context.ts:97-105 -> `pickSwitchTarget` model.ts:55-57, writes cookie :102-103. Server action wrapper `switchTenant` src/modules/tenancy/actions.ts:15-24 (zod uuid; codes invalid|unauthenticated|forbidden|failed).
- Cookie: name `active_tenant` model.ts:7; `activeTenantCookie` model.ts:67-73: httpOnly true, secure true, sameSite lax, path "/", maxAge 365d (:64). Value = tenant uuid, not signed.

## 3. Callers (21 `requireRole`, 3 `requireMembership` in actions, 1 `setActiveTenant`)
Client has tenant id in props? Only `TenantSwitcher activeId` (layout.tsx:33). No other client component receives it; pages hold `ctx.active.tenantId` server-side and pass it to server children only (calls/page.tsx:81 Last7Section, (app)/page.tsx:115 PauseBanner). All client calls below are direct awaited calls from event handlers/transitions (no `<form action>` to these; `setFollowUpStatus` form action calls.ts:48 has no caller; no useActionState anywhere).

| file:line (requireRole) | action(s) | writes | client caller |
|---|---|---|---|
| src/modules/calls/actions.ts:24 (applyFollowUp), :71 (applyMany) | setFollowUp :53, setFollowUpMany :97, undoFollowUpMany :106 (setFollowUpStatus :48 unused) | rpc set_follow_up_status(_many) | components/calls/call-actions.tsx:50 ; components/today/today-queue.tsx |
| modules/calls/feedback-actions.ts:23 | setCallFeedback :43, withdrawCallFeedback :53 | rpc call_feedback_set/withdraw | components/calls/call-feedback.tsx |
| modules/calls/recording-actions.ts:21 | renewRecordingLink :17 | reads call, signs URL (.eq tenant) | components/calls/recording-player.tsx |
| modules/customers/actions.ts:96 (run), :297 | saveContact :128, createJob :157, undoCreateJob :168, setStage :172, setNextStep :176, completeNextStep :190, assignLead :208, saveJobDetails :212, addNote :238, editNote :259, deleteNote :263, restoreNote :267, mergeContacts :272, unmergeContact :276, findCustomers :292 (read), deleteCustomerRecords :338 | customer/job/note rows via rpc; delete also service-client storage :356 | customers/edit-details-dialog, job-card, history, merge-dialog, delete-dialog |
| modules/measurement/actions.ts:23 | recordSignalAction :19 | rpc record_signal | src/lib/signals.ts:10 (fire and forget) |
| modules/notifications/actions.ts:37 (run) | markRead :68, markAllRead :78, dismiss :88, restore :93, retryDelivery :98, setEmailPref :105, setTextAlerts :116, startPhoneVerify :136, confirmPhone :148 | notification/pref rows | notifications/notification-bell, notifications-screen, could-not-deliver, notification-settings, text-alerts |
| modules/notifications/bell.ts:23 | loadBellData :21 (read) | none | GET /api/notifications/bell via fetch (use-bell.ts:41) |
| modules/pause/actions.ts:32 | pauseNow :45, resumeNow :64, reopenPause :85, schedulePause :103, cancelScheduledPause :128 (retryRouting :149) | rpc pause_* | pause/pause-screen.tsx |
| modules/receptionist/agent-actions.ts:21 (`member`) | saveFaq :63, removeFaq :71, publishKnowledge :76, savePriceRule :100, retirePriceRule :156, approvePriceRule :175, saveTransfer :194, publishReceptionist :220, rollBackReceptionist :267 | knowledge draft, pricing_rules, transfer dest, agent_releases | settings/receptionist/receptionist-screen.tsx:15, publish-section.tsx:10 |
| modules/scheduling/actions.ts:64 (`tenantFor`), :245 | holdSlot :103, confirmSlot :118, moveSlot :122, cancelSlot :132, finishSlot :136, resolveSlot :144, answerCalendarCard :153, saveStaff :201, setStaffActive :206, saveAppointmentType :209, setAppointmentTypeActive :223, setStaffTypes :227, setBusinessHours :231, addClosedDate :234, countBookedVisits :241 (read), removeClosedDate :261 | visits, staff, types, hours, closed days | appointments/appointments-screen.tsx:9; settings/scheduling/{hours,closed-days,people,types}-section.tsx (hours-section.tsx:88,101) |
| modules/scheduling/connect-actions.ts:22 | disconnectGoogle :28, checkGoogleNow :42 | Google link | settings/scheduling/google-row.tsx:8 |
| modules/settings/actions.ts:38 | saveBusinessSettings :22 (has expectedUpdatedAt :15) | rpc tenant_settings_save | settings/business-settings.tsx:9 |
| modules/team/actions.ts:42 (`ownerTenant`) | inviteMember :53, resendInvitation :75, cancelInvitation :90, changeMemberRole :108, removeMember :130, restoreMember :148 (acceptInvitation :173, requestNewLink :199 take invitation id, no active tenant) | invitation_create / membership_* rpc | team/team-screen.tsx:360 |
| src/app/(app)/appointments/actions.ts (`requireMembership` :37, :57, :98) | freeTimes :29 (read), customerChoices :56 (read), customerForVisit :93 (finds/creates customer) | contacts (customerForVisit may write via saveContact import :9) | appointments/{move,new-visit}-dialog, appointments-screen:8 |
| Routes (below) | | | |
- Not in scope of cookie: src/modules/platform/actions.ts (platform admin; tenantId passed in input, e.g. refund-card.tsx:22,61; `"stale"` codes there). Components that read the cookie via `requireMembership`: server components only (call-text-status.tsx:15, pages, layout).
- Tenant derivation pattern inside actions: `active.tenantId` passed as `p_tenant_id` to SECURITY DEFINER rpc (e.g. agent-actions.ts:53,141; team/actions.ts:61; calls/actions.ts:36).

## 4. Switcher and shell
- components/app-shell/tenant-switcher.tsx:19-48: `choose(id)` -> `await switchTenant({tenantId:id})` :34; ok -> `router.push("/")` + `router.refresh()` :38-39 (only the tab that switched); fail -> "Could not switch. Try again." :76-80. Props `tenants`, `activeId`.
- src/app/(app)/layout.tsx:16-51 `Shell`: `requireMembership()` :17; `choices = switchableMemberships(ctx.memberships)` :22; renders switcher only if `choices.length > 1` :32-33 with `activeId={ctx.active.tenantId}`; else plain name span :36 (`md:hidden`). Active tenant id is therefore available to client at TenantSwitcher only; no context/provider carries it to the pages' client components.
- Q82 (M1, phone 417px with two businesses): tenant-switcher.tsx:53 Button `min-w-0 max-w-[14rem]` (shadcn button does not shrink); layout.tsx:30 header `flex h-14 gap-3 px-4`; :41 `ml-auto max-w-[7rem] shrink-0 ... sm:max-w-none` "Times in {tz}" span; :31 trigger `size-11`. Single-business path (:36 `line-clamp-2 min-w-0`) fits at 375. Report: innerWidth 417 at 360-414 wide; bottom bar (MobileNav :48) at y 845-901 off-screen.

## 5. Existing stale/version patterns
- DB version: customers `expectedVersion` (customers/actions.ts:47,62,134,148,218,232); rpc raises 55006 `stale_version` customers.sql:376-377; mapped to "conflict" customers/result.ts:16,20; UI text components/customers/messages.ts:8 CONFLICT "Someone else changed this while you were editing. Your text is still here." and :9 NOT_FOUND "Someone else changed this. Reload the page to see the latest."
- Settings: `expectedUpdatedAt` settings/actions.ts:15,50 -> code "stale" business.ts:62; text business.ts:68 "Someone else changed these settings. Load the latest and try again."; UI business-settings.tsx:92,163,217.
- Receptionist: FAQ `revision` agent-actions.ts:45,53 (`p_expected_revision`) -> "stale"; `saveTransfer expectedPhone` :194-205 -> "stale"; 55006 -> "stale" agent-screen.ts:57; text agent-screen.ts:35 "Someone else changed this while you were editing. Your text is still here: copy it, then reload the page to see the newer version."; router.refresh skipped on stale receptionist-screen.tsx:78-80.
- Team: `expectedRole` team/actions.ts:108-119, code "stale" team/model.ts:103,122 "Someone changed this person while you were looking. The list now shows the latest."; team-screen.tsx:56 refreshes on stale|forbidden.
- Platform: "stale" platform/model.ts:159-160 "Someone changed this business while you were looking. The page now shows the latest."; STALE_REFUND_TEXT refund-review.ts:53; admin tenant-controls.tsx:55-70.
- Visits: words.ts:44 `invalid_state` "This visit can no longer be moved."; scheduling `p_expected_starts_at/staff_id` book.ts:284-285. Today queue: today-queue.tsx:80 "N calls were changed by someone else and were left as they are."
- Generic refusal with no reason (the F1 "Done" case): calls/actions.ts:40, call-actions.tsx:55, today-queue.tsx:70 FAILED, notice-host.tsx:12: "That change could not be saved. Try again."
- Scheduling/receptionist/team/pause map `AuthorizationError` to code "forbidden" (scheduling/actions.ts:66, agent-actions.ts:24, team/actions.ts:44); other errors "failed". No code for "wrong business".
- Signed-out wording: components/session/signed-out-notice.tsx:7 SIGNED_OUT_MESSAGE "You have been signed out. Sign in to continue."; calls/actions.ts:27 returns `signedOut: true`.
- L-025 (digest): version adopted only from own save or an unchanged refresh.

## 6. Route handlers using requireRole (all take tenant from cookie; none read it from request)
- api/billing/checkout/route.ts:32 `["owner"]`, tenantId `ctx.active.tenantId` :56 (comment :26 "tenant is never read from the body"); called by fetch POST components/billing/billing-actions.tsx:48.
- api/billing/portal/route.ts:18 `["owner"]`, :31; same fetch :48.
- api/exports/calls/route.ts:24 `["owner","manager"]`, `ctx.active` :37; GET link built calls/page.tsx:73 (`/api/exports/calls?...`, no tenant param); searchParams :30 hold filters only.
- api/exports/customers/route.ts:25 `["owner","manager"]`, :34; link customers-screen.tsx:298.
- api/integrations/google/start/route.ts:48 `["owner"]`, `beginConnect(createServiceClient(), {tenantId: ctx.active.tenantId,...})` :62; POST form `method=post` google-row.tsx:103 (formData carries staffId :57).
- api/notifications/bell/route.ts:9 -> loadBellData (requireRole ANY, bell.ts:23); GET fetch use-bell.ts:41.
- Exports are downloads of one business's data chosen by cookie at click time (read exposure, not write).

## 7. Lessons (LESSONS-DIGEST.md) touching this
- L-025 (version only from own save/refresh; bounded retries) - stale pages.
- L-062 (role rule restated by the SECURITY DEFINER function, per-role pgTAP + one cross-business attempt) - tenancy.
- L-010 (audited writes via one SECURITY DEFINER rpc; clients SELECT only), L-008 (global count is the isolation assertion under RLS roles).
- L-066 (regression test must fail on old code), L-086 (test a refusal after a proof the same action succeeds), L-050/L-049 (e2e hydration/first-attempt flakes, relevant to multi-tab specs), L-042 (worker-scoped `mine` fixture for specs that create rows).
- L-065 (GET handler: read request/connection before try; `ƒ` in next build route list for cookie readers).
- None mention cookies or multi-tab by name.

## 8. Binding constraints
- CLAUDE.md: enforce tenant membership and composite FK/RLS at the DB; service role server-only and explicitly scoped (google start uses service client with ctx tenant).
- CLAUDE.md: tool writes need server validation; each change = smallest slice, test, security review, docs; no dummy data as real.
- security.md: RLS and tenant membership required; use synthetic fixtures; stop on cross-tenant or billing errors; never log tokens/raw payloads.
- ui-quality.md: all visible controls work or explain disabled; test desktop/mobile, loading/empty/error, keyboard, screenshots; no PII cached in PWA.
- factory.md: record test command, exit code, commit; no mock evidence as live.
- User CLAUDE.md: update code-map entries + lessons register with the change; bug fix runs bug-pipeline; Ponytail: smallest complete change, no `shortcut:` comments (board item instead).
