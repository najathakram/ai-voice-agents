-- S4 B1 | Member alerts: events, per person notifications, delivery outbox (email and sms), preferences, owner phone.
-- Decision: factory/briefs/2026-12-11-s4/decision.md (option O2). Brief: factory/briefs/2026-12-09-build-all/S4-notifications.md P1.
-- Pattern: migrations 0400, 0500, 0600 (L-010, L-017). Companion: 20261212020200_texts.sql (caller texts, consent, senders).
--
-- FUNCTION CONTRACT (name, arguments, returns, who may call). Server code and reviewers read this block only.
--
-- Member functions (role authenticated; every one needs a signed-in member, unknown or foreign ids give the same answer):
--   public.notification_mark_read(p_tenant_id uuid, p_ids uuid[]) returns integer           -- rows newly marked read, own rows only
--   public.notification_mark_all_read(p_tenant_id uuid) returns integer                       -- own unread, not dismissed
--   public.notification_dismiss(p_tenant_id uuid, p_id uuid) returns boolean                  -- own row; sets dismissed_at
--   public.notification_restore(p_tenant_id uuid, p_id uuid) returns boolean                  -- the Undo of dismiss
--   public.notification_pref_set(p_tenant_id uuid, p_kind text, p_email boolean, p_sms boolean default null) returns jsonb
--        {"ok":true} | {"error":"invalid"}; null leaves that switch alone; sms true only for kind urgent_call; audited
--   public.notification_prefs_effective(p_tenant_id uuid) returns table (kind text, email boolean, sms boolean)
--        what the person gets for every kind (their saved switch, else the role default)
--   public.notification_delivery_retry(p_tenant_id uuid, p_delivery_id uuid) returns jsonb  -- "Try again"; owner or manager, own row
--        {"ok":true} | {"error":"not_found"|"invalid_state"|"forbidden"}; audited
--
-- Service functions (role service_role only; revoked from public, anon, authenticated):
--   public.notification_deliveries_claim_service(p_limit integer) returns setof public.notification_deliveries
--        skip locked; never takes a sending row; a sending row whose lease (5 min) ran out becomes unknown first;
--        sms alerts older than 6 hours and verify codes older than 10 minutes are skipped (too_late, expired)
--   public.notification_delivery_finish_service(p_delivery_id uuid, p_outcome text, p_code text, p_message_id text) returns jsonb
--        outcome: sent | retryable | rejected | not_configured | skipped | unknown; p_code is the error code or, for
--        skipped, the skip reason; p_message_id is the provider id (email id or Twilio sid). Monotonic like the texts recorder.
--        retryable goes back to waiting on the 1, 5, 30 minute schedule; except an urgent_call alert text, which fails at
--        once so the fallback email is queued now (not through rejected: no number is suppressed).
--   public.notify_urgent_call_service(p_tenant_id uuid, p_provider_conversation_id text, p_call_id uuid, p_reason text,
--        p_callback_e164 text) returns jsonb       -- the S3 seam; idempotent by "urgent:<conversation>:<reason>"
--        {"event_id","created","attached"} | {"error":"invalid"|"not_found"}; p_call_id and p_callback_e164 may be null;
--        p_reason in gas_smell, carbon_monoxide, caller_emergency, booking_waiting
--   public.notify_service(p_tenant_id uuid, p_kind text, p_subject_type text, p_subject_id uuid, p_dedupe_key text) returns jsonb
--        for S5 and the platform: kinds usage_80, usage_100, payment_failed, ingest_delayed only
--
-- Private (schema private, not callable by clients):
--   private.notify(p_tenant_id, p_kind, p_subject_type, p_subject_id, p_urgent, p_dedupe_key, p_assignee, p_only_user,
--        p_conversation_id, p_phone_e164, p_reason) returns uuid   -- new event id, or null when deduped or grouped
--   private.notify_urgent_call(...) the body of notify_urgent_call_service; private.status_can_advance(current, new)
--   private.text_error_effects(scope, tenant, phone, code)   -- no-op here; replaced by migration 0200
--   private.notify_default_email(kind, role) returns boolean  -- the one default for the email switch (notify and the settings screen)
--   LATER (review m-4): a bell alert for platform admins when the sender breaker trips; today it is an audit row and the sender state.
--   triggers: calls (call_needs_you), leads (new_job), appointments (visit_booked, visit_changed, visit_cancelled,
--        booking_not_confirmed and the urgent call alert while the caller waits), calendar_connections (calendar_disconnected),
--        notification_deliveries (urgent sms that did not reach the owner falls back to email)
--
-- Invariants:
--  * Clients SELECT only, and only their own rows (notifications, deliveries, preferences, phone). Every write is one
--    SECURITY DEFINER function. Service functions are service role only.
--  * Alerts are written in the SAME transaction as the change that causes them (triggers). A trigger that fails writes a
--    trigger.failed audit row and lets the change go through: a booking or a call snapshot never fails because of an alert.
--  * The person who made the change (auth.uid()) is never notified of it.
--  * Audit metadata holds ids and enum values. Never a phone number, a code, a name or free text.
--  * Lock order: event first, then the notification rows, then the delivery rows (L-017). Claims are skip locked.
--  * A delivery in sending is never claimed again: a lease that ran out makes it unknown, and only a person may retry it (L-020, L-027).

create extension if not exists pgcrypto with schema extensions;

-- ---------------------------------------------------------------- small helpers
create or replace function private.micros()
returns text
language sql
set search_path = ''
as $$ select ((extract(epoch from clock_timestamp()) * 1000000)::bigint)::text; $$;

