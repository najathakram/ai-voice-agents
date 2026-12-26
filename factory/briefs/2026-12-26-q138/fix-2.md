# Fix brief: Q138, review round 2 (FAIL at b483f76b)

PHASE: Fix · Model and effort: Sonnet, high. The migration is not applied anywhere, so it is edited in place.

1. Blocking. `usage_book_calls` takes the newest subscription row. When a refused duplicate is canceled by a person, its
   canceled row is inserted as the newest, and every later call of the paying business would book nothing. Ruling, after a
   first try with the sort order (it failed once both rows are canceled): a subscription first seen as canceled never served
   anyone here, so it is never metered. The trigger keeps its `usage_start_at` null, on insert and when it is applied again
   as canceled while it is null. `usage_book_calls` and the job already skip such a row; the row choice stays as it was.
2. The lapse of a new incomplete checkout starts no earlier than the lapse of the canceled rows. In the trigger the
   `incomplete` branch adds: the intersection of `lapsed_during` over the business's other canceled rows
   (`pg_catalog.range_intersect_agg`), cut to start at `least(now(), new.usage_start_at)`, and nothing when there is no
   canceled row (the aggregate is null: coalesce to an empty multirange). A business is lapsed only while all its rows are.
3. Incomplete rows that exist when the migration runs: after the trigger is created,
   `update public.billing_subscriptions set status = status where status = 'incomplete';` lets the trigger record them.

Cases added: 18 paying, a duplicate applied as canceled, a later call counts, and one before it too, also after the paying one is canceled later;
19 a checkout whose period began before we recorded the cancellation: calls served before that record count.
