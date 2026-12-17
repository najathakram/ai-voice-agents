# Platform admin console: strategy, structure, journeys, coverage (2026-12-15)

Sources: `inventory.md` (this folder, what exists on main 70b3d42), the platform spec pack (`factory/briefs/2026-12-15-platform-spec/pack.md` on `chore/records-1215f`), docs/15 UC16 to UC18, docs/13 SRS-14, and one persona walk of the live admin (Pat, 2026-12-15, two jobs, both finished, 4 findings). Evidence is one operator and one walk: thin, and said so where it matters.

## 1. Strategy

**Context.** oiee is run by one operator. That person creates each business, invites its owner, connects its phone line and receptionist, holds the provider keys, and is the only support desk. The console today is six screens behind a TOTP gate. Every action is re-checked in SQL and recorded.

**Gap.** The console was built feature by feature, so it is organised by what was built, not by what the operator comes to do.
- The home page opens on a wall of operations numbers. The business list starts 800 px down (walk finding).
- A business in "Setting up" does not say what is left before it can go live. Activate is offered anyway (walk finding).
- The navigation does not mark where you are (walk finding). Times mix UTC and Eastern (walk finding).
- The operator can see that something is wrong but often cannot act: no disconnect, no resume for a paused sender, no failed job view, no per-business billing state.
- "Everything you open here is recorded" is promised, but the record cannot be read.
- SRS-14 (P0) says the admin can publish and roll back a receptionist. Neither exists.

**Opportunity.** First paying customer. Each onboarding is done by hand, and each incident is handled by the same person. A console that answers "who needs me, and what do I do" in one screen removes the most error-prone hour of each onboarding and the slowest minutes of each incident.

**Goals.**
1. Onboard a business end to end without leaving the console or reading a runbook, except the provider steps that are manual by contract.
2. From sign-in, see every business that needs the operator in under 10 seconds, with a link to the fix.
3. Every state the console shows has an action beside it, or a plain reason why not.
4. Every admin use case in the docs is covered or has a dated, named reason for waiting.

**Constraints.** One Next.js app, Supabase RLS, existing shadcn primitives and tokens (docs/24 revision 2). Admin stays out of tenant membership. Counts, not call content, by default. Every new read or write is an RPC that checks `is_platform_admin()` and writes an audit row. Schema, RLS and money work goes through the high-risk lane and the panel. Money questions go to the owner. `components/admin/refund-card.tsx` is in PR 116: do not edit until it lands.

**Principles.** Businesses first, numbers second. One next step per business. Calm by default: the "Needs you" list is empty when nothing is wrong. Dangerous actions sit one level down, behind a confirm that names the business. Nothing new for scale we do not have (under 50 businesses).

**Assumptions and open questions.** One operator, fewer than 20 businesses for months (not measured). The operator works at a desk; the phone layout must work but is not the main case. Open: may the admin see people's names and emails (panel, privacy)? What is the rule when a business stops paying (owner, money)? When may a business's data be deleted (owner, retention)?

**Scope, phase 1.** Slice A1 below: structure only, no database change.

## 2. Structure

Pattern: a top bar with four links today, with the current section marked. It becomes the same sidebar as the business app when the fifth section (Activity or Refunds) is built. A sidebar for four links is not worth its cost yet. Local navigation is the sections on the business page.

```
oiee admin
├─ Businesses (home)          search, status filter (All, Setting up, Active, Suspended)
│   ├─ Needs you              0 to 3 lines above the list, only when something is wrong
│   ├─ New business
│   └─ Business page
│       ├─ Before going live  checklist, only while Setting up
│       ├─ Phone and receptionist   connect, change, repair; later disconnect, publish, roll back
│       ├─ People             counts now; names later (panel)
│       ├─ Billing            setup fee refund now; later plan, payment state, minutes
│       ├─ Pilot review
│       ├─ Activity           later: this business's audit rows
│       ├─ Settings           later: name, time zone, parameters, providers (platform spec)
│       └─ More               Suspend or Resume; later support access, archive
├─ Operations                 health numbers, jobs, paused text senders, billing health
├─ Refunds                    later: one queue across businesses
├─ Provider keys              keys and the go-live checklist
├─ Activity                   later: the audit log
└─ (foot) account             Security (TOTP), Sign out
```

Labels: "Businesses" not tenants. "Needs you" not alerts. "Operations" not metrics. "Activity" not audit log. "Before going live" not onboarding. "More" holds only rare, dangerous actions. Wayfinding: the bar marks the current section; the business page shows "Businesses / Name"; all times in one zone, named once in the header.

Search: a text field that filters the loaded list by name and short name. No server search, sort or paging until the list passes 50.

## 3. Journeys

