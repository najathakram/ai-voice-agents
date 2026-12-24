-- Q165: a merge moved calls, jobs and history lines to the kept customer but not the visits, so a later cancel or move
-- was written on the hidden one. contact_merge now moves the visits and records their ids; contact_unmerge moves the
-- recorded ones back. Both are re-created whole (from 20261213150000 and 20261211000700); only the visit lines are new,
-- and grants stay as they are. Lock order in both: contacts, the people of those visits, the visits, the calls, each by id.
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
  v_visits uuid[];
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

  -- The people of the visits are locked before the visits: a calendar reconnect or a new hold takes the person first. A
  -- move or cancel of one of these visits takes its customer first and so waits above.
  perform 1 from public.staff s
  where s.tenant_id = p_tenant_id
    and s.id in (select a.staff_id from public.appointments a where a.tenant_id = p_tenant_id and a.contact_id = p_from_id)
  order by s.id for no key update;
  v_visits := array(select id from public.appointments where tenant_id = p_tenant_id and contact_id = p_from_id order by id for no key update);
  v_calls := array(select id from public.calls where tenant_id = p_tenant_id and contact_id = p_from_id order by id for no key update);
  select coalesce(array_agg(id order by id), '{}') into v_leads
    from public.leads where tenant_id = p_tenant_id and contact_id = p_from_id;
  select coalesce(array_agg(id order by id), '{}') into v_events
    from public.contact_events where tenant_id = p_tenant_id and contact_id = p_from_id;

  update public.appointments set contact_id = p_into_id where tenant_id = p_tenant_id and id = any (v_visits);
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
      'lead_ids', to_jsonb(v_leads), 'event_ids', to_jsonb(v_events), 'filled', to_jsonb(v_filled),
      'appointment_ids', to_jsonb(v_visits)), v_uid);
  perform private.write_audit(p_tenant_id, v_uid, 'user', 'contact.merged', 'contact', p_into_id,
    jsonb_build_object('from_id', p_from_id, 'into_id', p_into_id, 'filled', to_jsonb(v_filled)));
  return true;
end;
$$;

create or replace function public.contact_unmerge(p_tenant_id uuid, p_from_id uuid)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid uuid := auth.uid();
  v_from public.contacts;
  v_into public.contacts;
  v_into_id uuid;
  v_meta jsonb;
  v_calls uuid[];
  v_leads uuid[];
  v_events uuid[];
  v_visits uuid[];
  v_filled text[];
  v_later_calls uuid[];
  v_moved_leads uuid[];
