# Launch metrics: how we know the launch is working

Status: PROPOSED 2026-12-18, needs owner review. Builds on `docs/26-measurement.md` (per-call and per-business
metrics, the pilot review) and keeps its principles: first-party data only, ids and enums never content, no metric
about a person, every success metric has a counter-metric, fewer than 20 cases are shown as "3 of 7", not a percentage.
This page adds the one thing docs/26 does not cover: the path of a **business** from the website to a second paid
month, counted across all businesses.

Nothing on this page adds a tracker, a cookie or a script. Every number below is a count of businesses, read from our
own tables or from the host's own request logs.

## The funnel
One business moves through seven steps. Each step is one observable record, so a business is either past it or not.

| # | Step | Definition (the record that proves it) | Source in this codebase | Instrumented today |
|---|---|---|---|---|
| 1 | Site visit | A request for a page on the oiee.io host | Vercel request logs for the project (host oiee.io). `src/proxy.ts` and `src/lib/site-host.ts` route the host; the site sends no analytics | **No** (see gap G1) |
| 2 | Sign-up | A business made by the sign-up flow: `tenants.signed_up_by` is set; audit `tenant.self_created` | `supabase/migrations/20261216220000_self_signup.sql` (`signup_create_business`), route `src/app/welcome/route.ts` | Yes. Sign-ups that never verified their email are `auth.users` rows with `email_confirmed_at` null and no business |
| 3 | Setup complete | Paid (step 6) **and** a receptionist published to callers (`agents.published_version is not null`; the audit row `knowledge.published` only records an approval) **and** an oiee number connected (`phone_numbers.forwarding_did` set; audit `phone_number.forwarding_set`) | `supabase/migrations/20261209000200_calls_and_inbox.sql` (`agents`), `20261215040000_publish_release.sql`; setup screen `src/modules/setup/steps.ts` | Yes, derived from three records. There is no single "setup finished" row |
| 4 | First call answered | First call for the business with `calls.status = 'completed'` and `disposition <> 'spam'` | `calls` (`20261209000200_calls_and_inbox.sql`); the stricter "first real customer call" is `private.first_real_call` (`20261215090000_refund_decision.sql`) | Yes. The plain count includes the owner's own test calls; use `first_real_call` when it matters |
| 5 | First booking | First appointment with `created_by_kind = 'receptionist'` that has an `appointment.confirmed` audit row (the `visits_booked` rule) | `public.visits_booked` (`20261215100000_p58_followups.sql`) | Yes. Only counts once booking is switched on for that business |
| 6 | First paid invoice | `billing_payments` row (one per subscription, the first invoice) that is not fully refunded (`amount_refunded_cents < amount_captured_cents`) | `src/modules/billing/events.ts` `recordFirstPaymentForInvoice`; platform alert `new_business_paid` | Yes |
| 7 | Retained month 2 | Paid (step 6) and a second `usage_periods` row for the subscription, with the subscription not `past_due`, `unpaid` or `canceled` 7 days after that period starts | `billing_subscriptions`, `usage_periods` (`20261212050000_billing.sql`) | **Partly** (see gap G2): renewal payments are not stored, so this is a proxy |

Steps 3 and 6 overlap on purpose: a business pays at the Go live step, then its number is connected.

## North star
**Live businesses: paying businesses whose receptionist completed at least one call from a real customer in the last
7 days, with no false-commitment flag in that week.**

It joins the money (the business pays) to the product (callers are being answered) and to honesty (nothing was
promised that should not have been). It is a count, read weekly, never a target for any one person. Inside each
business, docs/26's north star (share of overflow calls ending in a verified outcome) still applies.

A false-commitment flag is a `call_feedback` row (not withdrawn) with reason `promised_something`, `wrong_price`,
`wrong_information` or `booking_problem`.

## Launch metrics
| Metric | Definition | Instrumented | Counter-metric (must not get worse) |
|---|---|---|---|
| L1 Sign-up rate | Step 2 businesses / step 1 visits to the home page, per week | No (G1 for the denominator); the numerator is yes | Sign-ups that never verify their email; sign-ups closed by the owner before setup |
| L2 Setup completion | Step 3 / step 2, per sign-up week, read at 14 and 30 days | Yes (derived) | Days from sign-up to step 3 (median); questions to hello@oiee.io about setup (not counted in code, see G4) |
| L3 Time to first answered call | Median hours from step 6 to step 4 | Yes | Setup fee refunds (`setup_fee_refunds.state = 'succeeded'`): we did not answer a real call in time |
| L4 First booking | Step 5 / businesses with booking on, within 14 days of step 3 | Yes | Receptionist visits cancelled within 48 hours or marked no-show (pilot review `visits_cancelled_48h`, `visits_no_show`) |
| L5 Paid conversion | Step 6 / step 2, per sign-up week | Yes | Disputes (`billing_payments.disputed`); refunds |
| L6 Month-2 retention | Step 7 / step 6, per paid month | Partly (G2) | Cancellation stays one step in the Stripe portal: no save offers, no added steps (docs/26) |
| L7 Owner correction rate | False-commitment flags per 100 completed calls, all live businesses | Yes (`call_feedback`) | This is itself the product's counter-metric; it must not rise as businesses are added |
| L8 Calls left waiting | Callbacks not marked done after 24 hours, per live business | Yes (pilot review `callbacks_not_acted`) | Calls marked done and reopened within 7 days (`reopened_after_done`) |