create or replace function private.notification_kinds()
returns text[]
language sql
immutable
set search_path = ''
as $$
  select array['call_needs_you', 'new_job', 'visit_booked', 'visit_changed', 'visit_cancelled', 'booking_not_confirmed',
    'calendar_disconnected', 'ingest_delayed', 'urgent_call', 'customer_replied', 'caller_text_not_sent',
    'texts_not_reaching_you', 'usage_80', 'usage_100', 'payment_failed'];
$$;

-- Rank of a delivery or text status. Waiting < held < sending < unknown < sent < delivered; the rest are terminal.
create or replace function private.text_status_rank(p_status text)
returns integer
language sql
immutable
set search_path = ''
as $$
  select case p_status when 'waiting' then 0 when 'held' then 1 when 'sending' then 2 when 'unknown' then 3
                       when 'sent' then 4 when 'delivered' then 5 else -1 end;
$$;

-- May a row now in p_current take p_new? Terminal rows never change; a late "sent" after "delivered" is a no-op.
create or replace function private.status_can_advance(p_current text, p_new text)
returns boolean
language sql
immutable
set search_path = ''
as $$
  select case
    when p_current in ('delivered', 'undelivered', 'failed', 'skipped') then false
    when p_new in ('undelivered', 'failed', 'skipped') then true
    else private.text_status_rank(p_new) > private.text_status_rank(p_current)
  end;
$$;

-- Wait before the next try after attempt number p_attempts failed. Email 1 min, 5 min, 30 min, 2 h, then failed;
-- sms 1 min, 5 min, 30 min, then failed. Null means no more tries.
create or replace function private.delivery_retry_delay(p_channel text, p_attempts integer)
returns interval
language sql
immutable
set search_path = ''
as $$
  select case
    when p_attempts = 1 then interval '1 minute'
    when p_attempts = 2 then interval '5 minutes'
    when p_attempts = 3 then interval '30 minutes'
    when p_attempts = 4 and p_channel = 'email' then interval '2 hours'
    else null
  end;
$$;

-- Replaced by migration 0200 (21610 suppresses, carrier errors feed the breaker). A no-op until then.
create or replace function private.text_error_effects(p_scope text, p_tenant_id uuid, p_phone text, p_code text)
returns void
language plpgsql
set search_path = ''
as $$
begin
  return;
end;
$$;

create or replace function private.trigger_failed(p_name text, p_sqlstate text)
returns void
language sql
set search_path = ''
as $$
  insert into public.audit_log (tenant_id, actor_user_id, actor_kind, action, resource_type, resource_id, metadata)
  values (null, null, 'service', 'trigger.failed', 'trigger', null,
          jsonb_build_object('name', p_name, 'sqlstate', p_sqlstate));
$$;

-- ---------------------------------------------------------------- notification_events
create table public.notification_events (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references public.tenants (id) on delete cascade,
  kind text not null check (kind in ('call_needs_you', 'new_job', 'visit_booked', 'visit_changed', 'visit_cancelled',
    'booking_not_confirmed', 'calendar_disconnected', 'ingest_delayed', 'urgent_call', 'customer_replied',
    'caller_text_not_sent', 'texts_not_reaching_you', 'usage_80', 'usage_100', 'payment_failed')),
  subject_type text not null check (subject_type in ('call', 'lead', 'appointment', 'calendar_connection', 'system')),
  subject_id uuid,
  urgent boolean not null default false,
  dedupe_key text not null check (char_length(dedupe_key) between 1 and 200),
  -- Set while an urgent call is still live and no call row exists yet (S3 raises it mid-call).
  provider_conversation_id text check (provider_conversation_id is null or char_length(provider_conversation_id) between 1 and 200),
  -- The number to call back (urgent calls, customer replies, a text that was not sent). Lead roles only ever see it.
  phone_e164 text check (phone_e164 is null or phone_e164 ~ '^\+[1-9][0-9]{6,14}$'),
  reason text check (reason is null or reason in ('gas_smell', 'carbon_monoxide', 'caller_emergency', 'booking_waiting')),
  occurrences integer not null default 1 check (occurrences >= 1),
  created_at timestamptz not null default now(),
  last_seen_at timestamptz not null default now(),
  unique (tenant_id, id),
  unique (tenant_id, dedupe_key)
);
create index notification_events_conversation_idx on public.notification_events (tenant_id, provider_conversation_id)
  where provider_conversation_id is not null;
create index notification_events_subject_idx on public.notification_events (tenant_id, kind, subject_type, subject_id, last_seen_at desc)
  where subject_id is not null;

-- ---------------------------------------------------------------- notifications (one per person)
create table public.notifications (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references public.tenants (id) on delete cascade,
  event_id uuid not null,
  user_id uuid not null,
  read_at timestamptz,
  dismissed_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (tenant_id, id),
  unique (event_id, user_id),
  foreign key (tenant_id, event_id) references public.notification_events (tenant_id, id) on delete cascade,
  foreign key (tenant_id, user_id) references public.memberships (tenant_id, user_id) on delete cascade
);
create index notifications_user_recent_idx on public.notifications (tenant_id, user_id, created_at desc);
create index notifications_user_unread_idx on public.notifications (tenant_id, user_id) where read_at is null and dismissed_at is null;
create trigger notifications_updated_at before update on public.notifications
  for each row execute function private.set_updated_at();

