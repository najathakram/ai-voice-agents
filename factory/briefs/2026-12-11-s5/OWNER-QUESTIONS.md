# S5 money questions parked for the owner (2026-12-11)

Each answer is one edit of the `billing_plans` row (or its seed in `supabase/migrations/20261212050000_billing.sql`); the build ships the recommended option as the default. Full boxes with costs: `decision.md` "Money boxes for the owner"; pricing follow-ups: `../2026-12-11-pricing/decision.md`.

| Box | Question | Default shipped (recommended) | Config field(s) |
|---|---|---|---|
| M1 | Prices and the plan | 599 setup, 299 a month, 1,000 minutes, 0.25 a minute over, one plan, test mode | `setup_cents`, `monthly_cents`, `allowance_minutes`, `overage_cents_per_minute` |
| M2 | What a billable minute is | completed calls, period total rounded up once, transfers full length, no disposition excluded | `rounding`, `excluded_dispositions` |
| M3 | Overage charging | off until turned on; meter and alerts always on | `overage_mode` |
| M4 | Alerts and failed payments | alerts at 80 and 100 percent; 7 grace days | `alert_thresholds`, `grace_days` |
| M5 | D4 amount and scope | setup line as paid plus its tax; subscription keeps running | `cancel_after_refund` |
| M6 | D4 clock and real call | 14 x 24 h from payment; first completed call of 10 s or more, not spam, non-member, after forwarding verified, whole history; pause does not extend | `refund_window_hours`, `min_real_call_seconds` (predicate body lands in S8) |
| M7 | Who refunds; failed refund | a platform admin approves; auto only after S8 and only when no real call; no automatic retry | `refund_mode`, `auto_approve_after_hours` |
| M8 | Returning customers | one setup fee and one D4 window per business, ever | `second_setup_fee` |
