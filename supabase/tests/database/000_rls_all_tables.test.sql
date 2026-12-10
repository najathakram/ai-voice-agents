-- One assertion: every table in the public schema has row level security on.
-- Vendored from supabase-test-helpers 0.0.6 (MIT, Copyright 2023 usebasejump.com; licence text in
-- LICENSE-supabase-test-helpers.md), function tests.rls_enabled(testing_schema). Source:
-- https://github.com/usebasejump/supabase-test-helpers/blob/main/supabase_test_helpers--0.0.6.sql
-- Change from the original: the original counts every pg_class entry that has a type (views included), so it
-- fails on our security_invoker views; here only ordinary and partitioned tables (relkind r, p) are counted.
begin;
create extension if not exists pgtap with schema extensions;
set search_path = public, extensions;

select plan(1);

select is(
  (select count(pc.relname)::integer
   from pg_class pc
   join pg_namespace pn on pn.oid = pc.relnamespace and pn.nspname = 'public'
   join pg_type pt on pt.oid = pc.reltype
   where pc.relkind in ('r', 'p') and relrowsecurity = false),
  0,
  'All tables in the public schema should have row level security enabled');

select * from finish();
rollback;
