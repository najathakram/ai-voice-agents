# Cross round: Business seat (read at 4ec34c4; nothing run)

## 1. Periods: I concede both, 90 and 365
- 90 days for the recording: conceded. One Phonic delete removes audio and transcript, and a longer period keeps callers' voices at a third party. Our transcript answers most "what did you say" questions. Condition: never delete at Phonic until our full transcript is stored (`has_full_snapshot`).
- 365 days for text: conceded as the starting number. Who could be hurt: a roofer or heating firm with a one-year workmanship warranty. Call in March, work in May, claim the next April: the words of the call are gone. The job, visit, customer and call row remain, so they lose the wording, not the history.
- Why I can accept it: nothing written expires until a year after the first real call, so we can lengthen it before anyone loses anything. Ask the first customer for their warranty length (BLK-04 already lists the retention period as an open customer fact).
- Correction: my "deleted" state for expired recordings was wrong given the new Q56 policy. `expired` is right.

## 2. "When in doubt, refund": I keep it, with limits
- Never turns forwarding on: that is not farming. D4 literally promises this refund. They still paid the $299 month, which is not refunded (M5), so the most we lose is the $599 fee and our setup work.
- Only test calls: we took no real call, so D4 also says refund. The admin sees the candidates and can ask the owner.
- One fee per business is enough for now: one refund row per tenant (billing.sql:237), and only a platform admin can create a business (20261213030000_platform_admin.sql:170-199). The gap is the same person returning under a new name; a person creating the business should look for that. No code.
- Limit: doubt means we looked and cannot tell. It must not mean nobody looked, and it never approves by itself.

## 3. Confirm on day 2: conceded, drop it
- It buys only an earlier "your refund no longer applies", which is no gift to the customer, and no saved minutes. It adds a way to end a promise early by mistake.
- Confirm from `proposed` and `held` only. Remove `eligible` from `billing_confirm_first_call`. Reopen can still go to `eligible`; the job proposes again.
- Cost I accept: a live customer reads the conditional refund sentence until day 14. It stays true.

## 4. Real call before payment: the owner must confirm
- The Billing page sentence is needed but not enough alone. Today the page before payment shows only the prices (copy.ts:140). Put the same sentence in the service agreement and say it in the sales call. A lawyer confirms the agreement wording.
- D4 can be read both ways. "No refund once live" supports no refund. "Not taken a real call within 14 days of payment" can favour the customer if the only real call came before payment. M6 chose the first reading, but it sits in OWNER-QUESTIONS.md as a parked question with a shipped default, and I found no recorded owner answer at this sha. This is a money rule, so ask the owner one yes or no question.
- Until the answer: label such calls "before payment", and do not let a before-payment call alone end the refund. Hold that row for the owner. This does not block the rest of the build.

## Still rejected
- Any automatic `live` (A2a), B3, and a bare "not approved" to a customer.
- Plain silence at `proposed`: the platform admin alert and a waiting count on /admin must both exist.
- Any screen sentence about periods before deletion is switched on.
