# S6 cross-examination (one round) 2026-12-10

All seats ranked O2 top. Each seat answers, once, the strongest objection another seat's file raises against it. Citations use pack.md's key (@M = 4d04470).

## Architect
**Objection (Bug, seat-bug.json O2 evidence; User TRUTH 3):** the invite email is sent after the RPC commits, so the two are not atomic, and "Invite sent" can be shown for an invite whose email never left.
**Answer: HOLDS, with an amendment.** A database transaction cannot cover an outside mailer. Sending inside the RPC means HTTP from SQL or an unrecorded outcome (L-027, pack.md:138). The rule is still one home per write. `invitation_create` commits the row and its audit entry (L-010, house pattern 0300:30-67), and the send route then runs as a separate step whose outcome is recorded. The amendment is that `invitations` gains `last_sent_at` and `last_send_error`, written by a service RPC after each send attempt. An unknown outcome stays unknown, so the UI says "Invite saved. The email did not send. Resend", never "sent". Resend reuses the open row, so no duplicate invite.

## Bug skeptic
**Objection (Business, seat-business.json risks[0]; User giveUp):** shipping a pause screen whose routing says "Not connected yet" leaves D3 unfinished. D3 promises that "paused calls go to the owner's own voicemail" (OWNER-DECISIONS.md:7 @M), and the first owner will assume vacation mode works.
**Answer: HOLDS, with an amendment.** Our app sees a call only after it ends (pack.md:91a) and live routing needs owner approval (CLAUDE.md), so S6 has no provable lever. A stored pause that claims an effect is the actual defect. My test `settings-pause.test.ts` "banner never says voicemail until routing is applied" makes the honest wording the release check. The amendment has two parts. First, C01-S2-P3 does not close on S6. TASKS.csv:29 stays open with D3 marked "routing: S3/S8", so the ledger cannot report D3 done. Second, the pause switch stays usable but is labelled with the amber "not active yet" state on first use, so nobody pauses without seeing that line.

## User advocate
**Objection (Architect, seat-architect.json risks[2]):** my first-visit `/admin` screen ("Set up two-step sign-in", QR code, "Turn on") lets anyone already in `platform_admins` enrol a factor at aal1. A phished admin password then becomes an attacker-owned TOTP factor. No lost-device path exists either (TRUTH 8).
**Answer: AMENDS.** Under the new rule, a person is added to `platform_admins` only after their factor is verified, by operator runbook plus a pgTAP test (Architect's amendment). `/admin` then shows only the verify screen ("Enter the 6-digit code..."). An admin row with no factor sees "Admin access is not set up yet. Ask the platform owner to finish your setup." and has no way to enrol. Per TRUTH 8, no lost-device or "ask another admin to reset" text until an audited reset path exists (LATER). Other screens stay as specified.

## Business
**Objection (option d; the seat's own money answer at seat-business.json moneyQuestions[1]):** invite emails depend on custom SMTP with SPF/DKIM on a real domain. That is a hosting item outside the code, and it blocks onboarding the first customer (docs/09-operations.md:6 "Create tenant and invite owner").
**Answer: HOLDS on the recommendation, AMENDS the path.** The built-in mailer is not fit for a customer: it is rate-limited, lands in spam, and its invite template is still unwritten (config.jsonc:287-290 @M). Custom SMTP remains the recommended provider, and it is a money and hosting box for the owner, not the panel. The code must not depend on it to onboard one owner. The amendment is a release precondition, "SMTP plus sender domain approved", listed with an owner and a date on the S6 checklist. If that item is not ready on onboarding day, the platform admin "invite first owner" flow can show the Supabase-generated invite link once, audited, so the operator can hand it to the first owner. Its contract is verified in provider-contracts.md first. The fallback is operator-only.

## Surviving amendments
1. `invitations.last_sent_at` and `last_send_error` are recorded by a service RPC. The UI says "saved, email did not send, Resend" and never claims an unproven send (Architect, plus User TRUTH 3).
2. C01-S2-P3 and D3 stay open with the note "routing: S3/S8". The pause UI shows "not active yet" until the applied state matches the desired state, and a test enforces it (Bug, User, Business).
3. `platform_admins` is granted only after a verified TOTP factor. `/admin` offers verify only. There is no self-enrol at aal1 and no lost-device copy until an audited reset path exists (User, adopting Architect risk 3).
4. SMTP and the sender domain are an owner-dated release precondition. An audited, verified-contract, admin-only "copy first-owner invite link" fallback means onboarding does not block on it (Business).

## Disagreements that remain
- **Desired-state storage:** options.md:44-46 stores desired and applied state in `receptionist_routing`. Architect stores applied state only and computes desired from `receptionist_paused_at(now())`. Bug and User want a visible "Pausing" state, which needs either a stored desired state or the computed one. Unresolved; chair rules.
- **Delivery shape:** Architect plans six briefs, with B6 waiting for P26. Bug wants team plus aal2 to land first and accepts that the six parts will not land together. Business needs admin "create tenant plus invite first owner" early for onboarding. All three agree on order (B1 and B2 before B4), but not on whether S6 counts as done before B6.
- **Pause and money:** Business wants a pause billing rule (full fee, recommended) answered before the pause screen says anything about money. The other seats are silent. Owner money question, not panel.
- **Resume during a scheduled pause:** Architect's `resume_now` ends any active scheduled row. Bug's test expects resume to clear the pause while ending a scheduled pause leaves a manual one in place. These agree, but options.md:41-47 is still silent, so the builder spec must state the rule.
