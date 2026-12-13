-- Launch blocker Q23 (owner billing notices). Forward only; earlier migrations are not edited.
-- Business owners were never told three billing events because notify_service refused the kinds. They are accepted now,
-- with the rules payment_failed has: the email switch is on by default (it can be turned off in settings), one alert per
-- (business, dedupe key), the same grouping, the same link (Alerts). billing_lapsed is raised as urgent like
-- payment_failed; the two refund notices are not. Payment and refund notices (these three and payment_failed) are the
-- OWNER's only (S5 decision: usage kinds owner and manager): private.notify sends them to owners, the default email rule
-- is owner only, and notification_prefs_effective does not list them for a manager, who cannot open Billing.
-- private.notify and notification_prefs_effective are the 20261212020100 bodies with one condition added.
-- A notice carries no amount: the words are fixed in the app (src/modules/notifications).

-- ---------------------------------------------------------------- the kinds a row may hold
alter table public.notification_events drop constraint notification_events_kind_check;
alter table public.notification_events add constraint notification_events_kind_check check (kind in ('call_needs_you', 'new_job',
  'visit_booked', 'visit_changed', 'visit_cancelled', 'booking_not_confirmed', 'calendar_disconnected', 'ingest_delayed', 'urgent_call',
  'customer_replied', 'caller_text_not_sent', 'texts_not_reaching_you', 'usage_80', 'usage_100', 'payment_failed',
  'billing_lapsed', 'refund_proposed', 'setup_fee_refunded'));
alter table public.notification_prefs drop constraint notification_prefs_kind_check;
alter table public.notification_prefs add constraint notification_prefs_kind_check check (kind in ('call_needs_you', 'new_job',
  'visit_booked', 'visit_changed', 'visit_cancelled', 'booking_not_confirmed', 'calendar_disconnected', 'ingest_delayed', 'urgent_call',
  'customer_replied', 'caller_text_not_sent', 'texts_not_reaching_you', 'usage_80', 'usage_100', 'payment_failed',
  'billing_lapsed', 'refund_proposed', 'setup_fee_refunded'));

-- ---------------------------------------------------------------- private.notification_kinds
create or replace function private.notification_kinds()
returns text[]
language sql
immutable
set search_path = ''
as $$
  select array['call_needs_you', 'new_job', 'visit_booked', 'visit_changed', 'visit_cancelled', 'booking_not_confirmed',
    'calendar_disconnected', 'ingest_delayed', 'urgent_call', 'customer_replied', 'caller_text_not_sent',
    'texts_not_reaching_you', 'usage_80', 'usage_100', 'payment_failed', 'billing_lapsed', 'refund_proposed',
    'setup_fee_refunded'];
$$;

-- ---------------------------------------------------------------- private.notify_default_email
create or replace function private.notify_default_email(p_kind text, p_role public.member_role)
returns boolean
language sql
immutable
set search_path = ''
as $$
  select (p_kind in ('urgent_call', 'usage_100') and p_role in ('owner', 'manager'))
      or (p_kind in ('payment_failed', 'billing_lapsed', 'refund_proposed', 'setup_fee_refunded') and p_role = 'owner');
$$;

-- ---------------------------------------------------------------- public.notify_service
create or replace function public.notify_service(
  p_tenant_id uuid, p_kind text, p_subject_type text, p_subject_id uuid, p_dedupe_key text)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_id uuid;
begin
  if p_kind is null or p_kind not in ('usage_80', 'usage_100', 'payment_failed', 'ingest_delayed', 'billing_lapsed',
       'refund_proposed', 'setup_fee_refunded')
     or p_subject_type is null or p_subject_type not in ('system', 'call', 'lead', 'appointment', 'calendar_connection')
     or p_dedupe_key is null or char_length(p_dedupe_key) not between 1 and 200 then
    return jsonb_build_object('error', 'invalid');
  end if;
  if not exists (select 1 from public.tenants t where t.id = p_tenant_id) then
    return jsonb_build_object('error', 'not_found');
  end if;
  v_id := private.notify(p_tenant_id, p_kind, p_subject_type, p_subject_id, p_kind in ('payment_failed', 'usage_100', 'billing_lapsed'), p_dedupe_key);
  return jsonb_build_object('event_id', v_id, 'created', v_id is not null);
end;
$$;

revoke all on function public.notify_service(uuid, text, text, uuid, text) from public, anon, authenticated;
grant execute on function public.notify_service(uuid, text, text, uuid, text) to service_role;

-- ---------------------------------------------------------------- private.notify (recipients)
create or replace function private.notify(
  p_tenant_id uuid, p_kind text, p_subject_type text, p_subject_id uuid, p_urgent boolean, p_dedupe_key text,
  p_assignee uuid default null, p_only_user uuid default null, p_conversation_id text default null,
  p_phone_e164 text default null, p_reason text default null)
