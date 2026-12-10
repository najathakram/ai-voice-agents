# Slice S1: Customers (contacts, jobs, notes, history)

Requirements: SRS-10, UC11, docs/03-data.md (contacts / leads), docs/16-erp-crm.md (CSV export comes in a later slice).
Read `RULES.md` in this folder first. This slice has three packages built one after another: P1 (database and server),
P2 (screens), P3 (browser tests, screenshots, notes). Do only the package you were given.

## Words
- The screens say **Customers** and **Jobs**. The database says `contacts` and `leads` (docs/03).
- A contact is a person or company with a phone number. A lead is one job that contact asked about. A contact can have
  several leads. The contact's **current job** is its newest lead whose stage is not `won` or `lost`; if none, its newest lead.
- Stages, in order: `new`, `contacted`, `visit_booked`, `quoted`, `won`, plus `lost` (off the main line).
  Labels: New, Contacted, Visit booked, Quoted, Won, Lost.

## P1: database and server

### Migration `supabase/migrations/20261209000400_customers.sql`
Tables (all with `tenant_id`, `unique (tenant_id, id)`, `created_at`, `updated_at` trigger, RLS on, SELECT-only for
`authenticated` through `private.is_member(tenant_id)`, nothing for `anon`, truncate forbidden like the others):

- `contacts`: `id`, `tenant_id`, `name text` (1 to 120 chars, nullable: unknown stays null), `phone_e164` (same regex
  as `calls.caller_e164`, nullable), `email` (nullable, simple shape check, max 254), `address text` (max 300, nullable),
  `merged_into_id uuid` (composite FK to contacts, nullable), `merged_at`.
  Partial unique index on `(tenant_id, phone_e164)` where `phone_e164 is not null and merged_into_id is null`.
- `leads`: `id`, `tenant_id`, `contact_id` (composite FK), `source_call_id` (composite FK to calls, nullable),
  `stage text` check in the six values, default `new`, `scope text` (max 2000), `site_address text` (max 300),
  `timeline text` (max 200), `budget_note text` (max 200) (caller statements, never inferred; all nullable),
  `assigned_user_id uuid` (FK `(tenant_id, assigned_user_id)` to `memberships (tenant_id, user_id)`, nullable),
  `next_step text` (max 200, nullable), `next_step_due date` (nullable), `closed_at`.
  Index `(tenant_id, contact_id, created_at desc)`.
- `contact_events` (the history): `id`, `tenant_id`, `contact_id` (composite FK), `lead_id` (composite FK, nullable),
  `kind text` check in (`note`, `stage_changed`, `details_changed`, `next_step_set`, `next_step_done`, `assigned`,
  `merged`, `unmerged`, `call_linked`, `job_created`), `body text` (max 2000, only for `note`), `meta jsonb` (ids and
  enum values only), `actor_user_id`, `edited_at`, `deleted_at`. Index `(tenant_id, contact_id, created_at desc)`.
- `calls`: add `contact_id uuid` with a composite FK to contacts, and an index `(tenant_id, contact_id)`.

Functions. All `SECURITY DEFINER`, `set search_path = ''`, audited in the same transaction, return a small result
(id or boolean), same answer for unknown id and another tenant's id. "Member" means `private.is_member`; "lead roles"
means `private.has_role(p_tenant_id, array['owner','manager'])`.

