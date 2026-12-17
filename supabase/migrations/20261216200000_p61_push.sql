-- P61 web push (decision: local-assets/architect-panel/2026-12-16-p61-push/decision.md). Forward only.
-- Push is a third outbox channel. The parts, in order:
--  1. public.push_subscriptions: one row per (business, device) for an owner or manager; the endpoint host is held by a
--     table CHECK so no write path (the service role included) can store another host. No client reads it: the endpoint
--     and keys are bearer capabilities.
--  2. Three audited RPCs (L-010, L-062): set (also takes the device over from another person), delete, detail_set (the
--     per-device "show who called on the lock screen" switch, off by default).
--  3. The outbox channel check gains 'push'; an AFTER INSERT trigger on notifications queues the push row, so
--     private.notify is not copied a fourth time.
--  4. The claim gets p_channels (default email and sms): a build that does not know push can never claim a push row
--     (closes the rollback hazard). Push waits at most 1 hour (TTL at the push service is the same hour).
--  5. VAPID_PRIVATE_KEY joins the platform secrets (provider webpush).

-- ------------------------------------------------------------ 1. push_subscriptions
create table public.push_subscriptions (
  tenant_id uuid not null,
  user_id uuid not null,
  endpoint text not null check (
    char_length(endpoint) between 1 and 1024
    and endpoint ~ '^https://(fcm\.googleapis\.com|[a-z0-9-]+\.push\.apple\.com|updates\.push\.services\.mozilla\.com|[a-z0-9-]+\.notify\.windows\.com)/[A-Za-z0-9._~:/?&=%+-]*$'),
  p256dh text not null check (char_length(p256dh) between 1 and 200 and p256dh ~ '^[A-Za-z0-9_-]+={0,2}$'),
  auth text not null check (char_length(auth) between 1 and 64 and auth ~ '^[A-Za-z0-9_-]+={0,2}$'),
  -- Per device. Off: the lock screen shows the alert line and the business name only.
  show_caller boolean not null default false,
  created_at timestamptz not null default now(),
  primary key (tenant_id, endpoint),
  foreign key (tenant_id, user_id) references public.memberships (tenant_id, user_id) on delete cascade
);
create index push_subscriptions_user_idx on public.push_subscriptions (tenant_id, user_id);
create index push_subscriptions_endpoint_idx on public.push_subscriptions (endpoint);
alter table public.push_subscriptions enable row level security;
revoke all on public.push_subscriptions from anon, authenticated;
create trigger push_subscriptions_no_truncate before truncate on public.push_subscriptions
  for each statement execute function private.forbid_truncate();

-- ------------------------------------------------------------ 2. RPCs
-- The person's own device, for every business where they are an active owner or manager. Metadata never holds the endpoint
-- or a key. Everything after the role check runs in one block: a refused value (CHECK) undoes the takeover and the audit too.
create function public.push_subscription_set(p_endpoint text, p_p256dh text, p_auth text)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_uid uuid := auth.uid();
  v_show boolean;
  r record;
  v_new boolean;
begin
  if v_uid is null then
    raise exception 'not authenticated' using errcode = '42501';
  end if;
  if not exists (select 1 from public.memberships m
                 where m.user_id = v_uid and m.active and m.role in ('owner', 'manager')) then
    return jsonb_build_object('error', 'forbidden');
  end if;
  begin
    -- The device's switch survives a re-call and reaches a business joined later.
    select coalesce(bool_or(s.show_caller), false) into v_show
    from public.push_subscriptions s where s.user_id = v_uid and s.endpoint = p_endpoint;
    -- Another person signed in on this device: their rows go, in every business (L-084).
    for r in delete from public.push_subscriptions s where s.endpoint = p_endpoint and s.user_id <> v_uid returning s.tenant_id loop
      perform private.write_audit(r.tenant_id, v_uid, 'user', 'notification.push_off', 'push_subscription', null,
        jsonb_build_object('reason', 'taken_over'));
    end loop;
    for r in select m.tenant_id from public.memberships m
             where m.user_id = v_uid and m.active and m.role in ('owner', 'manager') order by m.tenant_id loop
      insert into public.push_subscriptions (tenant_id, user_id, endpoint, p256dh, auth, show_caller, created_at)
      values (r.tenant_id, v_uid, p_endpoint, p_p256dh, p_auth, v_show, clock_timestamp())
      on conflict (tenant_id, endpoint) do nothing
      returning true into v_new;
      if v_new then
        perform private.write_audit(r.tenant_id, v_uid, 'user', 'notification.push_on', 'push_subscription', null, '{}'::jsonb);
        v_new := null;
      end if;
      -- Newest 5 devices per member per business.
      delete from public.push_subscriptions s
      where s.tenant_id = r.tenant_id and s.user_id = v_uid
        and s.endpoint not in (select k.endpoint from public.push_subscriptions k
                               where k.tenant_id = r.tenant_id and k.user_id = v_uid
                               order by k.created_at desc, k.endpoint limit 5);
    end loop;
  exception when check_violation or not_null_violation then
    return jsonb_build_object('error', 'invalid');
  end;
  return jsonb_build_object('ok', true, 'show_caller', v_show);