-- ---------------------------------------------------------------- notification_deliveries (the outbox)
-- kind 'alert' belongs to a notification. kind 'verify_code' is the 6 digit text that proves an owner phone; it has
-- no notification, and carries the code (verify_code) only until it is sent, then the column is cleared.
create table public.notification_deliveries (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references public.tenants (id) on delete cascade,
  notification_id uuid,
  user_id uuid not null,
  kind text not null default 'alert' check (kind in ('alert', 'verify_code')),
  channel text not null check (channel in ('email', 'sms')),
  status text not null default 'waiting' check (status in ('waiting', 'held', 'sending', 'unknown', 'sent', 'delivered',
    'undelivered', 'failed', 'skipped')),
  skip_reason text check (skip_reason is null or skip_reason ~ '^[a-z0-9_]{1,40}$'),
  attempts integer not null default 0 check (attempts >= 0),
  next_attempt_at timestamptz not null default now(),
  last_error_code text check (last_error_code is null or last_error_code ~ '^[A-Za-z0-9_]{1,40}$'),
  -- The email id (Resend) or the Twilio message sid. Unique, so a callback finds exactly one row.
  provider_message_id text check (provider_message_id is null or char_length(provider_message_id) between 1 and 200),
  verify_code text check (verify_code is null or verify_code ~ '^[0-9]{6}$'),
  locked_at timestamptz,
  sent_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (tenant_id, id),
  foreign key (tenant_id, notification_id) references public.notifications (tenant_id, id) on delete cascade,
  foreign key (tenant_id, user_id) references public.memberships (tenant_id, user_id) on delete cascade,
  check ((kind = 'alert') = (notification_id is not null)),
  check (verify_code is null or kind = 'verify_code'),
  check (kind = 'alert' or channel = 'sms')
);
-- One delivery per channel per alert: an email fallback can never double an email that already exists.
create unique index notification_deliveries_channel_uidx on public.notification_deliveries (notification_id, channel)
  where notification_id is not null;
create unique index notification_deliveries_sid_uidx on public.notification_deliveries (provider_message_id)
  where provider_message_id is not null;
create index notification_deliveries_ready_idx on public.notification_deliveries (next_attempt_at) where status = 'waiting';
create index notification_deliveries_sending_idx on public.notification_deliveries (locked_at) where status = 'sending';
create index notification_deliveries_user_idx on public.notification_deliveries (tenant_id, user_id, created_at desc);
create trigger notification_deliveries_updated_at before update on public.notification_deliveries
  for each row execute function private.set_updated_at();

-- ---------------------------------------------------------------- notification_prefs
-- A null switch means "use the default for the role". Defaults: email on for owners and managers for the urgent
-- kinds (urgent_call, usage_100, payment_failed; see private.notify_default_email), off for the rest; sms on for owners
-- for urgent_call only. A person who wants texts but has no verified phone gets the urgent email anyway.
create table public.notification_prefs (
  tenant_id uuid not null,
  user_id uuid not null,
  kind text not null check (kind in ('call_needs_you', 'new_job', 'visit_booked', 'visit_changed', 'visit_cancelled',
    'booking_not_confirmed', 'calendar_disconnected', 'ingest_delayed', 'urgent_call', 'customer_replied',
    'caller_text_not_sent', 'texts_not_reaching_you', 'usage_80', 'usage_100', 'payment_failed')),
  email boolean,
  sms boolean,
  updated_at timestamptz not null default now(),
  primary key (tenant_id, user_id, kind),
  foreign key (tenant_id, user_id) references public.memberships (tenant_id, user_id) on delete cascade,
  check (sms is not true or kind = 'urgent_call')
);
create trigger notification_prefs_updated_at before update on public.notification_prefs
  for each row execute function private.set_updated_at();

-- ---------------------------------------------------------------- member_text_phones
-- The phone an owner or manager gets urgent texts on. One per person per business. Proven by a 6 digit code.
-- The functions that start and confirm the proof are in migration 0200 (they write the consent ledger).
create table public.member_text_phones (
  tenant_id uuid not null,
  user_id uuid not null,
  phone_e164 text not null check (phone_e164 ~ '^\+[1-9][0-9]{6,14}$'),
  state text not null default 'unverified' check (state in ('unverified', 'verified', 'stopped')),
  code_hash text,
  code_expires_at timestamptz,
  attempts integer not null default 0 check (attempts >= 0),
  code_sent_at timestamptz,
  window_started_at timestamptz,
  starts_in_window integer not null default 0 check (starts_in_window >= 0),
  verified_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  primary key (tenant_id, user_id),
  foreign key (tenant_id, user_id) references public.memberships (tenant_id, user_id) on delete cascade
);
create index member_text_phones_phone_idx on public.member_text_phones (phone_e164);
create trigger member_text_phones_updated_at before update on public.member_text_phones
  for each row execute function private.set_updated_at();

-- ---------------------------------------------------------------- RLS: select only, own rows only
alter table public.notification_events enable row level security;
alter table public.notifications enable row level security;
alter table public.notification_deliveries enable row level security;
alter table public.notification_prefs enable row level security;
alter table public.member_text_phones enable row level security;

revoke all on public.notification_events, public.notifications, public.notification_deliveries,
  public.notification_prefs, public.member_text_phones from anon, authenticated;
-- Column grants keep internal columns out of reach: dedupe keys, provider ids, the verify code and its hash.
grant select (id, tenant_id, kind, subject_type, subject_id, urgent, phone_e164, reason, occurrences, created_at, last_seen_at)
  on public.notification_events to authenticated;