returns uuid
language plpgsql
set search_path = ''
as $$
declare
  v_actor uuid := auth.uid();
  v_event uuid;
  v_open uuid;
  v_note uuid;
  v_email boolean;
  v_sms boolean;
  v_phone_ok boolean;
  v_pref_email boolean;
  v_pref_sms boolean;
  r record;
begin
  if exists (select 1 from public.notification_events e where e.tenant_id = p_tenant_id and e.dedupe_key = p_dedupe_key) then
    return null;
  end if;

  if p_subject_id is not null and p_kind <> 'urgent_call' and p_only_user is null then
    select e.id into v_open
    from public.notification_events e
    where e.tenant_id = p_tenant_id and e.kind = p_kind and e.subject_type = p_subject_type
      and e.subject_id = p_subject_id and e.last_seen_at > now() - interval '10 minutes'
      and exists (select 1 from public.notifications n
                  where n.tenant_id = e.tenant_id and n.event_id = e.id and n.read_at is null and n.dismissed_at is null)
    order by e.last_seen_at desc
    limit 1
    for update of e;
    if v_open is not null then
      update public.notification_events set occurrences = occurrences + 1, last_seen_at = now()
      where id = v_open and tenant_id = p_tenant_id;
      update public.notifications set updated_at = now()
      where tenant_id = p_tenant_id and event_id = v_open and read_at is null and dismissed_at is null;
      return null;
    end if;
  end if;

  insert into public.notification_events (tenant_id, kind, subject_type, subject_id, urgent, dedupe_key,
    provider_conversation_id, phone_e164, reason)
  values (p_tenant_id, p_kind, p_subject_type, p_subject_id, coalesce(p_urgent, false), p_dedupe_key,
          p_conversation_id, p_phone_e164, p_reason)
  on conflict (tenant_id, dedupe_key) do nothing
  returning id into v_event;
  if v_event is null then
    return null;
  end if;

  for r in
    select m.user_id, m.role
    from public.memberships m
    where m.tenant_id = p_tenant_id and m.active
      and (p_only_user is null or m.user_id = p_only_user)
      and (p_only_user is not null or m.user_id = p_assignee
           or (m.role in ('owner', 'manager')
               and (m.role = 'owner' or p_kind not in ('payment_failed', 'billing_lapsed', 'refund_proposed', 'setup_fee_refunded'))))
      and m.user_id is distinct from v_actor
    order by m.user_id
  loop
    insert into public.notifications (tenant_id, event_id, user_id)
    values (p_tenant_id, v_event, r.user_id)
    on conflict (event_id, user_id) do nothing
    returning id into v_note;
    if v_note is null then
      continue;
    end if;

    select p.email, p.sms into v_pref_email, v_pref_sms
    from public.notification_prefs p
    where p.tenant_id = p_tenant_id and p.user_id = r.user_id and p.kind = p_kind;
    v_email := coalesce(v_pref_email, private.notify_default_email(p_kind, r.role));
    v_sms := p_kind = 'urgent_call' and coalesce(v_pref_sms, r.role = 'owner');
    v_phone_ok := exists (select 1 from public.member_text_phones ph
                          where ph.tenant_id = p_tenant_id and ph.user_id = r.user_id and ph.state = 'verified');
    -- Wants texts but none can go (no verified phone): the urgent alert goes by email even when email is off.
    if v_sms and not v_phone_ok then
      v_email := true;
    end if;

    if v_email then
      insert into public.notification_deliveries (tenant_id, notification_id, user_id, channel)
      values (p_tenant_id, v_note, r.user_id, 'email');
    end if;
    if v_sms and v_phone_ok then
      insert into public.notification_deliveries (tenant_id, notification_id, user_id, channel)
      values (p_tenant_id, v_note, r.user_id, 'sms');
    end if;
  end loop;
  return v_event;
end;
$$;

-- ---------------------------------------------------------------- notification_prefs_effective (the settings list)
create or replace function public.notification_prefs_effective(p_tenant_id uuid)
returns table (kind text, email boolean, sms boolean)
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_uid uuid := auth.uid();
  v_role public.member_role;
begin
  if v_uid is null then
    raise exception 'not authenticated' using errcode = '42501';
  end if;
  select m.role into v_role from public.memberships m
  where m.tenant_id = p_tenant_id and m.user_id = v_uid and m.active and private.is_member(p_tenant_id);
  if v_role is null then
    return;
  end if;
  return query
    select k.kind,
           coalesce(p.email, private.notify_default_email(k.kind, v_role)),
           coalesce(p.sms, k.kind = 'urgent_call' and v_role = 'owner')
    from unnest(private.notification_kinds()) as k(kind)
    left join public.notification_prefs p
      on p.tenant_id = p_tenant_id and p.user_id = v_uid and p.kind = k.kind
    -- Payment and refund notices are the owner's: a manager is not offered a switch for them.
    where v_role = 'owner' or k.kind not in ('payment_failed', 'billing_lapsed', 'refund_proposed', 'setup_fee_refunded')
    order by k.kind;
end;
$$;