end;
$$;

-- This person's rows for this device, in every business. Always {ok:true}: nothing to learn from a miss.
create function public.push_subscription_delete(p_endpoint text)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_uid uuid := auth.uid();
  r record;
begin
  if v_uid is null then
    raise exception 'not authenticated' using errcode = '42501';
  end if;
  for r in delete from public.push_subscriptions s where s.user_id = v_uid and s.endpoint = p_endpoint returning s.tenant_id loop
    perform private.write_audit(r.tenant_id, v_uid, 'user', 'notification.push_off', 'push_subscription', null,
      jsonb_build_object('reason', 'turned_off'));
  end loop;
  return jsonb_build_object('ok', true);
end;
$$;

-- The per-device "show who called on the lock screen" switch, on this person's rows for this device only.
create function public.push_subscription_detail_set(p_endpoint text, p_show boolean)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_uid uuid := auth.uid();
  r record;
  v_n integer := 0;
begin
  if v_uid is null then
    raise exception 'not authenticated' using errcode = '42501';
  end if;
  if p_show is null then
    return jsonb_build_object('error', 'invalid');
  end if;
  for r in update public.push_subscriptions s set show_caller = p_show where s.user_id = v_uid and s.endpoint = p_endpoint returning s.tenant_id loop
    v_n := v_n + 1;
    perform private.write_audit(r.tenant_id, v_uid, 'user', 'notification.push_detail_set', 'push_subscription', null,
      jsonb_build_object('show_caller', p_show));
  end loop;
  if v_n = 0 then
    return jsonb_build_object('error', 'not_found');
  end if;
  return jsonb_build_object('ok', true);
end;
$$;

revoke all on function public.push_subscription_set(text, text, text) from public, anon;
revoke all on function public.push_subscription_delete(text) from public, anon;
revoke all on function public.push_subscription_detail_set(text, boolean) from public, anon;
grant execute on function public.push_subscription_set(text, text, text) to authenticated;
grant execute on function public.push_subscription_delete(text) to authenticated;
grant execute on function public.push_subscription_detail_set(text, boolean) to authenticated;

-- ------------------------------------------------------------ 3. the outbox channel and the fan-out trigger
alter table public.notification_deliveries drop constraint notification_deliveries_channel_check;
alter table public.notification_deliveries add constraint notification_deliveries_channel_check check (channel in ('email', 'sms', 'push'));

-- Recipients are whoever private.notify chose (its notifications row); push goes only to an active owner or manager with
-- a device in that business, for the three kinds below. A failure here never undoes the alert (same pattern as the fallback trigger).
create function private.notifications_push_row()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  begin
    insert into public.notification_deliveries (tenant_id, notification_id, user_id, channel)
    select new.tenant_id, new.id, new.user_id, 'push'
    from public.notification_events e
    where e.tenant_id = new.tenant_id and e.id = new.event_id
      and e.kind in ('urgent_call', 'call_needs_you', 'visit_booked')
      and exists (select 1 from public.memberships m
                  where m.tenant_id = new.tenant_id and m.user_id = new.user_id and m.active and m.role in ('owner', 'manager'))
      and exists (select 1 from public.push_subscriptions s where s.tenant_id = new.tenant_id and s.user_id = new.user_id)
    on conflict (notification_id, channel) where notification_id is not null do nothing;
  exception when others then
    if sqlstate in ('40001', '40P01') then
      raise;
    end if;
    perform private.trigger_failed('notifications_push_row', sqlstate);
  end;
  return null;
end;
$$;
revoke all on function private.notifications_push_row() from public, anon, authenticated;
create trigger notifications_push_row after insert on public.notifications
  for each row execute function private.notifications_push_row();