grant select on public.notifications to authenticated;
grant select (id, tenant_id, notification_id, user_id, kind, channel, status, skip_reason, attempts, next_attempt_at,
  last_error_code, sent_at, created_at, updated_at) on public.notification_deliveries to authenticated;
grant select on public.notification_prefs to authenticated;
grant select (tenant_id, user_id, phone_e164, state, code_expires_at, verified_at, created_at, updated_at)
  on public.member_text_phones to authenticated;

create policy notifications_select on public.notifications for select to authenticated
  using (user_id = (select auth.uid()) and (select private.is_member(tenant_id)));
-- An event is visible only to the people it was sent to.
create policy notification_events_select on public.notification_events for select to authenticated
  using (
    (select private.is_member(tenant_id))
    and exists (select 1 from public.notifications n
                where n.tenant_id = notification_events.tenant_id and n.event_id = notification_events.id
                  and n.user_id = (select auth.uid()))
  );
create policy notification_deliveries_select on public.notification_deliveries for select to authenticated
  using (user_id = (select auth.uid()) and kind = 'alert' and (select private.is_member(tenant_id)));
create policy notification_prefs_select on public.notification_prefs for select to authenticated
  using (user_id = (select auth.uid()) and (select private.is_member(tenant_id)));
create policy member_text_phones_select on public.member_text_phones for select to authenticated
  using (user_id = (select auth.uid()) and (select private.is_member(tenant_id)));

create trigger notification_events_no_truncate before truncate on public.notification_events
  for each statement execute function private.forbid_truncate();
create trigger notifications_no_truncate before truncate on public.notifications
  for each statement execute function private.forbid_truncate();
create trigger notification_deliveries_no_truncate before truncate on public.notification_deliveries
  for each statement execute function private.forbid_truncate();
create trigger notification_prefs_no_truncate before truncate on public.notification_prefs
  for each statement execute function private.forbid_truncate();
create trigger member_text_phones_no_truncate before truncate on public.member_text_phones
  for each statement execute function private.forbid_truncate();

-- The default for the email switch, used by private.notify and by notification_prefs_effective so the settings screen
-- shows exactly what is sent: on for owners and managers for the kinds that cannot wait.
create or replace function private.notify_default_email(p_kind text, p_role public.member_role)
returns boolean
language sql
immutable
set search_path = ''
as $$
  select p_kind in ('urgent_call', 'usage_100', 'payment_failed') and p_role in ('owner', 'manager');
$$;
revoke all on function private.notify_default_email(text, public.member_role) from public, anon, authenticated;

-- ---------------------------------------------------------------- private.notify
-- One alert: the event, one notification per person, and the deliveries their switches ask for. Idempotent by
-- (tenant, dedupe key). The same kind for the same subject within 10 minutes, while an earlier alert is still unread,
-- updates that alert (occurrences, last_seen_at) instead of making another; urgent_call is never grouped.
-- Recipients: owners and managers, plus p_assignee. p_only_user sends to that one person. auth.uid() is never notified.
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
      and (p_only_user is not null or m.role in ('owner', 'manager') or m.user_id = p_assignee)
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

-- ---------------------------------------------------------------- urgent call (the S3 seam)
create or replace function private.notify_urgent_call(
  p_tenant_id uuid, p_provider_conversation_id text, p_call_id uuid, p_reason text, p_callback_e164 text)
returns jsonb
language plpgsql
set search_path = ''
as $$
declare
  v_conv text := btrim(p_provider_conversation_id);
  v_phone text := nullif(btrim(p_callback_e164), '');
  v_call_conv text;
  v_key text;
  v_new uuid;
  v_event uuid;
  v_attached boolean;
begin
  if p_reason is null or p_reason not in ('gas_smell', 'carbon_monoxide', 'caller_emergency', 'booking_waiting')
     or v_conv is null or char_length(v_conv) not between 1 and 200 then
    return jsonb_build_object('error', 'invalid');
  end if;
  if v_phone is not null and v_phone !~ '^\+[1-9][0-9]{6,14}$' then
    v_phone := null;
  end if;
  if not exists (select 1 from public.tenants t where t.id = p_tenant_id) then
    return jsonb_build_object('error', 'not_found');
  end if;
  if p_call_id is not null then
    select c.provider_conversation_id into v_call_conv
    from public.calls c where c.id = p_call_id and c.tenant_id = p_tenant_id;
    if not found or v_call_conv <> v_conv then
      return jsonb_build_object('error', 'not_found');
    end if;
  end if;

  v_key := 'urgent:' || v_conv || ':' || p_reason;
  v_new := private.notify(p_tenant_id, 'urgent_call', 'call', p_call_id, true, v_key, null, null, v_conv, v_phone, p_reason);
  select e.id into v_event from public.notification_events e
  where e.tenant_id = p_tenant_id and e.dedupe_key = v_key
  for update;
  if v_event is null then
    return jsonb_build_object('error', 'not_found');
  end if;
  -- The second call (at ingest) only fills what the first did not know.
  update public.notification_events
  set subject_id = coalesce(subject_id, p_call_id), phone_e164 = coalesce(phone_e164, v_phone)
  where id = v_event and tenant_id = p_tenant_id
    and ((subject_id is null and p_call_id is not null) or (phone_e164 is null and v_phone is not null));
  v_attached := found;
  if v_new is not null then
    perform private.write_audit(p_tenant_id, null, 'service', 'notification.urgent_raised', 'notification_event', v_event,
      jsonb_build_object('reason', p_reason, 'has_call', p_call_id is not null));
  end if;
  return jsonb_build_object('event_id', v_event, 'created', v_new is not null, 'attached', v_attached);
