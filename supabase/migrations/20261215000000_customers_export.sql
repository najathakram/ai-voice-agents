-- P56 | Customers CSV export: the one audited write behind the Export button on Customers.
-- Same shape as calls_export_record (20261212040500): the route /api/exports/customers reads the customers through the
-- member's own session (RLS), then calls this with the number of rows it is about to send; the file is sent only after
-- this returns ok (L-010).
--
-- Rules kept: owner and manager only; staff, other businesses, unknown ids and suspended businesses all answer
-- {error:'not_found'}; the audit row holds the view enum and the row count only, never the search words, names or numbers.
--
-- Answers:
--   {ok:true}
--   {error:'not_found'}   not an owner or manager of this tenant (or no such tenant, or suspended)
--   {error:'invalid'}     a view other than needs, all or search, or a count outside 0 to 5000

create or replace function public.customers_export_record(p_tenant_id uuid, p_view text, p_count integer)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid uuid := auth.uid();
begin
  if v_uid is null then
    raise exception 'not authenticated' using errcode = '42501';
  end if;
  if p_tenant_id is null
     or not private.has_role(p_tenant_id, array['owner', 'manager']::public.member_role[]) then
    return jsonb_build_object('error', 'not_found');
  end if;
  if p_view is null or p_view not in ('needs', 'all', 'search') or p_count is null or p_count < 0 or p_count > 5000 then
    return jsonb_build_object('error', 'invalid');
  end if;

  perform private.write_audit(p_tenant_id, v_uid, 'user', 'customers.exported', 'customers', null,
    jsonb_build_object('view', p_view, 'count', p_count));
  return jsonb_build_object('ok', true);
end;
$$;
revoke all on function public.customers_export_record(uuid, text, integer) from public, anon;
grant execute on function public.customers_export_record(uuid, text, integer) to authenticated;