-- ------------------------------------------------------------ 4. the claim, with a channel filter
-- The same function as in 20261213010000 with: p_channels (a caller names the channels it can send; the default is what
-- every build before this one sends, so an old build never claims a push row), push in the not_a_member skip, and a push
-- alert is skipped as too_late after 1 hour (the TTL the push service is given). The pick re-checks nothing new: a
-- push row older than an hour was skipped just before it.
drop function public.notification_deliveries_claim_service(integer);
create function public.notification_deliveries_claim_service(p_limit integer, p_channels text[] default array['email', 'sms'])
returns setof public.notification_deliveries
language plpgsql
security definer
set search_path = ''
as $$
begin
  update public.notification_deliveries set status = 'unknown', verify_code = null
  where status = 'sending' and locked_at < now() - interval '5 minutes';
  update public.notification_deliveries set status = 'skipped', skip_reason = 'too_late', locked_at = null
  where status = 'waiting' and kind = 'alert' and channel = 'sms' and created_at < now() - interval '6 hours';
  update public.notification_deliveries set status = 'skipped', skip_reason = 'expired', verify_code = null, locked_at = null
  where status = 'waiting' and kind = 'verify_code' and created_at < now() - interval '10 minutes';
  -- Texts first (a skipped urgent text queues a fallback email), then email and push.
  update public.notification_deliveries d set status = 'skipped', skip_reason = 'not_a_member', verify_code = null, locked_at = null
  where d.status = 'waiting' and d.channel = 'sms'
    and not exists (select 1 from public.memberships m
                    where m.tenant_id = d.tenant_id and m.user_id = d.user_id and m.active);
  update public.notification_deliveries d set status = 'skipped', skip_reason = 'not_a_member', locked_at = null
  where d.status = 'waiting' and d.channel in ('email', 'push')
    and not exists (select 1 from public.memberships m
                    where m.tenant_id = d.tenant_id and m.user_id = d.user_id and m.active
                      and (d.channel <> 'push' or m.role in ('owner', 'manager')));
  update public.notification_deliveries d set status = 'skipped', skip_reason = 'too_late', locked_at = null
  from public.notifications n
  where d.status = 'waiting' and d.kind = 'alert' and d.channel = 'email'
    and n.tenant_id = d.tenant_id and n.id = d.notification_id and n.created_at < now() - interval '24 hours';
  update public.notification_deliveries d set status = 'skipped', skip_reason = 'too_late', locked_at = null
  from public.notifications n
  where d.status = 'waiting' and d.kind = 'alert' and d.channel = 'push'
    and n.tenant_id = d.tenant_id and n.id = d.notification_id and n.created_at < now() - interval '1 hour';

  return query
    with picked as (
      select d.id
      from public.notification_deliveries d
      where d.status = 'waiting' and d.next_attempt_at <= now()
        and d.channel = any (p_channels)
        and exists (select 1 from public.memberships m
                    where m.tenant_id = d.tenant_id and m.user_id = d.user_id and m.active
                      and (d.channel <> 'push' or m.role in ('owner', 'manager')))
        and (d.notification_id is null
             or exists (select 1 from public.notifications n
                        where n.tenant_id = d.tenant_id and n.id = d.notification_id
                          and n.created_at > now() - interval '24 hours'))
      order by d.next_attempt_at, d.id
      limit least(greatest(coalesce(p_limit, 1), 1), 100)
      for update skip locked
    ), claimed as (
      update public.notification_deliveries d
      set status = 'sending', attempts = d.attempts + 1, locked_at = now()
      from picked
      where d.id = picked.id
      returning d.*
    )
    select * from claimed;
end;
$$;

revoke all on function public.notification_deliveries_claim_service(integer, text[]) from public, anon, authenticated;
grant execute on function public.notification_deliveries_claim_service(integer, text[]) to service_role;

-- ------------------------------------------------------------ 5. the VAPID private key as a platform secret
alter table public.platform_secrets drop constraint platform_secrets_name_check;
alter table public.platform_secrets add constraint platform_secrets_name_check check (name in (
  'STRIPE_SECRET_KEY', 'STRIPE_WEBHOOK_SECRET',
  'TWILIO_ACCOUNT_SID', 'TWILIO_AUTH_TOKEN', 'TWILIO_PLATFORM_MESSAGING_SERVICE_SID',
  'PHONIC_API_KEY', 'PHONIC_WEBHOOK_SECRET',
  'GOOGLE_CLIENT_ID', 'GOOGLE_CLIENT_SECRET',
  'RESEND_API_KEY', 'EMAIL_FROM',
  'VAPID_PRIVATE_KEY'));

create or replace function private.platform_secret_provider(p_name text) returns text
language sql immutable set search_path = ''
as $$
  select case
    when p_name like 'STRIPE\_%' then 'stripe'
    when p_name like 'TWILIO\_%' then 'twilio'
    when p_name like 'PHONIC\_%' then 'phonic'
    when p_name like 'GOOGLE\_%' then 'google'
    when p_name in ('RESEND_API_KEY', 'EMAIL_FROM') then 'resend'
    when p_name = 'VAPID_PRIVATE_KEY' then 'webpush'
  end
$$;

-- The same function as in 20261214000000 with 'webpush' in the provider list.
create or replace function public.platform_secret_tested(p_provider text, p_ok boolean)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_uid uuid := auth.uid();
begin
  if v_uid is null then
    raise exception 'not authenticated' using errcode = '42501';
  end if;
  if not private.is_platform_admin() then
    return jsonb_build_object('error', 'not_found');
  end if;
  if p_provider is null or p_ok is null or p_provider not in ('stripe', 'twilio', 'google', 'phonic', 'resend', 'webpush') then
    return jsonb_build_object('error', 'invalid');
  end if;
  perform private.write_audit(null, v_uid, 'platform_admin', 'platform.secret_tested', 'platform', null,
    jsonb_build_object('provider', p_provider, 'ok', p_ok));
  return jsonb_build_object('ok', true);
end;
$$;