end;
$$;

create or replace function public.notify_urgent_call_service(
  p_tenant_id uuid, p_provider_conversation_id text, p_call_id uuid, p_reason text, p_callback_e164 text)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
begin
  return private.notify_urgent_call(p_tenant_id, p_provider_conversation_id, p_call_id, p_reason, p_callback_e164);
end;
$$;

-- For S5 and the platform: kinds that carry no caller data.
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
  if p_kind is null or p_kind not in ('usage_80', 'usage_100', 'payment_failed', 'ingest_delayed')
     or p_subject_type is null or p_subject_type not in ('system', 'call', 'lead', 'appointment', 'calendar_connection')
     or p_dedupe_key is null or char_length(p_dedupe_key) not between 1 and 200 then
    return jsonb_build_object('error', 'invalid');
  end if;
  if not exists (select 1 from public.tenants t where t.id = p_tenant_id) then
    return jsonb_build_object('error', 'not_found');
  end if;
  v_id := private.notify(p_tenant_id, p_kind, p_subject_type, p_subject_id, p_kind in ('payment_failed', 'usage_100'), p_dedupe_key);
  return jsonb_build_object('event_id', v_id, 'created', v_id is not null);
end;
$$;

-- ---------------------------------------------------------------- triggers: what raises an alert
-- A call that now needs a person: finished or failed, and (failed, or a callback, a lead, a booking not confirmed,
-- or a transfer that needs checking).
create or replace function private.call_needs_person(p_status text, p_disposition text, p_follow_up text)
returns boolean
language sql
immutable
set search_path = ''
as $$
  select p_status in ('completed', 'failed')
    and (p_status = 'failed'
         or p_disposition in ('callback_requested', 'lead_captured', 'booking_pending')
         or (p_disposition = 'transferred' and p_follow_up = 'needs_action'));
$$;

create or replace function private.calls_notify_trigger()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_old boolean := false;
begin
  begin
    if tg_op = 'UPDATE' then
      v_old := private.call_needs_person(old.status, old.disposition, old.follow_up_status);
    end if;
    if private.call_needs_person(new.status, new.disposition, new.follow_up_status) and not v_old then
      perform private.notify(new.tenant_id, 'call_needs_you', 'call', new.id, false, 'call_needs_you:' || new.id::text);
    end if;
  exception when others then
    if sqlstate in ('40001', '40P01') then
      raise;
    end if;
    perform private.trigger_failed('calls_notify', sqlstate);
  end;
  return null;
end;
$$;
create trigger calls_notify after insert or update of status, disposition, follow_up_status on public.calls
  for each row execute function private.calls_notify_trigger();

create or replace function private.leads_notify_trigger()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  begin
    if new.source_call_id is not null then
      perform private.notify(new.tenant_id, 'new_job', 'lead', new.id, false, 'new_job:' || new.id::text, new.assigned_user_id);
    end if;
  exception when others then
    if sqlstate in ('40001', '40P01') then
      raise;
    end if;
    perform private.trigger_failed('leads_notify', sqlstate);
  end;
  return null;
end;
$$;
create trigger leads_notify after insert on public.leads
  for each row execute function private.leads_notify_trigger();

create or replace function private.appointments_notify_trigger()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_assignee uuid;
  v_waiting boolean := false;
  v_cstatus text;
  v_cconv text;
  v_ccaller text;
  v_cid uuid;
  v_found boolean := false;
  v_conv text := to_jsonb(new) ->> 'source_conversation_id';
begin
  begin
    select s.user_id into v_assignee from public.staff s where s.tenant_id = new.tenant_id and s.id = new.staff_id;
    if new.status = 'confirmed' and old.status in ('held', 'pending_external') then
      perform private.notify(new.tenant_id, 'visit_booked', 'appointment', new.id, false,
        'visit_booked:' || new.id::text || ':' || private.micros(), v_assignee);
    elsif new.status = 'confirmed' and old.status in ('confirmed', 'reconciliation_required')
          and old.starts_at is distinct from new.starts_at then
      perform private.notify(new.tenant_id, 'visit_changed', 'appointment', new.id, false,
        'visit_changed:' || new.id::text || ':' || private.micros(), v_assignee);
    elsif new.status = 'cancelled' and old.status in ('confirmed', 'reconciliation_required') then
      perform private.notify(new.tenant_id, 'visit_cancelled', 'appointment', new.id, false,
        'visit_cancelled:' || new.id::text || ':' || private.micros(), v_assignee);
    elsif new.status = 'failed' and old.status is distinct from 'failed' then
      -- The visit knows its call by id (source_call_id) or, mid-call, only by the provider conversation id.
      if new.source_call_id is not null then
        select c.status, c.provider_conversation_id, c.caller_e164, c.id into v_cstatus, v_cconv, v_ccaller, v_cid
        from public.calls c where c.id = new.source_call_id and c.tenant_id = new.tenant_id;
        v_found := found;
      elsif v_conv is not null then
        select c.status, c.provider_conversation_id, c.caller_e164, c.id into v_cstatus, v_cconv, v_ccaller, v_cid
        from public.calls c where c.provider_conversation_id = v_conv and c.tenant_id = new.tenant_id;
        v_found := found;
        if not v_found then
          -- No call row yet: the call is still live.
          v_waiting := true;
          v_cconv := v_conv;
        end if;
      end if;
      if v_found then
        v_waiting := v_cstatus = 'in_progress';
      end if;
      perform private.notify(new.tenant_id, 'booking_not_confirmed', 'appointment', new.id, v_waiting,
        'booking_not_confirmed:' || new.id::text || ':' || private.micros(), v_assignee);
      if v_waiting then
        perform private.notify_urgent_call(new.tenant_id, v_cconv, v_cid, 'booking_waiting', v_ccaller);
      end if;
    end if;
  exception when others then
    if sqlstate in ('40001', '40P01') then
      raise;
    end if;
    perform private.trigger_failed('appointments_notify', sqlstate);
  end;
  return null;
