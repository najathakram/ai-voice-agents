# Cross answer, user advocate

## Concede
1. The B2 setting. I have no concrete harm from fixed 90 and 365 days before the first customer. BLK-04 is our note, not a ruling. B1 amended is now my top B. My 7 day grace, shorter period dialog, count box and Undo go with it.
2. A read-only card on Business settings is enough. Show it to owner and manager, under the form, only when deletion is on. No new section.
3. The "Kept until at least" line on each call and the reason list for closing a held refund. Not needed now.

## Still reject
1. Using `deleted` for expiry. With the Q56 policy, old calls would vanish from the list with no explanation. `expired` is required, and day 365 must also leave the row visible.
2. Saying "at most twice as long" for everything. Refund and dispute holds have no limit, so the card must say so.
3. An email only for "ended". A closed held refund (canceled) needs it too, because `held` promises a result. Templates hold one fixed line per kind (templates.ts:36-48), so use one neutral line for both and put the date on the Billing page. Dedupe key includes decided_at, so a reopened case can tell the owner again.
4. A dollar figure in `eligible`. The page shows the fee without tax, the refund includes tax (queries.ts:180-181, bill:696).

## Caller number, the honest sentence
- Settings card: "If a caller is saved as a customer, their name and number stay in Customers until an owner deletes them."
- Call page, customer linked: "The caller's number was removed from this call. It is still saved with the customer."
- Call page, no customer: "The caller's number was removed from this call."

## Refund, Billing page ({support} missing: "Contact us.")
- eligible: "If we do not answer a real customer call for you by {date}, we refund your setup fee in full." Detail: "Test calls from you or your team do not count. A real customer call before you paid does count. A person checks before we decide."
- proposed: "Your 14 days ended on {date}. A person is checking your calls. Nothing has been refunded yet. We will email you the result."
- ended: "We answered a real customer call for you on {date}, so the setup fee refund no longer applies." Detail: "Was it a test call? Contact us at {support} and we will check again."
- held: "Our team needs to check your setup fee refund. You do not need to do anything. We will email you the result."
- canceled: "We closed your setup fee refund and did not send a new refund." Detail: "Questions? Contact us at {support}."
- Before payment, beside the price: "Setup fee refunded in full if we do not answer a real customer call for you within 14 days of payment. If we already answered one before you pay, the refund does not apply." A lawyer should check this wording.

## New email and bell, ended or canceled
- Subject and bell name: "The result of your setup fee refund check"
- Line: "We checked your setup fee refund and no refund will be sent. See your Billing page for details. If you think this is wrong, contact us."

## Admin card, "Setup fee refund"
- proposed: "Waiting for your decision. {$amount} with tax. Paid {date}. 14 days ended {date}."
- List: "Calls that may be real ({n})". Row: date and time, length, result, then labels "Before payment", "No caller ID", "From the business's own number", "Details removed". No number, summary or transcript.
- No rows, result none: "No calls that count. A refund is due." No rows, unknown: "No calls to pick, but some calls could not be checked."
- Buttons: "Approve refund of {$amount}" and "No refund: this was a real call" (off until a call is picked, hint "Pick the call first").
- eligible: list and second button only. held: hold reason, the same list and second button, "Amount to refund", "Send back for approval", "Close without refund". ended or canceled: "Check again".
- Approve dialog: "Refund {$amount} to {business}?" Body: "We send it to Stripe at the next run, usually within 15 minutes. You cannot undo this here. The monthly plan keeps running." Buttons: "Cancel", "Refund {$amount}".
- No refund dialog: "End the refund for {business}?" Body: "You picked the call on {date, time}, {length}. The owner will be told we answered a real customer call. Only do this if you are sure it was not a test. You can check again later." Buttons: "Cancel", "End the refund".
- Stale: "Something changed while this page was open. Nothing was saved. Check the latest calls below and decide again." Clear the picked call and refresh.

## Settings card, "How long we keep call records" (read only)
"Recordings: 90 days. Summaries, transcripts and caller numbers on calls: 365 days. After that we delete them, and they cannot be brought back. The date, length and result of each call stay in your call list."
"If a call still needs follow up, or has an open job or visit, we keep its records longer, up to twice as long. During a refund check or a payment dispute we keep them until it is settled."
"If a caller is saved as a customer, their name and number stay in Customers until an owner deletes them."

## Expired call
- Recording (`expired`): "This recording was deleted. We usually keep recordings for 90 days." The `deleted` state says only "This recording was deleted."
- Summary and transcript, one card: "The summary and transcript were deleted. We usually keep them for 365 days."
- Heading: "Caller number removed". In place of Call back: the call page sentence above, with link "Open customer" when linked.
- These replace three false fallbacks: call-detail-view.tsx:115 and :129, call-actions.tsx:81.
