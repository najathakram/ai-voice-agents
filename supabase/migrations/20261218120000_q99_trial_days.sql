-- Q99 PR2 (panel ruling O2 amended): the trial length is plan configuration. 0 means no trial and today's Checkout, unchanged;
-- the seeded plan stays 0 until the owner has proved a trial with a Stripe test clock. Column-only change: the table's RLS,
-- policy and grants (table level) already cover it.
alter table public.billing_plans
  add column trial_days integer not null default 0 check (trial_days between 0 and 30);
