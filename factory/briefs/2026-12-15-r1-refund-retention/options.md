# Options, written by the chair from pack.md before any seat scored (sha 4ec34c4)

A seat may amend an option ("A2 but ..."); say exactly what changes. Nothing is fixed yet.

## Chair checks on top of the pack (verified in the code)
- `forwarding_did` is written only by a service function (`phone_number_set_forwarding_service`), with an audit row. A call dialled straight to that number looks the same as a forwarded one: `calls.dialed_e164` is the number Phonic was reached on.
- `ended_live` and `canceled` are both terminal. A wrong `ended_live` tells the customer "Your first real customer call came in" and takes the promise away for good. A wrong `proposed` costs us at most one look by a person.
- `stepEligible` ends the window the moment the answer is `live`; it asks every 15 minutes from the day of payment, so the owner's own test call on day 1 can end it.
- A blanked call keeps started_at, duration, status and disposition; it loses the caller number. A deleted call leaves nothing (Q56 plans a marker).
- `usage_entries` keeps duration and call_id for completed calls in a billed period; a call with a usage entry is never deleted.
- `apply_call_snapshot` refills blank columns and re-inserts transcript turns when a provider event is replayed.
- Deleting one conversation at Phonic is open to every plan (`DELETE /v1/conversations/{id}`); the automatic retention policy there is Enterprise only.
- Spec row: BLOCKERS BLK-04 says "retention configurable" is our neutral default while the customer's facts are missing.

## Question A, the refund (money weights: Architect 20, Bug 40, User 15, Business 10, Red 15)
- **A0** Do nothing.
- **A1** Smallest: leave the seam at `unknown`; add Approve, Decline, Release on the admin business page; stop telling the customer at `proposed`. No predicate.
- **A2** Give `first_real_call` a three-answer body on columns that exist today. Two shapes:
  - **A2a** `live` is automatic: first completed call of at least min_real_call_seconds, not spam, from a number that is not one of the business's own known numbers. Everything else `none` or `unknown`.
  - **A2b** the function only sorts (`none`, or `unknown` plus the candidate call); a person confirms the first real call with one button, which moves the row to `ended_live`. Nothing ends by itself.
  Both add the admin buttons and change the words to the customer.
- **A3** Build the missing facts first (a forwarding-verified time, a list of test and member numbers, a spam mark), then the full M6 rule, automatic.
Questions every seat must answer for its top option: which facts make `live`, `none`, `unknown`; calls before payment; paused time; blanked or deleted calls; a withheld caller; spam (no writer today); a call still in progress or with no duration at the window end; may a wrong decline or wrong "live" be undone; what the customer is told at day 14.

## Question B, retention (weights chosen by the chair for an irreversible deletion: Architect 25, Bug 35, User 15, Business 10, Red 15)
- **B0** Delete nothing; only make the sentence in recording.ts true.
- **B1** Fixed periods for every business (recordings, then transcript with summary, then the caller's details on the call row), one batched step in the hourly maintenance job, the call row blanked and never removed, our copy and the Phonic copy both removed. No setting: the settings screen states the periods.
- **B2** B1 plus two choices the owner can change, each from a short list of allowed values, with a floor and a ceiling, a grace time before a shorter choice takes effect.
- **B3** Full removal of old call rows with everything attached, free number entry per data type, per-business.
Questions every seat must answer: the number of days for each type; floor and ceiling; who may change it; what holds a record back (open follow-up, open job or visit, open refund, unbilled usage, dispute); what stops a replayed event from bringing it back; order of deletes (Phonic, storage, database) and what happens when one fails; how the first run on old data is kept safe; what the screen says; whether leads, visits, customers, intents, notifications and texts are in scope now.
