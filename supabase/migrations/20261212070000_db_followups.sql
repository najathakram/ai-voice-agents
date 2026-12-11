-- Two database-rule follow-ups (forward migration; earlier migrations are not edited).
--
-- S4-F3  notification_pref_set: the text-alert switch (p_sms) is changed by owners and managers only, as the screen
--        already rules. Staff keep their email switches. A change that carries a text value for staff is refused
--        whole ({error:'forbidden'}), writes nothing and leaves no audit row. Not a member: {error:'invalid'}, unchanged.
-- S6-F2  pause_reopen: the Undo of a resume does not bring a manual pause back when a later manual pause of the same
--        business exists (the two would overlap in the history). pause_history: the time of each entry is never
--        earlier than the entry written before it (a change that waited for the business lock is stamped with the
--        time its transaction began, which can be earlier than a change that committed first; L-056).
-- Requirements: D3 (pause), UC15, S4 notifications. Rules kept: L-010, L-017, L-056.

-- ---------------------------------------------------------------- notification_pref_set (S4-F3)
create or replace function public.notification_pref_set(
  p_tenant_id uuid, p_kind text, p_email boolean, p_sms boolean default null)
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
  if p_kind is null or not (p_kind = any (private.notification_kinds())) or (p_email is null and p_sms is null)
     or (p_sms is true and p_kind <> 'urgent_call') then
    return jsonb_build_object('error', 'invalid');
  end if;
  if not private.is_member(p_tenant_id) then
    return jsonb_build_object('error', 'invalid');
  end if;
  -- The text-alert switch belongs to owners and managers (the same rule the screen and the phone-number functions use).
  if p_sms is not null and not private.has_role(p_tenant_id, array['owner', 'manager']::public.member_role[]) then
    return jsonb_build_object('error', 'forbidden');
  end if;
  insert into public.notification_prefs as p (tenant_id, user_id, kind, email, sms)
  values (p_tenant_id, v_uid, p_kind, p_email, p_sms)
  on conflict (tenant_id, user_id, kind) do update
    set email = coalesce(excluded.email, p.email), sms = coalesce(excluded.sms, p.sms);
  perform private.write_audit(p_tenant_id, v_uid, 'user', 'notification.pref_set', 'notification_pref', v_uid,
    jsonb_build_object('kind', p_kind, 'email', p_email, 'sms', p_sms));
  return jsonb_build_object('ok', true);
end;
$$;

-- ---------------------------------------------------------------- pause_reopen (S6-F2 part 1)
-- Same contract as before. A manual row whose end is followed by a later manual pause of the business is skipped
-- (a later pause starts at or after the end of the one before it, so "started_at >= ended_at" finds it).
create or replace function public.pause_reopen(p_tenant_id uuid, p_ids uuid[])
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid uuid := auth.uid();
  v_done uuid[] := '{}';
  r record;
begin
  if v_uid is null then
    raise exception 'not authenticated' using errcode = '42501';
  end if;
  if p_tenant_id is null
     or not private.has_role(p_tenant_id, array['owner', 'manager']::public.member_role[]) then
    return jsonb_build_object('error', 'not_found');
  end if;
  perform 1 from public.tenants t where t.id = p_tenant_id for update;
  if not found or not private.has_role(p_tenant_id, array['owner', 'manager']::public.member_role[]) then
    return jsonb_build_object('error', 'not_found');
  end if;

  for r in
    select p.id, p.kind, p.last_day, p.timezone, p.ended_at
    from public.receptionist_pauses p
    where p.tenant_id = p_tenant_id
      and p.id = any (coalesce(p_ids, '{}'::uuid[]))
      and p.ended_by = v_uid
      and p.ended_at is not null
      and p.ended_at > now() - interval '60 seconds'
      and p.cancelled_at is null
    order by p.id
    for update
  loop
    if r.kind = 'scheduled' and now() >= ((r.last_day + 1)::timestamp at time zone r.timezone) then
      continue;
    end if;
    -- Not under a later manual pause (L-016: an undo refuses unless the target is still what the move left it).
    if r.kind = 'manual' and exists (
         select 1 from public.receptionist_pauses q
         where q.tenant_id = p_tenant_id and q.kind = 'manual' and q.id <> r.id and q.started_at >= r.ended_at) then
      continue;
    end if;
    begin
      update public.receptionist_pauses set ended_at = null, ended_by = null where id = r.id and tenant_id = p_tenant_id;
      v_done := array_append(v_done, r.id);
    exception when unique_violation or exclusion_violation then
      null;
    end;
  end loop;

  if cardinality(v_done) = 0 then
    return jsonb_build_object('error', 'expired');
  end if;
  perform private.write_audit(p_tenant_id, v_uid, 'user', 'pause.reopened', 'pause', v_done[1],
    jsonb_build_object('ids', to_jsonb(v_done)));
  return jsonb_build_object('ok', true, 'ids', to_jsonb(v_done));
end;
$$;

-- ---------------------------------------------------------------- pause_history (S6-F2 part 2)
-- Same contract as before: owner or manager, last 50 pause changes, newest first. "at" is the latest time written
-- so far by this entry or any entry before it (by audit id), so the times never run backwards (L-056).
create or replace function public.pause_history(p_tenant_id uuid)
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  select case when p_tenant_id is not null
               and private.has_role(p_tenant_id, array['owner', 'manager']::public.member_role[])
    then coalesce((
      select jsonb_agg(h.entry order by h.sort_id desc)
      from (
        select w.id as sort_id,
               jsonb_build_object('id', w.id, 'at', w.at, 'action', w.action, 'actor_kind', w.actor_kind,
                 'actor_email', w.actor_email, 'first_day', w.first_day, 'last_day', w.last_day, 'timezone', w.timezone) as entry
        from (
          select a.id,
                 max(a.created_at) over (order by a.id) as at,
                 a.action, a.actor_kind, u.email as actor_email, p.first_day, p.last_day, p.timezone
          from public.audit_log a
          left join auth.users u on u.id = a.actor_user_id
          left join public.receptionist_pauses p
            on p.tenant_id = a.tenant_id
           and p.id::text = a.metadata->>'pause_id'
          where a.tenant_id = p_tenant_id and a.action like 'pause.%'
        ) w
        order by w.id desc
        limit 50
      ) h), '[]'::jsonb)
    else '[]'::jsonb end;
$$;