begin
  if v_uid is null then
    raise exception 'not authenticated' using errcode = '42501';
  end if;
  if not private.has_role(p_tenant_id, array['owner', 'manager']::public.member_role[]) then
    return false;
  end if;
  -- Learn the partner without a lock, then lock both contacts in id order (the order contact_merge uses).
  select c.merged_into_id into v_into_id from public.contacts c where c.id = p_from_id and c.tenant_id = p_tenant_id;
  if v_into_id is null then
    return false;
  end if;
  perform 1 from public.contacts
  where tenant_id = p_tenant_id and id in (p_from_id, v_into_id) order by id for update;
  select * into v_from from public.contacts where id = p_from_id and tenant_id = p_tenant_id;
  if not found or v_from.merged_into_id is distinct from v_into_id then
    return false;
  end if;
  select * into v_into from public.contacts where id = v_into_id and tenant_id = p_tenant_id;
  -- Unmerge is the reverse of merge, in order: the customer it was merged into must not be merged itself.
  if v_into.merged_into_id is not null then
    raise exception 'merge_order' using errcode = '55000';
  end if;

  select e.meta into v_meta from public.contact_events e
  where e.tenant_id = p_tenant_id and e.kind = 'merged' and e.meta ->> 'from_id' = p_from_id::text
  order by e.created_at desc, e.id desc limit 1;
  if v_meta is null then
    return false;
  end if;

  v_calls := array(select x::uuid from jsonb_array_elements_text(v_meta -> 'call_ids') x);
  v_leads := array(select x::uuid from jsonb_array_elements_text(v_meta -> 'lead_ids') x);
  v_events := array(select x::uuid from jsonb_array_elements_text(v_meta -> 'event_ids') x);
  -- None in a record written before visits moved.
  v_visits := array(select x::uuid from jsonb_array_elements_text(v_meta -> 'appointment_ids') x);
  v_filled := array(select x from jsonb_array_elements_text(v_meta -> 'filled') x);

  -- Calls that came in after the merge from the merged customer's own number were linked to the live one.
  v_later_calls := case when v_from.phone_e164 is null then '{}'::uuid[] else array(
    select k.id from public.calls k
    where k.tenant_id = p_tenant_id and k.contact_id = v_into.id and k.caller_e164 = v_from.phone_e164
      and not (k.id = any (v_calls))
      and exists (select 1 from public.contact_events e
                  where e.tenant_id = p_tenant_id and e.kind = 'call_linked' and e.contact_id = v_into.id
                    and e.meta ->> 'call_id' = k.id::text and e.created_at > v_from.merged_at)) end;

  -- The visits that are still here: their people first, then the visits, then the calls (the order contact_merge takes).
  perform 1 from public.staff s
  where s.tenant_id = p_tenant_id
    and s.id in (select a.staff_id from public.appointments a
                 where a.tenant_id = p_tenant_id and a.contact_id = v_into.id and a.id = any (v_visits))
  order by s.id for no key update;
  perform 1 from public.appointments a
  where a.tenant_id = p_tenant_id and a.contact_id = v_into.id and a.id = any (v_visits) order by a.id for no key update;
  -- The calls that move back are locked first, lowest id first: the order the hold sweep uses (P19, no cycle between the two).
  perform 1 from public.calls k where k.tenant_id = p_tenant_id and (k.id = any (v_calls) or k.id = any (v_later_calls)) order by k.id for no key update;
  -- Only rows that still sit on the contact they were merged into move back.
  update public.appointments set contact_id = p_from_id
  where tenant_id = p_tenant_id and contact_id = v_into.id and id = any (v_visits);
  update public.calls set contact_id = p_from_id
  where tenant_id = p_tenant_id and contact_id = v_into.id and (id = any (v_calls) or id = any (v_later_calls));
  with moved as (
    update public.leads set contact_id = p_from_id
    where tenant_id = p_tenant_id and contact_id = v_into.id
      and (id = any (v_leads) or source_call_id = any (v_later_calls))
    returning id)
  select coalesce(array_agg(id), '{}'::uuid[]) into v_moved_leads from moved;
  -- A job's later history (stage changes, notes written on the job) follows the job, and a visit's lines follow the visit.
  update public.contact_events set contact_id = p_from_id
  where tenant_id = p_tenant_id and contact_id = v_into.id
    and (id = any (v_events) or lead_id = any (v_moved_leads)
         or (kind = 'call_linked' and meta ->> 'call_id' = any (array(select x::text from unnest(v_later_calls) x)))
         or (kind in ('visit_booked', 'visit_moved', 'visit_cancelled') and meta ->> 'appointment_id' in
             (select a.id::text from public.appointments a
              where a.tenant_id = p_tenant_id and a.contact_id = p_from_id and a.id = any (v_visits))));

  -- Clear only what the merge filled, and only if it still holds the value it was filled with.
  update public.contacts c
  set name = case when 'name' = any (v_filled) and c.name is not distinct from v_from.name then null else c.name end,
      email = case when 'email' = any (v_filled) and c.email is not distinct from v_from.email then null else c.email end,
      address = case when 'address' = any (v_filled) and c.address is not distinct from v_from.address then null else c.address end
  where c.id = v_into.id and c.tenant_id = p_tenant_id;

  begin
    update public.contacts set merged_into_id = null, merged_at = null
    where id = p_from_id and tenant_id = p_tenant_id;
  exception when unique_violation then
    raise exception 'phone_in_use' using errcode = '23505';
  end;

  perform private.add_event(p_tenant_id, p_from_id, null, 'unmerged', null,
    jsonb_build_object('from_id', p_from_id, 'into_id', v_into.id), v_uid);
  perform private.write_audit(p_tenant_id, v_uid, 'user', 'contact.unmerged', 'contact', p_from_id,
    jsonb_build_object('from_id', p_from_id, 'into_id', v_into.id));
  return true;
end;
$$;
