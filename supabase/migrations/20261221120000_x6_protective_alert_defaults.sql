-- X6. Approved by the architect panel 2026-12-21 on the owner's delegation. Review after 100 real calls.
-- Four protective alert emails (call_needs_you, visit_booked, booking_not_confirmed, calendar_disconnected) start ON for the
-- owner and managers of a NEW business. new_job is not seeded, so one callback or job call sends one email. A saved switch row
-- is how a person's choice is stored (no row means the role default in private.notify_default_email, which stays as it is), so
-- the defaults are written as ordinary rows when a person becomes an active owner or manager: on a new membership, on a
-- promotion from staff, or when an inactive member is reactivated. A saved choice is never overwritten (on conflict do
-- nothing). Existing businesses are never touched: the flag is false for every row that exists now and true only for rows
-- inserted after this migration.
alter table public.tenants add column protective_alert_defaults boolean not null default false;
alter table public.tenants alter column protective_alert_defaults set default true;

create or replace function private.seed_protective_alert_prefs()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if new.active and new.role in ('owner', 'manager')
     and (tg_op = 'INSERT' or old.role = 'staff' or not old.active)
     and exists (select 1 from public.tenants t where t.id = new.tenant_id and t.protective_alert_defaults) then
    insert into public.notification_prefs (tenant_id, user_id, kind, email)
    select new.tenant_id, new.user_id, k, true from unnest(array['call_needs_you', 'visit_booked', 'booking_not_confirmed', 'calendar_disconnected']) as k
    on conflict (tenant_id, user_id, kind) do nothing;
  end if;
  return new;
end;
$$;
revoke all on function private.seed_protective_alert_prefs() from public, anon, authenticated;

create trigger memberships_seed_protective_alert_prefs after insert or update of role, active on public.memberships
  for each row execute function private.seed_protective_alert_prefs();

-- With call_needs_you emails on, a booked visit must not also read as "a call needs a person": the lead every booking makes set
-- lead_captured here, before appointment_link_conversation_service sets booked. The body of 20261215060000_call_tools_fixes.sql with
-- the lead branch changed; a callback on the same call still raises its alert. Replacing keeps the grants.
create or replace function public.link_conversation_artifacts_service(p_tenant_id uuid, p_call_id uuid)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_conv text;
  v_call public.calls;
  v_lead_id uuid;
  v_contact uuid;
  v_tz text;
  v_today date;
  v_lang text;
  v_urgent boolean;
  v_callback boolean;
  v_has_lead boolean;
  v_answered boolean;
  v_disp text;
  v_follow text;
  v_rows integer;
  v_steps integer := 0;
  v_reason text;
begin
  select c.provider_conversation_id into v_conv from public.calls c where c.id = p_call_id and c.tenant_id = p_tenant_id;
  if not found then
    return false;
  end if;

  for v_lead_id in
    select l.id from public.leads l
    where l.tenant_id = p_tenant_id and l.source_conversation_id = v_conv order by l.id
  loop
    perform private.lock_lead(p_tenant_id, v_lead_id);
  end loop;
  select * into v_call from public.calls c where c.id = p_call_id and c.tenant_id = p_tenant_id for update;
  if not found then
    return false;
  end if;

  update public.conversation_intents set call_id = p_call_id
  where tenant_id = p_tenant_id and provider_conversation_id = v_conv and call_id is null;
  update public.leads set source_call_id = p_call_id
  where tenant_id = p_tenant_id and source_conversation_id = v_conv and source_call_id is null;

  select case when coalesce(bool_or(t.lang = 'es'), false) then 'es'
              when coalesce(bool_or(t.lang = 'en'), false) then 'en' end
  into v_lang
  from public.tool_calls t where t.tenant_id = p_tenant_id and t.provider_conversation_id = v_conv;
  select coalesce(bool_or(i.kind = 'urgent'), false), coalesce(bool_or(i.kind = 'callback'), false)
  into v_urgent, v_callback
  from public.conversation_intents i where i.tenant_id = p_tenant_id and i.provider_conversation_id = v_conv;
  v_has_lead := exists (select 1 from public.leads l where l.tenant_id = p_tenant_id and l.source_conversation_id = v_conv);
  v_answered := exists (select 1 from public.tool_calls t
                        where t.tenant_id = p_tenant_id and t.provider_conversation_id = v_conv
                          and t.tool in ('knowledge', 'pricing') and t.status = 'ok');

  v_disp := v_call.disposition;
  if v_call.disposition in ('unknown', 'transferred') then
    if v_callback then
      v_disp := 'callback_requested';
    elsif v_has_lead and not exists (select 1 from public.appointments a where a.tenant_id = p_tenant_id and a.source_conversation_id = v_conv and a.status = 'confirmed') then
      v_disp := 'lead_captured';
    elsif v_call.disposition = 'unknown' and v_answered then
      v_disp := 'info_only';
    end if;
  end if;
  v_follow := v_call.follow_up_status;
  if v_callback and v_follow = 'none' then
    v_follow := 'needs_action';
  end if;

  update public.calls
  set language = v_lang,
      urgency = case when v_urgent then 'urgent' else urgency end,
      disposition = v_disp,
      follow_up_status = v_follow
  where id = p_call_id and tenant_id = p_tenant_id
    and (language, urgency, disposition, follow_up_status)
        is distinct from (v_lang, case when v_urgent then 'urgent' else v_call.urgency end, v_disp, v_follow);
  get diagnostics v_rows = row_count;

  -- The ingest safety net for the urgent alert (Q50): the emergency tool raises it mid-call, and when that failed or the
  -- call row did not exist yet, it is raised here. One alert per conversation and reason whichever runs first (the dedupe key).
  -- A failure is not swallowed: the call row is already saved, the inbox row is retried, and a dead event raises the platform alert.
  if v_urgent then
    for v_reason in
      select distinct i.reason from public.conversation_intents i
      where i.tenant_id = p_tenant_id and i.provider_conversation_id = v_conv and i.kind = 'urgent' and i.reason is not null
      order by 1
    loop
      perform private.notify_urgent_call(p_tenant_id, v_conv, p_call_id, v_reason, v_call.caller_e164);
    end loop;
  end if;

  if v_callback then
    select t.timezone into v_tz from public.tenants t where t.id = p_tenant_id;
    v_today := (now() at time zone coalesce(v_tz, 'UTC'))::date;
    for v_lead_id, v_contact in
      select l.id, l.contact_id from public.leads l
      where l.tenant_id = p_tenant_id and l.source_conversation_id = v_conv
        and l.closed_at is null and coalesce(btrim(l.next_step), '') = ''
      order by l.id
    loop
      update public.leads set next_step = 'Call back', next_step_due = v_today
      where id = v_lead_id and tenant_id = p_tenant_id;
      perform private.add_event(p_tenant_id, v_contact, v_lead_id, 'next_step_set', null,
        jsonb_build_object('due', v_today, 'cleared', false), null);
      v_steps := v_steps + 1;
    end loop;
  end if;

  if v_rows > 0 or v_steps > 0 then
    perform private.write_audit(p_tenant_id, null, 'service', 'call.artifacts_linked', 'call', p_call_id,
      jsonb_build_object('language', v_lang, 'disposition', v_disp, 'urgent', v_urgent, 'next_steps', v_steps));
  end if;
  return true;
end;
$$;