end;
$$;
create trigger appointments_notify after update on public.appointments
  for each row when (old.status is distinct from new.status or old.starts_at is distinct from new.starts_at)
  execute function private.appointments_notify_trigger();

create or replace function private.calendar_connections_notify_trigger()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_assignee uuid;
begin
  begin
    select s.user_id into v_assignee from public.staff s where s.tenant_id = new.tenant_id and s.id = new.staff_id;
    perform private.notify(new.tenant_id, 'calendar_disconnected', 'calendar_connection', new.id, false,
      'calendar_disconnected:' || new.id::text || ':' || new.status || ':' || private.micros(), v_assignee);
  exception when others then
    if sqlstate in ('40001', '40P01') then
      raise;
    end if;
    perform private.trigger_failed('calendar_connections_notify', sqlstate);
  end;
  return null;
end;
$$;
create trigger calendar_connections_notify after update of status on public.calendar_connections
  for each row when (new.status in ('revoked', 'error') and old.status is distinct from new.status)
  execute function private.calendar_connections_notify_trigger();

-- Urgent fallback: an urgent text that did not reach the owner (skipped, undelivered, failed, unknown) also goes by
-- email, even when that person turned email off, at most one email per alert; and the owner is told once a day that
-- texts are not reaching them.
create or replace function private.deliveries_fallback_trigger()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_urgent boolean;
begin
  begin
    select e.urgent and e.kind = 'urgent_call' into v_urgent
    from public.notifications n
    join public.notification_events e on e.tenant_id = n.tenant_id and e.id = n.event_id
    where n.tenant_id = new.tenant_id and n.id = new.notification_id;
    if coalesce(v_urgent, false) then
      insert into public.notification_deliveries (tenant_id, notification_id, user_id, channel)
      values (new.tenant_id, new.notification_id, new.user_id, 'email')
      on conflict (notification_id, channel) where notification_id is not null do nothing;
      perform private.notify(new.tenant_id, 'texts_not_reaching_you', 'system', null, false,
        'texts_not_reaching_you:' || new.user_id::text || ':' || to_char(now() at time zone 'utc', 'YYYY-MM-DD'),
        null, new.user_id);
    end if;
  exception when others then
    if sqlstate in ('40001', '40P01') then
      raise;
    end if;
    perform private.trigger_failed('deliveries_fallback', sqlstate);
  end;
  return null;
end;
$$;
create trigger notification_deliveries_fallback after update of status on public.notification_deliveries
  for each row when (new.channel = 'sms' and new.kind = 'alert'
                     and new.status in ('skipped', 'undelivered', 'failed', 'unknown')
                     and old.status is distinct from new.status)
  execute function private.deliveries_fallback_trigger();

-- ---------------------------------------------------------------- member functions
create or replace function public.notification_mark_read(p_tenant_id uuid, p_ids uuid[])
returns integer
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid uuid := auth.uid();
  v_count integer;
begin
  if v_uid is null then
    raise exception 'not authenticated' using errcode = '42501';
  end if;
  if p_ids is null or cardinality(p_ids) > 200 then
    raise exception 'invalid list' using errcode = '22023';
  end if;
  if not private.is_member(p_tenant_id) then
    return 0;
  end if;
  update public.notifications set read_at = now()
  where tenant_id = p_tenant_id and user_id = v_uid and id = any (p_ids) and read_at is null;
  get diagnostics v_count = row_count;
  return v_count;
end;
$$;

create or replace function public.notification_mark_all_read(p_tenant_id uuid)
returns integer
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid uuid := auth.uid();
  v_count integer;
begin
  if v_uid is null then
    raise exception 'not authenticated' using errcode = '42501';
  end if;
  if not private.is_member(p_tenant_id) then
    return 0;
  end if;
  update public.notifications set read_at = now()
  where tenant_id = p_tenant_id and user_id = v_uid and read_at is null and dismissed_at is null;
  get diagnostics v_count = row_count;
  return v_count;
end;
$$;

create or replace function public.notification_dismiss(p_tenant_id uuid, p_id uuid)
returns boolean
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
  if not private.is_member(p_tenant_id) then
    return false;
  end if;
  update public.notifications set dismissed_at = coalesce(dismissed_at, now())
  where tenant_id = p_tenant_id and user_id = v_uid and id = p_id;
  return found;
end;
$$;

create or replace function public.notification_restore(p_tenant_id uuid, p_id uuid)
returns boolean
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
  if not private.is_member(p_tenant_id) then
    return false;
  end if;
  update public.notifications set dismissed_at = null
  where tenant_id = p_tenant_id and user_id = v_uid and id = p_id and dismissed_at is not null;
  return found;