| Function | Who | What |
|---|---|---|
| `contact_save(p_tenant_id, p_contact_id, p_name, p_phone_e164, p_email, p_address)` | member | Create (id null) or update. Trims text, empty becomes null. A phone already used by another live contact raises SQLSTATE `23505` with message `phone_in_use`. Writes a `details_changed` event whose meta lists only the changed field NAMES. |
| `lead_create(p_tenant_id, p_contact_id, p_scope)` | member | New job at stage `new`; `job_created` event. |
| `lead_set_stage(p_tenant_id, p_lead_id, p_stage)` | member | Sets stage; sets `closed_at` when `won` or `lost`, clears it otherwise; `stage_changed` event with from and to. |
| `lead_set_next_step(p_tenant_id, p_lead_id, p_text, p_due)` | member | Sets or clears (both null) the next step; `next_step_set` event. |
| `lead_complete_next_step(p_tenant_id, p_lead_id)` | member | Returns the completed text and due date as jsonb, clears both, `next_step_done` event (meta: due date only). Returns null when there was no next step. |
| `lead_assign(p_tenant_id, p_lead_id, p_user_id)` | member | `p_user_id` null clears. Must be an active member of the tenant, else SQLSTATE `22023`. `assigned` event. |
| `lead_save_details(p_tenant_id, p_lead_id, p_scope, p_site_address, p_timeline, p_budget_note)` | member | `details_changed` event with changed field names. |
| `contact_note_add(p_tenant_id, p_contact_id, p_lead_id, p_body)` | member | Returns the event id. |
| `contact_note_edit(p_tenant_id, p_event_id, p_body)` | author, or lead roles | Sets `edited_at`. Only `kind = 'note'` and not deleted. |
| `contact_note_delete(p_tenant_id, p_event_id)` / `contact_note_restore(...)` | author, or lead roles | Soft delete (`deleted_at`) and restore. |
| `contact_merge(p_tenant_id, p_from_id, p_into_id)` | lead roles | Moves the calls, leads and events of `from` to `into`, sets `from.merged_into_id` and `merged_at`, writes a `merged` event on `into` whose meta holds `from_id` and the arrays of moved `call_ids`, `lead_ids`, `event_ids`. Refuses when the ids are equal or either is already merged. Fills empty fields of `into` (name, email, address) from `from`, and records which ones in meta `filled`. |
| `contact_unmerge(p_tenant_id, p_from_id)` | lead roles | Reverses the newest `merged` event for `from`: moves the listed rows back, clears the fields listed in `filled` (only if unchanged since), clears `merged_into_id`, writes `unmerged`. Refuses if `from`'s phone is now used by another live contact (`phone_in_use`). |
| `link_call_contact(p_tenant_id, p_call_id)` | service role only | If the call has a number that is not withheld and no `contact_id`: find the live contact with that number in the tenant or create one (name null), set `calls.contact_id`, write `call_linked`. If the call's disposition is `lead_captured`, `callback_requested` or `booked` and the contact has no job with stage other than `won` or `lost`, create a job with `source_call_id`. Running it twice changes nothing the second time. Audit actor kind `service`. |

`src/modules/calls/process.ts`: after `apply_call_snapshot` succeeds, call `link_call_contact` for that call. A failure
there must not lose the call: it is retried with the inbox row like any other transient error. Look up the call id
the way the file already allows; if the snapshot function does not return it, select it by
`(provider, provider_conversation_id)`.

### Module `src/modules/customers/`
- `types.ts`: stage list, labels, row types.
- `triage.ts` (pure, no imports from server code): `customerNeedsYou(lead, todayIso)` is true when the job is open
  (not `won` / `lost`) and either `next_step_due <= today`, or stage is `new` and there is no next step.
  Export the matching PostgREST filter builder the way `src/modules/calls/triage.ts` does, and `currentLead(leads)`.
- `queries.ts`: `listCustomers(client, tenantId, { filter: 'needs' | 'all', q, today, limit })` (search by name,
  case-insensitive, or by 3 or more digits of the phone; merged contacts never listed; newest activity first; 50 rows
  and a `truncated` flag; a `needsCount`), `getCustomer(client, tenantId, contactId)` (contact, jobs, history without
  deleted notes, linked calls newest first, member display names for "Looked after by"), `listMembers`. Client injected
  as in `queryToday`, with thin wrappers that create the server client.
- `actions.ts` (`"use server"`): one action per function above except `link_call_contact`. Zod first, then
  `requireRole` / `requireMembership`, then the RPC. Return `{ ok: true, ... }` or `{ ok: false, code }` where `code`
  is one of `invalid`, `phone_in_use`, `forbidden`, `not_found`, `failed`. `revalidatePath('/customers')`.
  Phone input accepts what a person types ("(512) 555-0142", "512 555 0142", "+1 512 555 0142") and normalises to
  E.164 assuming +1 when 10 digits; put `normalizePhone` in `src/lib/format.ts` beside `formatPhone` with unit tests.

### Tests for P1
- pgTAP `supabase/tests/database/004_customers.test.sql`: RLS on and select-only; another tenant's member sees and
  changes nothing; staff cannot merge; `phone_in_use`; merge then unmerge returns every row to where it was;
  `link_call_contact` is idempotent and is not callable by `authenticated`; every write leaves exactly one audit row
  and no audit row contains note text.
- Unit: `customers-triage.test.ts` (table of cases including the due-today boundary and closed jobs),
  `normalizePhone` cases (valid, too short, letters, already E.164).
- Integration `tests/integration/customers.test.ts` (member session): full life of one customer through the RPCs;
  `listCustomers` filter, search by name and by digits, tenant scope; an ingested synthetic call fixture ends up
  linked to a contact and, for a callback disposition, to a new job; replaying the same event changes nothing.

Gates for P1: lint, typecheck, unit, integration, build, env exposure, pgTAP. No E2E in P1.