## What we refuse to optimize
- **Sign-ups for their own sake.** A sign-up that never pays costs nothing to count and means little. L2 and L5 are read
  per sign-up week so a burst of empty sign-ups shows as a falling rate, not a win.
- **Paid conversion by pressure.** No countdowns, no "only today" prices, no hidden setup fee. The price shown on the
  site is the price charged.
- **Retention by friction.** Month-2 retention only counts if cancelling stayed one step away.
- **Answered calls by length.** Minutes are what a business pays for; a longer call is never a better call.

## How to read it
Weekly, by the platform admin, per sign-up week (a cohort), as counts with their n. With a handful of businesses a
month there is no statistics to do: read every business that stopped at a step, and ask the owner why. No A/B tests
until a step has hundreds of businesses a month (docs/26 learning plan).

The funnel can be read today with one query in the Supabase SQL editor as a platform admin (service role; returns
counts per week, no names, numbers or caller data):

```sql
with b as (
  select t.id, t.signed_up_by, date_trunc('week', t.created_at) as cohort
  from public.tenants t
)
select b.cohort,
  count(*) as businesses,
  count(*) filter (where b.signed_up_by is not null) as signed_up,
  count(*) filter (where p.paid_at is not null) as paid,
  count(*) filter (where p.paid_at is not null
    and exists (select 1 from public.agents ag where ag.tenant_id = b.id and ag.published_version is not null)
    and exists (select 1 from public.phone_numbers n where n.tenant_id = b.id and n.forwarding_did is not null)) as setup_complete,
  count(*) filter (where exists (select 1 from public.calls c where c.tenant_id = b.id
    and c.status = 'completed' and c.disposition <> 'spam')) as first_call,
  count(*) filter (where exists (select 1 from public.appointments ap where ap.tenant_id = b.id
    and ap.created_by_kind = 'receptionist'
    and exists (select 1 from public.audit_log a where a.tenant_id = b.id and a.action = 'appointment.confirmed'
                  and a.resource_id = ap.id::text))) as first_booking,
  -- A second period opens when Stripe rolls the period, paid or not (past_due too): check the subscription status by hand.
  count(*) filter (where (select count(*) from public.usage_periods u where u.tenant_id = b.id) >= 2) as month_2_started
from b
left join lateral (select min(bp.paid_at) as paid_at from public.billing_payments bp
  where bp.tenant_id = b.id and bp.amount_refunded_cents < bp.amount_captured_cents) p on true
group by b.cohort order by b.cohort;
```

The query counts every business, including those staff created by hand (`businesses`); `signed_up` is only the ones made
by the sign-up flow. For L2 and L5 use `businesses` as step 2 while customers are set up by hand, and leave test
businesses out by hand.

## Gaps, smallest first
| Id | Gap | Smallest fix | Cost |
|---|---|---|---|
| G1 | No site visit count | Read the Vercel project's request logs for host oiee.io, path `/` and `/auth/sign-up` on the app host, weekly. No script, no cookie. Bots inflate it, so treat it as an order of magnitude | No code. If the owner wants more, Vercel Web Analytics is cookieless but adds a script: an owner decision, because docs/26 rules out analytics scripts |
| G2 | Renewal payments are not stored: `recordFirstPaymentForInvoice` returns `not_first_invoice` for every later invoice | Write one audit row (`billing.renewal_paid`, invoice id only) in that branch, so month 2 is proved by a payment, not by a period opening | One small change in `src/modules/billing/events.ts` plus a test; a board item, not built here |
| G3 | No cross-business funnel screen | Use the query above. Only if it is read every week, turn it into a platform-admin RPC next to `platform_pilot_review` | None now |
| G4 | Setup questions sent by email are not counted | Count them by hand in the weekly review; do not read mail contents into the database | None |
| G5 | "Setup complete" has no single timestamp | Take the latest of the three proving records' times (audit `agent_release.published` and `phone_number.forwarding_set` `created_at`, `billing_payments.paid_at`) when L2 needs a duration | None |