| # | Journey | Path | Edges that must work |
|---|---|---|---|
| J1 | Sign in | password, then TOTP code, then the page you asked for | no factor yet; wrong code; session ends after 8 hours mid-task (return to the same page, typed input is not lost silently); not an admin sees Not found |
| J2 | Onboard a business | New business, invite owner, connect phone, owner publishes, test call, Activate | short name taken; email did not send (re-send); wrong address (withdraw, invite again); own address refused; Phonic key missing (link to keys); number unavailable; connection half done (Repair); owner never joins; operator leaves mid-way and comes back (the checklist says what is left) |
| J3 | Daily check | Businesses, read Needs you, open the business, fix | nothing wrong (calm empty state); a list fails to load (each block fails alone) |
| J4 | Payment problem | Needs you line, business Billing, contact owner, maybe Suspend | payment recovers by itself; rule for suspension (owner decision) |
| J5 | Refund | Refunds or Needs you, business Billing, approve, hold or close | stale page (decide again); Stripe run fails (shows failed, retry) |
| J6 | Incident | Operations shows a failed job or paused sender, open it, Repair, Resume or Disconnect, test call | provider down (say so, do nothing destructive); fix did not hold |
| J7 | Suspend, resume, leave | business More, Suspend with confirm, later Resume | someone else changed it (stale); business leaves for good (archive, later) |
| J8 | Keys | Provider keys, type key, Save, Test | bad format; test fails; encryption key missing in hosting; session ended |
| J9 | Help a business | search, open, read state; later work as its admin with a banner and a timer | must never show call content without the audited support path |
| J10 | Change a business | change number; later name, time zone, parameters, provider | short name can never change (say so at creation, already done) |
| J11 | Admins | today by command line (docs/09) | lost phone locks the only operator out: keep the written break-glass steps current |
| J12 | Review | Pilot review each week; Activity when something looks odd | future week; nothing measured yet |

## 4. Coverage: every use case

| Use case | Today | Plan | Slice |
|---|---|---|---|
| Sign in with TOTP, session expiry | yes; returns to /admin, not the page | return to the page asked for | A2 |
| Create a business and invite the first owner (UC16) | yes | keep | - |
| Re-send, withdraw, replace first owner invite | yes | keep, shown in Before going live | A1 |
| Know what is left before going live | no | checklist on the business page | A1 |
| Connect, change, repair the phone line (UC16) | yes | keep, regrouped | A1 |
| Disconnect a number | no | action with confirm | A3 |
| Publish and roll back the receptionist (UC17, SRS-14 P0) | no (owner publishes; no roll back) | admin publish and roll back, after the Phonic contract is checked | A5 |
| Activate, suspend, resume (SRS-14) | yes | Suspend moves under More | A1 |
| Find a business: list, search, filter | list only | search and status filter | A1 |
| See who needs the operator | partly, far down the page | Needs you above the list | A1 |
| Operations numbers, job heartbeats | yes, on the home page | own page | A1 |
| Failed webhooks and dead jobs (UC18) | no | read view with the row and its last error | A2 |
| Paused text senders | see only | Resume action | A3 |
| Incident fallback and test call (UC18) | Repair only | Disconnect, Resume, a test call step in the checklist | A3 |
| Setup fee refund | yes, per business | keep; one queue across businesses | A4 |
| Per-business billing: plan, payment state, minutes | no | Billing section | A4 |
| Approve overage | RPC, no screen | skip: overage is off (owner, 2026-12-11) | - |
| Provider keys: save, test, who and when | yes | keep | - |
| Go-live checklist (platform) | yes, on Provider keys | keep | - |
| Read the audit log | no | Activity page and per-business Activity | A2 |
| See a business's people | counts only | names and emails, if the panel agrees | A6 |
| Add or remove an admin, reset TOTP | command line | screen, after A6 ruling; break-glass doc now | A6 |
| Edit name or time zone | no | Settings section | A3 |
| Pilot review | yes | keep | - |
| Per-business parameters, provider choice, per-user permissions, price | no | platform spec session owns these; the Settings section is their home | A7 |
| Work as a business's admin (support access) | no (documented in docs/24) | banner, timer, audit; panel first | A7 |
| Archive or delete a business | no | wait for the owner's retention decision | later |
| Export a business's data | owners can export their own | skip for admin | - |
| Error and loading states for /admin | none | error boundary and loading file | A1 |

## 5. Build order

- **A1 Structure (no database change, standard lane).** Top bar that marks the current section; Businesses home with Needs you, search and status filter; Operations page; business page regrouped with Before going live and More; dates without a clock time in the list; error and loading files. Returning to the page you asked for after the code check waits for A2, because it changes a sign-in redirect. Does not edit `refund-card.tsx`.
- **A2 Read views (high-risk lane: new audited RPCs).** Activity log, failed jobs and webhooks.
- **A3 Actions.** Disconnect number, resume sender, edit name and time zone.
- **A4 Billing.** Per-business billing section, refund queue.
- **A5 Publish and roll back** (verify the Phonic contract first; changes live routing, so approval applies).
- **A6 People and admins** (panel: privacy).
- **A7 Platform spec items** (other session; owner for price).

Not built, with reasons: sort and paging (under 50 businesses), overage screen (overage is off), admin export (owners have it), archive (no retention rule yet).

## 6. For the owner
1. When a business stops paying: recommended, the console warns and the operator suspends by hand. No automatic suspension.
2. When a business leaves: recommended, Suspend only for now; agree a deletion rule before the first one leaves.