## P2: screens (built after P1 is verified)
Route `/customers` in `src/app/(app)/customers/page.tsx`, components in `src/components/customers/`. Same shape as the
Today page: server page reads `?filter=needs|all&q=&c=<uuid>`, list on the left, detail pane on the right from `lg`
up, full-screen detail below `lg` with "Back to customers". Reuse `QueueToast`, `todayHref`-style URL helper, the
`motion.ts` helpers, and the status wrapper pattern from `today-queue.tsx`. Design reference (behaviour and wording,
not code): `.scratch/canvas/project/Customers.dc.html` and `PhoneCustomers.dc.html` in the repository root
(`C:\ClaudeCode\ai-voice-agents\.scratch\canvas\project\`).

- Header: "Customers", count line "N need you today". Chips "Needs you today" (with count) and "All". Search box
  "Name or number"; a search looks through all customers whatever chip is on, shows "N matches in all customers"
  ("More than 50 matches" when truncated) and "Clear search".
- Row: name (or the formatted number when the name is unknown, with "Name not known yet"), stage badge of the
  current job, next step and its due date ("Due today", "Overdue since Dec 4", "Due Dec 12"), who looks after it.
- Detail: name, number (a `tel:` link "Call"), email, address; "Edit details" opens a dialog (name, phone, email,
  address) with inline validation: "Enter a name", "That number is too short", and for `phone_in_use`:
  "Another customer already has that number. Merge them instead." with the merge control visible to owner and manager.
- Job card for the current job: stage stepper (five steps as buttons, plus "Mark lost" / "Reopen"), what they want
  (scope, site address, timeline, budget as said by the caller, each "Not known yet" when null, editable), next step
  (text and date, "Done" button, quick picks "Call back", "Send quote", "Book a visit"), "Looked after by" (select of
  members, "Nobody yet"). "New job" button creates another job; older jobs listed collapsed below.
- History: newest first; calls link to `/calls/<id>`; notes can be edited and deleted by their author (and by owner
  or manager); system lines read as sentences ("Stage changed from New to Contacted", "Next step done", "Merged with
  (555) 010-0142"); an add-note box with a Save button (Ctrl+Enter also saves).
- Merge (owner, manager): "Merge with another customer" opens a searchable picker, then a confirm step that says in
  plain words what happens ("Their calls, jobs and notes move to <name>. You can undo this.").
- Every change shows a toast with Undo for 8 seconds: stage, next step, done, assignment, details, note add / edit /
  delete, merge (Undo calls `contact_unmerge`). Undo of a note add deletes it; undo of a delete restores it. A failed
  save says "That did not save. Try again." and puts the old value back.
- Call detail (`src/components/calls/call-detail-view.tsx`): when the call has a contact, show "Customer: <name or
  number>" linking to `/customers?c=<id>`.
- Nav (`src/components/app-shell/nav.ts`): add Customers (lucide `Users`), `mobile: true`, after Calls.
- Loading skeleton, empty states ("No customers yet. They appear here after their first call."; "Nobody needs you
  today."; "No customers match."), and the error boundary already in the group.

Gates for P2: lint, typecheck, unit, integration, build, env exposure.

## P3: browser tests, screenshots, notes (after P2 is verified)
- Seed in `tests/e2e/global-setup.ts` / `world.ts`: per project its own customers (one needing attention today, one
  not, one duplicate pair for merge, one with a linked call), all 555-01xx numbers. Reset per test like
  `resetFollowUp` does.
- `tests/e2e/customers.spec.ts`: list and chips; search by name and by digits from the "Needs you today" chip; stage
  change and Undo; next step set, Done and Undo; note add, edit, delete and Undo each; edit details with each
  validation message; duplicate number points to merge; merge and Undo as owner; staff sees no merge control and the
  action refuses when called; keyboard only path through list, detail, a stage change and Undo; focus never on
  `<body>` after a toast action; reduced motion; second tenant sees none of it; axe with no serious or critical
  violations; mobile project: detail opens full screen and Back returns to the list.
- `tests/e2e/screenshots.spec.ts`: add `/customers` and `/customers?c=<id>` at 360, 390, 430, 768, 1280, 1440 with
  the overflow check, plus geometric checks at 768 for the chips and search row (one line each, no overlap).
  `CAPTURE_EVIDENCE=1` writes `factory/evidence/screenshots/C01-customers/`.
- `docs/adr/ADR-004-customers.md` (short: contacts and leads, current job rule, merge and unmerge, why writes are RPCs).
- Run every gate including E2E and pgTAP last. Leave port 3100 free.
