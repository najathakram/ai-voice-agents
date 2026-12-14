-- Q05 (migration 20261213140100): the inbox claim has a partial index on rows in flight, so it does not scan the table.
begin;
create extension if not exists pgtap with schema extensions;
set search_path = public, extensions;

select plan(2);

select has_index('public', 'webhook_inbox', 'webhook_inbox_lane_processing_idx', array['lane', 'locked_until'],
  'the claim has an index on lane and lease time');
select is((select pg_get_expr(i.indpred, i.indrelid) from pg_index i where i.indexrelid = 'public.webhook_inbox_lane_processing_idx'::regclass),
  '(state = ''processing''::inbox_state)', 'and it holds only rows in flight');

select * from finish();
rollback;