end;
$$;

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
  insert into public.notification_prefs as p (tenant_id, user_id, kind, email, sms)
  values (p_tenant_id, v_uid, p_kind, p_email, p_sms)
  on conflict (tenant_id, user_id, kind) do update
    set email = coalesce(excluded.email, p.email), sms = coalesce(excluded.sms, p.sms);
  perform private.write_audit(p_tenant_id, v_uid, 'user', 'notification.pref_set', 'notification_pref', v_uid,
    jsonb_build_object('kind', p_kind, 'email', p_email, 'sms', p_sms));
  return jsonb_build_object('ok', true);
end;
$$;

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
    order by k.kind;
end;
$$;

-- "Try again": owner or manager, their own delivery, only when it ended failed, unknown or undelivered.
create or replace function public.notification_delivery_retry(p_tenant_id uuid, p_delivery_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid uuid := auth.uid();
  v_row public.notification_deliveries;
begin
  if v_uid is null then
    raise exception 'not authenticated' using errcode = '42501';
  end if;
  if not private.is_member(p_tenant_id) then
    return jsonb_build_object('error', 'not_found');
  end if;
  select * into v_row from public.notification_deliveries d
  where d.id = p_delivery_id and d.tenant_id = p_tenant_id and d.user_id = v_uid and d.kind = 'alert'
  for update;
  if not found then
    return jsonb_build_object('error', 'not_found');
  end if;
  if not private.has_role(p_tenant_id, array['owner', 'manager']::public.member_role[]) then
    return jsonb_build_object('error', 'forbidden');
  end if;
  if v_row.status not in ('failed', 'unknown', 'undelivered') then
    return jsonb_build_object('error', 'invalid_state', 'status', v_row.status);
  end if;
  -- A fresh send gets a fresh provider id; a late callback for the old one no longer matches.
  update public.notification_deliveries
  set status = 'waiting', attempts = 0, next_attempt_at = now(), skip_reason = null, last_error_code = null,
      provider_message_id = null, locked_at = null
  where id = p_delivery_id and tenant_id = p_tenant_id;
  perform private.write_audit(p_tenant_id, v_uid, 'user', 'notification.delivery_retried', 'notification_delivery', p_delivery_id,
    jsonb_build_object('channel', v_row.channel, 'from', v_row.status));
  return jsonb_build_object('ok', true);
end;
$$;

-- ---------------------------------------------------------------- worker functions (service role)
create or replace function public.notification_deliveries_claim_service(p_limit integer)
returns setof public.notification_deliveries
language plpgsql
security definer
set search_path = ''
as $$
begin
  -- A lease that ran out: we do not know whether it went out. Never sent again by the worker.
  update public.notification_deliveries set status = 'unknown', verify_code = null
  where status = 'sending' and locked_at < now() - interval '5 minutes';
  -- A text alert that waited for hours is no longer news; a verify code lives 10 minutes.
  update public.notification_deliveries set status = 'skipped', skip_reason = 'too_late', locked_at = null
  where status = 'waiting' and channel = 'sms' and kind = 'alert' and created_at < now() - interval '6 hours';
  update public.notification_deliveries set status = 'skipped', skip_reason = 'expired', verify_code = null, locked_at = null
  where status = 'waiting' and kind = 'verify_code' and created_at < now() - interval '10 minutes';

  return query
    with picked as (
      select d.id
      from public.notification_deliveries d
      where d.status = 'waiting' and d.next_attempt_at <= now()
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

create or replace function public.notification_delivery_finish_service(
  p_delivery_id uuid, p_outcome text, p_code text, p_message_id text)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v public.notification_deliveries;
  v_code text := nullif(btrim(p_code), '');
  v_sid text := nullif(btrim(p_message_id), '');
  v_delay interval;
  v_phone text;
  v_urgent boolean;
begin
  if p_outcome is null or p_outcome not in ('sent', 'retryable', 'rejected', 'not_configured', 'skipped', 'unknown')
     or (v_code is not null and v_code !~ '^[A-Za-z0-9_]{1,40}$')
     or (v_sid is not null and char_length(v_sid) > 200) then
    return jsonb_build_object('error', 'invalid');
  end if;
  select * into v from public.notification_deliveries d where d.id = p_delivery_id for update;
  if not found then
    return jsonb_build_object('error', 'not_found');
  end if;

  if p_outcome = 'sent' then
    if private.status_can_advance(v.status, 'sent') then
      update public.notification_deliveries
      set status = 'sent', provider_message_id = coalesce(provider_message_id, v_sid), sent_at = now(),
          locked_at = null, verify_code = null, last_error_code = null
      where id = p_delivery_id;
      return jsonb_build_object('status', 'sent');
    end if;
    update public.notification_deliveries set provider_message_id = coalesce(provider_message_id, v_sid)
    where id = p_delivery_id and provider_message_id is null and v_sid is not null;
    return jsonb_build_object('status', v.status, 'noop', true);
  end if;

  -- Every other outcome is the worker that holds the row (sending) reporting back.
  if v.status <> 'sending' then
    return jsonb_build_object('status', v.status, 'noop', true);
  end if;

  if p_outcome = 'retryable' then
    -- An urgent alert text that hit a retryable error (for example Twilio 429) fails at once, so the fallback
    -- trigger queues the email now instead of after the retry schedule. Same urgent test as the fallback trigger.
    v_urgent := false;
    if v.channel = 'sms' and v.kind = 'alert' then
      select coalesce(e.urgent and e.kind = 'urgent_call', false) into v_urgent
      from public.notifications n
      join public.notification_events e on e.tenant_id = n.tenant_id and e.id = n.event_id
      where n.tenant_id = v.tenant_id and n.id = v.notification_id;
      v_urgent := coalesce(v_urgent, false);
    end if;
    v_delay := case when v_urgent then null else private.delivery_retry_delay(v.channel, v.attempts) end;
    if v_delay is null then
      update public.notification_deliveries
      set status = 'failed', last_error_code = v_code, locked_at = null, verify_code = null
      where id = p_delivery_id;
      return jsonb_build_object('status', 'failed');
    end if;
    update public.notification_deliveries
    set status = 'waiting', next_attempt_at = now() + v_delay, last_error_code = v_code, locked_at = null
    where id = p_delivery_id;
    return jsonb_build_object('status', 'waiting');
  elsif p_outcome = 'rejected' then
    update public.notification_deliveries
    set status = 'failed', last_error_code = v_code, locked_at = null, verify_code = null
    where id = p_delivery_id;
    if v.channel = 'sms' and v_code is not null then
      select ph.phone_e164 into v_phone from public.member_text_phones ph
      where ph.tenant_id = v.tenant_id and ph.user_id = v.user_id;
      perform private.text_error_effects('platform', null, v_phone, v_code);
    end if;
    return jsonb_build_object('status', 'failed');
  elsif p_outcome = 'not_configured' then
    -- Nothing was tried: give the attempt back and look again in 10 minutes.
    update public.notification_deliveries
    set status = 'waiting', attempts = greatest(attempts - 1, 0), next_attempt_at = now() + interval '10 minutes',
        skip_reason = case v.channel when 'email' then 'email_not_set_up' else 'not_set_up' end, locked_at = null
    where id = p_delivery_id;
    return jsonb_build_object('status', 'waiting');
  elsif p_outcome = 'skipped' then
    update public.notification_deliveries
    set status = 'skipped', skip_reason = coalesce(lower(v_code), 'skipped'), locked_at = null, verify_code = null
    where id = p_delivery_id;
    return jsonb_build_object('status', 'skipped');
  end if;
  -- unknown: the call to the provider ended without an answer.
  update public.notification_deliveries set status = 'unknown', last_error_code = v_code, verify_code = null
  where id = p_delivery_id;
  return jsonb_build_object('status', 'unknown');
end;
$$;

-- ---------------------------------------------------------------- privileges
revoke all on function private.micros() from public, anon, authenticated;
revoke all on function private.notification_kinds() from public, anon, authenticated;
revoke all on function private.text_status_rank(text) from public, anon, authenticated;
revoke all on function private.status_can_advance(text, text) from public, anon, authenticated;
revoke all on function private.delivery_retry_delay(text, integer) from public, anon, authenticated;
revoke all on function private.text_error_effects(text, uuid, text, text) from public, anon, authenticated;
revoke all on function private.trigger_failed(text, text) from public, anon, authenticated;
revoke all on function private.notify(uuid, text, text, uuid, boolean, text, uuid, uuid, text, text, text) from public, anon, authenticated;
revoke all on function private.notify_urgent_call(uuid, text, uuid, text, text) from public, anon, authenticated;
revoke all on function private.call_needs_person(text, text, text) from public, anon, authenticated;
revoke all on function private.calls_notify_trigger() from public, anon, authenticated;
revoke all on function private.leads_notify_trigger() from public, anon, authenticated;
revoke all on function private.appointments_notify_trigger() from public, anon, authenticated;
revoke all on function private.calendar_connections_notify_trigger() from public, anon, authenticated;
revoke all on function private.deliveries_fallback_trigger() from public, anon, authenticated;

revoke all on function public.notification_mark_read(uuid, uuid[]) from public, anon;
revoke all on function public.notification_mark_all_read(uuid) from public, anon;
revoke all on function public.notification_dismiss(uuid, uuid) from public, anon;
revoke all on function public.notification_restore(uuid, uuid) from public, anon;
revoke all on function public.notification_pref_set(uuid, text, boolean, boolean) from public, anon;
revoke all on function public.notification_prefs_effective(uuid) from public, anon;
revoke all on function public.notification_delivery_retry(uuid, uuid) from public, anon;
grant execute on function public.notification_mark_read(uuid, uuid[]) to authenticated;
grant execute on function public.notification_mark_all_read(uuid) to authenticated;
grant execute on function public.notification_dismiss(uuid, uuid) to authenticated;
grant execute on function public.notification_restore(uuid, uuid) to authenticated;
grant execute on function public.notification_pref_set(uuid, text, boolean, boolean) to authenticated;
grant execute on function public.notification_prefs_effective(uuid) to authenticated;
grant execute on function public.notification_delivery_retry(uuid, uuid) to authenticated;

revoke all on function public.notification_deliveries_claim_service(integer) from public, anon, authenticated;
revoke all on function public.notification_delivery_finish_service(uuid, text, text, text) from public, anon, authenticated;
revoke all on function public.notify_urgent_call_service(uuid, text, uuid, text, text) from public, anon, authenticated;
revoke all on function public.notify_service(uuid, text, text, uuid, text) from public, anon, authenticated;
grant execute on function public.notification_deliveries_claim_service(integer) to service_role;
grant execute on function public.notification_delivery_finish_service(uuid, text, text, text) to service_role;
grant execute on function public.notify_urgent_call_service(uuid, text, uuid, text, text) to service_role;
grant execute on function public.notify_service(uuid, text, text, uuid, text) to service_role;
