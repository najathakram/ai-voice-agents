-- Q34: contact_merge locks the merged contact's calls lowest id first. It read them with an unlocked array_agg and then
-- UPDATEd them in the order the plan scanned the table, while the hold sweep and contact_unmerge lock calls in id order:
-- with a table scan, two lock orders (40P01). The only change is the v_calls select; every other line is as it was in
-- 20261209000400_customers.sql. Lock order: contacts (id order), then calls (id order), the order the sweep and unmerge use.
create or replace function public.contact_merge(p_tenant_id uuid, p_from_id uuid, p_into_id uuid)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid uuid := auth.uid();
  v_from public.contacts;
  v_into public.contacts;
  v_calls uuid[];
  v_leads uuid[];
  v_events uuid[];
  v_filled text[] := '{}';
begin
  if v_uid is null then
    raise exception 'not authenticated' using errcode = '42501';
  end if;
  if p_from_id is null or p_into_id is null or p_from_id = p_into_id then
    raise exception 'invalid merge' using errcode = '22023';
  end if;
  if not private.has_role(p_tenant_id, array['owner', 'manager']::public.member_role[]) then
    return false;
  end if;
  -- Lock in a fixed order so two merges cannot deadlock.
  perform 1 from public.contacts
  where tenant_id = p_tenant_id and id in (p_from_id, p_into_id) order by id for update;
  select * into v_from from public.contacts where id = p_from_id and tenant_id = p_tenant_id;
  if not found then
    return false;
  end if;
  select * into v_into from public.contacts where id = p_into_id and tenant_id = p_tenant_id;
  if not found then
    return false;
  end if;
  if v_from.merged_into_id is not null or v_into.merged_into_id is not null then
    raise exception 'already merged' using errcode = '22023';
  end if;

  v_calls := array(select id from public.calls where tenant_id = p_tenant_id and contact_id = p_from_id order by id for no key update);
  select coalesce(array_agg(id order by id), '{}') into v_leads
    from public.leads where tenant_id = p_tenant_id and contact_id = p_from_id;
  select coalesce(array_agg(id order by id), '{}') into v_events
    from public.contact_events where tenant_id = p_tenant_id and contact_id = p_from_id;

  update public.calls set contact_id = p_into_id where tenant_id = p_tenant_id and id = any (v_calls);
  update public.leads set contact_id = p_into_id where tenant_id = p_tenant_id and id = any (v_leads);
  update public.contact_events set contact_id = p_into_id where tenant_id = p_tenant_id and id = any (v_events);

  select array_remove(array[
    case when v_into.name is null and v_from.name is not null then 'name' end,
    case when v_into.email is null and v_from.email is not null then 'email' end,
    case when v_into.address is null and v_from.address is not null then 'address' end], null)
    into v_filled;

  update public.contacts
  set name = coalesce(v_into.name, v_from.name),
      email = coalesce(v_into.email, v_from.email),
      address = coalesce(v_into.address, v_from.address)
  where id = p_into_id and tenant_id = p_tenant_id;
  update public.contacts set merged_into_id = p_into_id, merged_at = now()
  where id = p_from_id and tenant_id = p_tenant_id;

  perform private.add_event(p_tenant_id, p_into_id, null, 'merged', null,
    jsonb_build_object('from_id', p_from_id, 'into_id', p_into_id, 'call_ids', to_jsonb(v_calls),
      'lead_ids', to_jsonb(v_leads), 'event_ids', to_jsonb(v_events), 'filled', to_jsonb(v_filled)), v_uid);
  perform private.write_audit(p_tenant_id, v_uid, 'user', 'contact.merged', 'contact', p_into_id,
    jsonb_build_object('from_id', p_from_id, 'into_id', p_into_id, 'filled', to_jsonb(v_filled)));
  return true;
end;
$$;
