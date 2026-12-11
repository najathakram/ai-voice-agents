-- S4 B1 | Texts: senders, consent ledger, opt-outs, caller text outbox, owner phone proof, status recorder.
-- Decision: factory/briefs/2026-12-11-s4/decision.md (option O2). Companion and prerequisite: 20261212020100_notifications.sql.
-- Sorts after P26 (20261211000700). Nothing is sent from the database: it queues, records and answers questions;
-- src/modules/texts/send.ts is the only path to Twilio.
--
-- FUNCTION CONTRACT (name, arguments, returns, who may call).
--
-- Member functions (role authenticated; owner or manager only):
--   public.member_text_phone_start(p_tenant_id uuid, p_phone_e164 text) returns jsonb
--        queues a 6 digit code text (kind verify_code, never held). {"ok":true,"expires_at"} |
--        {"error":"forbidden"|"invalid_phone"|"stopped"|"already_verified"|"too_soon"|"too_many"}; 30 seconds between
--        codes, 5 codes per hour. The code is valid 10 minutes.
--   public.member_text_phone_confirm(p_tenant_id uuid, p_code text) returns jsonb
--        {"ok":true} | {"error":"forbidden"|"no_code"|"too_many_tries"|"expired"|"wrong_code","tries_left"}; 5 tries.
--        On success the phone is verified and one consent row (scope platform, source settings) is written.
--
-- Service functions (role service_role only; revoked from public, anon, authenticated):
--   (the alert functions, including notify_urgent_call_service, are in migration 0100.)
--   public.text_consent_record_service(p_tenant_id uuid, p_provider_conversation_id text, p_phone_e164 text,
--        p_granted boolean, p_language text, p_script_version text) returns jsonb         -- the S3 seam, exact shape
--        {"id","created"} | {"error":"invalid"|"not_found"}; call_id is filled at ingest (a null call_id may be set once).
--        A yes recorded after the visit is already booked queues the confirmation then (the receptionist asks after booking).
--   public.caller_text_promise_allowed(p_tenant_id uuid, p_phone_e164 text) returns boolean   -- the S3 seam
--        true only when the business sender is ready, the number is a real E.164 number and it is not opted out
--   public.caller_texts_claim_service(p_limit integer) returns setof public.caller_texts
--        skip locked, at most one row per visit, oldest first; never takes a sending row; an expired lease (5 min)
--        makes the row unknown first
--   public.caller_text_finish_service(p_tenant_id uuid, p_id uuid, p_outcome text, p_code text, p_sid text,
--        p_until timestamptz) returns jsonb
--        outcome: sent | held | skipped | retryable | rejected | not_configured | unknown
--   public.caller_text_context_service(p_tenant_id uuid, p_id uuid) returns jsonb    -- what the gate needs for one caller text
--   public.owner_text_context_service(p_tenant_id uuid, p_delivery_id uuid) returns jsonb   -- the same for one owner text
--   public.text_status_record_service(p_table text, p_id uuid, p_message_sid text, p_status text, p_error_code text,
--        p_messaging_service_sid text) returns jsonb
--        p_table 'd' = notification_deliveries, 'c' = caller_texts. The sender is required and must map to the row's
--        business (c) or to the platform (d). Monotonic (waiting < held < sending < unknown <
--        sent < delivered; undelivered, failed, skipped are final). {"result":"applied"|"noop"|"rejected","status"|"reason"}
--   public.text_inbound_record_service(p_messaging_service_sid text, p_from_e164 text, p_message_sid text,
--        p_opt_out_type text, p_opt_out_match text) returns jsonb
--        STOP or an app keyword suppresses (scope from the Messaging Service, never from the payload); START clears
--        and never creates consent; any other reply raises customer_replied for a business sender.
--        {"result":"suppressed"|"cleared"|"replied"|"ignored"|"unknown_sender"}
--   public.text_sender_set_state_service(p_actor_user_id uuid, p_scope text, p_tenant_id uuid, p_state text,
--        p_reason text, p_messaging_service_sid text, p_phone_e164 text, p_spanish_keywords_set boolean) returns jsonb
--        platform admins only; ready is refused without a service, a phone and the Spanish keyword set; audited
--
-- LATER (review m-4): a bell alert for platform admins when the sender breaker trips; today it is an audit row and the sender state.
-- Private: private.enqueue_caller_confirmation(tenant, appointment) (the one place a first confirmation is queued; the
--   appointments trigger and text_consent_record_service both call it), the appointments trigger, private.caller_consent_for, private.text_suppress,
--   private.text_unsuppress, private.text_breaker_check, private.text_error_effects (replaces the 0100 no-op),
--   private.appointment_is_booked, private.appointment_text_version.
--
-- Tables (RLS on; clients read only what is listed):
--   text_senders      members read state (not the service id); no client writes
--   text_consents     append-only; service role only. A null call_id may be set once, nothing else changes
--   text_suppressions service role only
--   caller_texts      owners and managers of that business read (columns without provider ids); no client writes
--
-- Invariants:
--  * Tenant for an inbound or a status callback comes only from the Messaging Service to text_senders mapping.
--  * No message body, name, price or address is ever stored. Audit holds ids and enum values, never a phone number.
--  * Caller consent belongs to one call: a granted row whose conversation (or call) is the visit's, for that number.
--  * The enqueue trigger reads P26 and S3 columns (sync_version, synced_version, calendar_connection_id,
--    source_conversation_id) through to_jsonb, so this file applies and works before and after those land.
--  * A trigger that fails writes a trigger.failed audit row and lets the booking go through.

-- ---------------------------------------------------------------- constants (tune here, not in code)
create or replace function private.text_breaker_errors()
returns integer language sql immutable set search_path = '' as $$ select 3; $$;
create or replace function private.text_breaker_window()
returns interval language sql immutable set search_path = '' as $$ select interval '10 minutes'; $$;

-- ---------------------------------------------------------------- text_senders
-- One platform row (our own sender for owner alerts) and at most one row per business (its own sender for caller
-- texts). State changes only through text_sender_set_state_service (and the breaker below).
create table public.text_senders (
  id uuid primary key default gen_random_uuid(),
  scope text not null check (scope in ('platform', 'tenant')),
  tenant_id uuid references public.tenants (id) on delete cascade,
  messaging_service_sid text unique check (messaging_service_sid is null or char_length(messaging_service_sid) between 5 and 64),
  phone_e164 text check (phone_e164 is null or phone_e164 ~ '^\+[1-9][0-9]{6,14}$'),
  state text not null default 'not_set_up' check (state in ('not_set_up', 'pending', 'ready', 'suspended')),
  state_reason text check (state_reason is null or state_reason ~ '^[a-z_]{1,40}$'),
  spanish_keywords_set boolean not null default false,
  updated_at timestamptz not null default now(),
  check ((scope = 'platform') = (tenant_id is null)),
  check (state = 'not_set_up' or messaging_service_sid is not null)
);
create unique index text_senders_platform_uidx on public.text_senders (scope) where scope = 'platform';
create unique index text_senders_tenant_uidx on public.text_senders (tenant_id) where tenant_id is not null;
insert into public.text_senders (scope, state) values ('platform', 'not_set_up');

-- ---------------------------------------------------------------- text_consents (append-only ledger)
create table public.text_consents (
  id uuid primary key default gen_random_uuid(),
  seq bigint generated always as identity,
  tenant_id uuid references public.tenants (id) on delete cascade,
  phone_e164 text not null check (phone_e164 ~ '^\+[1-9][0-9]{6,14}$'),
  scope text not null check (scope in ('platform', 'tenant')),
  granted boolean not null,
  source text not null check (source in ('call_verbal', 'settings')),
  provider_conversation_id text check (provider_conversation_id is null or char_length(provider_conversation_id) between 1 and 200),
  call_id uuid,
  user_id uuid,
  language text not null check (language in ('en', 'es')),
  script_version text not null check (script_version ~ '^[A-Za-z0-9._-]{1,40}$'),
  captured_at timestamptz not null default now(),
  unique (tenant_id, id),
  foreign key (tenant_id, call_id) references public.calls (tenant_id, id),
  check ((scope = 'platform') = (tenant_id is null))
);
create index text_consents_conversation_idx on public.text_consents (tenant_id, provider_conversation_id, seq desc)
  where provider_conversation_id is not null;
create index text_consents_call_idx on public.text_consents (tenant_id, call_id, seq desc) where call_id is not null;
create index text_consents_phone_idx on public.text_consents (scope, phone_e164, seq desc);

-- Append-only: the one allowed change is setting call_id once (at ingest, when the call row finally exists).
create or replace function private.text_consents_append_only()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if tg_op = 'UPDATE' then
    if old.call_id is null and new.call_id is not null
       and (to_jsonb(new) - 'call_id') = (to_jsonb(old) - 'call_id') then
      return new;
    end if;
  end if;
  raise exception 'text_consents is append-only' using errcode = '42501';
end;
$$;
create trigger text_consents_append_only before update or delete on public.text_consents
  for each row execute function private.text_consents_append_only();

-- ---------------------------------------------------------------- text_suppressions
create table public.text_suppressions (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid references public.tenants (id) on delete cascade,
  scope text not null check (scope in ('platform', 'tenant')),
  phone_e164 text not null check (phone_e164 ~ '^\+[1-9][0-9]{6,14}$'),
  reason text not null check (reason in ('stop', 'app_keyword', 'error_21610', 'manual')),
  source_sid text check (source_sid is null or char_length(source_sid) between 1 and 64),
  created_at timestamptz not null default now(),
  cleared_at timestamptz,
  check ((scope = 'platform') = (tenant_id is null))
);
create unique index text_suppressions_active_uidx on public.text_suppressions
  (scope, (coalesce(tenant_id, '00000000-0000-0000-0000-000000000000'::uuid)), phone_e164) where cleared_at is null;

-- ---------------------------------------------------------------- caller_texts (the outbox for callers)
create table public.caller_texts (
  id uuid primary key default gen_random_uuid(),
  seq bigint generated always as identity,
  tenant_id uuid not null references public.tenants (id) on delete cascade,
  kind text not null check (kind in ('caller_confirmation', 'caller_moved', 'caller_cancelled')),
  call_id uuid,
  appointment_id uuid not null,
  to_e164 text check (to_e164 is null or to_e164 ~ '^\+[1-9][0-9]{6,14}$'),
  language text not null default 'en' check (language in ('en', 'es')),
  template_version text not null check (template_version ~ '^[A-Za-z0-9._-]{1,40}$'),
  status text not null default 'waiting' check (status in ('waiting', 'held', 'sending', 'unknown', 'sent', 'delivered',
    'undelivered', 'failed', 'skipped')),
  skip_reason text check (skip_reason is null or skip_reason ~ '^[a-z0-9_]{1,40}$'),
  held_until timestamptz,
  attempts integer not null default 0 check (attempts >= 0),
  next_attempt_at timestamptz not null default now(),
  locked_at timestamptz,
  provider_message_sid text check (provider_message_sid is null or char_length(provider_message_sid) between 1 and 64),
  error_code text check (error_code is null or error_code ~ '^[A-Za-z0-9_]{1,40}$'),
  dedupe_key text not null check (char_length(dedupe_key) between 1 and 200),
  -- What the text describes: the visit start and the version of the visit it was written for (see
  -- private.appointment_text_version). The gate skips a text whose visit has moved on.
  visit_starts_at timestamptz not null,
  appointment_version bigint not null,
  consent_id uuid,
  superseded_by uuid,
  sent_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (tenant_id, id),
  unique (tenant_id, dedupe_key),
  foreign key (tenant_id, appointment_id) references public.appointments (tenant_id, id),
  foreign key (tenant_id, call_id) references public.calls (tenant_id, id),
  foreign key (tenant_id, consent_id) references public.text_consents (tenant_id, id),
  foreign key (tenant_id, superseded_by) references public.caller_texts (tenant_id, id),
  check ((status = 'held') = (held_until is not null))
);
create unique index caller_texts_sid_uidx on public.caller_texts (provider_message_sid) where provider_message_sid is not null;
create index caller_texts_appointment_idx on public.caller_texts (tenant_id, appointment_id, seq desc);
create index caller_texts_ready_idx on public.caller_texts (next_attempt_at) where status = 'waiting';
create index caller_texts_held_idx on public.caller_texts (held_until) where status = 'held';
create index caller_texts_sending_idx on public.caller_texts (locked_at) where status = 'sending';
create trigger caller_texts_updated_at before update on public.caller_texts
  for each row execute function private.set_updated_at();

-- ---------------------------------------------------------------- RLS
alter table public.text_senders enable row level security;
alter table public.text_consents enable row level security;
alter table public.text_suppressions enable row level security;
alter table public.caller_texts enable row level security;

revoke all on public.text_senders, public.text_consents, public.text_suppressions, public.caller_texts from anon, authenticated;
-- The Messaging Service id and the reason stay server side; the screens only need the state.
grant select (id, scope, tenant_id, phone_e164, state, spanish_keywords_set, updated_at) on public.text_senders to authenticated;
grant select (id, tenant_id, kind, call_id, appointment_id, to_e164, language, status, skip_reason, held_until, attempts,
  visit_starts_at, superseded_by, sent_at, created_at, updated_at) on public.caller_texts to authenticated;
-- text_consents and text_suppressions: no grant and no policy (service role only).

create policy text_senders_select on public.text_senders for select to authenticated
  using (scope = 'platform' or (select private.is_member(tenant_id)));
create policy caller_texts_select on public.caller_texts for select to authenticated
  using ((select private.has_role(tenant_id, array['owner', 'manager']::public.member_role[])));

create trigger text_senders_no_truncate before truncate on public.text_senders
  for each statement execute function private.forbid_truncate();
create trigger text_consents_no_truncate before truncate on public.text_consents
  for each statement execute function private.forbid_truncate();
create trigger text_suppressions_no_truncate before truncate on public.text_suppressions
  for each statement execute function private.forbid_truncate();
create trigger caller_texts_no_truncate before truncate on public.caller_texts
  for each statement execute function private.forbid_truncate();

-- ---------------------------------------------------------------- suppression helpers
-- Adds an opt-out for the sender's scope. Platform scope is keyed by phone across every business, and stops every
-- verified owner phone with that number.
create or replace function private.text_suppress(p_scope text, p_tenant_id uuid, p_phone text, p_reason text, p_sid text)
returns uuid
language plpgsql
set search_path = ''
as $$
declare
  v_id uuid;
begin
  insert into public.text_suppressions (tenant_id, scope, phone_e164, reason, source_sid)
  values (p_tenant_id, p_scope, p_phone, p_reason, p_sid)
  on conflict (scope, (coalesce(tenant_id, '00000000-0000-0000-0000-000000000000'::uuid)), phone_e164)
    where cleared_at is null do nothing
  returning id into v_id;
  if p_scope = 'platform' then
    update public.member_text_phones set state = 'stopped' where phone_e164 = p_phone and state <> 'stopped';
  end if;
  if v_id is not null then
    perform private.write_audit(p_tenant_id, null, 'provider', 'text_suppression.added', 'text_suppression', v_id,
      jsonb_build_object('scope', p_scope, 'reason', p_reason));
  end if;
  return v_id;
end;
$$;

-- START: lifts the opt-out. It never creates consent: an owner phone goes back to what it was, a caller needs a new yes.
create or replace function private.text_unsuppress(p_scope text, p_tenant_id uuid, p_phone text)
returns boolean
language plpgsql
set search_path = ''
as $$
declare
  v_id uuid;
begin
  update public.text_suppressions set cleared_at = now()
  where scope = p_scope and tenant_id is not distinct from p_tenant_id and phone_e164 = p_phone and cleared_at is null
  returning id into v_id;
  if p_scope = 'platform' then
    update public.member_text_phones
    set state = case when verified_at is not null then 'verified' else 'unverified' end
    where phone_e164 = p_phone and state = 'stopped';
  end if;
  if v_id is not null then
    perform private.write_audit(p_tenant_id, null, 'provider', 'text_suppression.cleared', 'text_suppression', v_id,
      jsonb_build_object('scope', p_scope));
  end if;
  return v_id is not null;
end;
$$;

-- The breaker: enough carrier level errors (30034, 30007) inside the window suspend a ready sender. A platform
-- admin sees it in text_senders and in the audit log (action text_sender.suspended).
create or replace function private.text_breaker_check(p_scope text, p_tenant_id uuid)
returns void
language plpgsql
set search_path = ''
as $$
declare
  v_n integer;
  v_sender uuid;
begin
  if p_scope = 'platform' then
    select count(*) into v_n from public.notification_deliveries d
    where d.channel = 'sms' and d.last_error_code in ('30034', '30007') and d.updated_at > now() - private.text_breaker_window();
  else
    select count(*) into v_n from public.caller_texts c
    where c.tenant_id = p_tenant_id and c.error_code in ('30034', '30007') and c.updated_at > now() - private.text_breaker_window();
  end if;
  if v_n >= private.text_breaker_errors() then
    update public.text_senders set state = 'suspended', state_reason = 'carrier_errors'
    where scope = p_scope and tenant_id is not distinct from p_tenant_id and state = 'ready'
    returning id into v_sender;
    if v_sender is not null then
      perform private.write_audit(p_tenant_id, null, 'service', 'text_sender.suspended', 'text_sender', v_sender,
        jsonb_build_object('scope', p_scope, 'errors', v_n));
    end if;
  end if;
end;
$$;

-- Replaces the 0100 no-op. 21610 means the person blocked us: suppress. Carrier errors feed the breaker.
create or replace function private.text_error_effects(p_scope text, p_tenant_id uuid, p_phone text, p_code text)
returns void
language plpgsql
set search_path = ''
as $$
begin
  if p_code = '21610' and p_phone is not null then
    perform private.text_suppress(p_scope, p_tenant_id, p_phone, 'error_21610', null);
  end if;
  if p_code in ('30034', '30007') then
    perform private.text_breaker_check(p_scope, p_tenant_id);
  end if;
end;
$$;

-- ---------------------------------------------------------------- consent lookup (shared by the trigger and the gate)
-- The newest consent row for this call: matched by call id or by the provider conversation id, for one number or
-- (p_phone null) any number. Consent from another call never matches: it does not cover a new visit.
create or replace function private.caller_consent_for(p_tenant_id uuid, p_call_id uuid, p_conversation_id text, p_phone text)
returns setof public.text_consents
language sql
stable
set search_path = ''
as $$
  select tc.*
  from public.text_consents tc
  where tc.tenant_id = p_tenant_id and tc.scope = 'tenant'
    and (p_phone is null or tc.phone_e164 = p_phone)
    and ((p_call_id is not null and tc.call_id = p_call_id)
         or (p_conversation_id is not null and tc.provider_conversation_id = p_conversation_id))
  order by tc.seq desc
  limit 1;
$$;

-- ---------------------------------------------------------------- the visit, as the texts see it
-- Booked: confirmed, and (when P26 columns exist) the calendar has caught up or there is no calendar connection.
-- At main a visit is confirmed only after the calendar write, so booked = confirmed.
create or replace function private.appointment_is_booked(p_row jsonb)
returns boolean
language sql
immutable
set search_path = ''
as $$
  select (p_row ->> 'status') = 'confirmed'
    and (
      not (p_row ? 'sync_version')
      or coalesce(p_row ->> 'calendar_connection_id', p_row ->> 'external_connection_id') is null
      or ((p_row ->> 'synced_version') is not null and (p_row ->> 'synced_version') = (p_row ->> 'sync_version'))
    )
    -- A move that the calendar has not accepted yet keeps the visit confirmed with pending_change set: not settled.
    and (p_row ->> 'pending_change') is null;
$$;

-- What a text was written for: the visit start (to the second) and whether it is cancelled.
create or replace function private.appointment_text_version(p_starts_at timestamptz, p_status text)
returns bigint
language sql
immutable
set search_path = ''
as $$
  select floor(extract(epoch from p_starts_at))::bigint * 10 + case when p_status = 'cancelled' then 1 else 0 end;
$$;

-- ---------------------------------------------------------------- the first confirmation (one place)
-- Called by the appointments trigger (the visit just became booked) and by text_consent_record_service (a yes arrived
-- after the visit was booked, which is the order the receptionist uses). Locks the visit first (L-017), checks that it
-- is booked and has no confirmation or move text yet, finds the consent for its call and queues one caller_confirmation.
-- Returns the new text id, or null when nothing was queued.
create or replace function private.enqueue_caller_confirmation(p_tenant_id uuid, p_appointment_id uuid)
returns uuid
language plpgsql
set search_path = ''
as $$
declare
  a public.appointments;
  v_row jsonb;
  v_conv text;
  v_consent public.text_consents;
  v_seq integer;
  v_id uuid;
begin
  select * into a from public.appointments x where x.id = p_appointment_id and x.tenant_id = p_tenant_id for update;
  if not found then
    return null;
  end if;
  v_row := to_jsonb(a);
  if a.source_call_id is null and (v_row ->> 'source_conversation_id') is null then
    return null;
  end if;
  if not private.appointment_is_booked(v_row) then
    return null;
  end if;
  if exists (select 1 from public.caller_texts t
             where t.tenant_id = a.tenant_id and t.appointment_id = a.id and t.kind in ('caller_confirmation', 'caller_moved')) then
    return null;
  end if;
  v_conv := coalesce(v_row ->> 'source_conversation_id',
    (select c.provider_conversation_id from public.calls c where c.id = a.source_call_id and c.tenant_id = a.tenant_id));
  select * into v_consent from private.caller_consent_for(a.tenant_id, a.source_call_id, v_conv, null);
  if not found or not v_consent.granted then
    return null;
  end if;
  select count(*) + 1 into v_seq from public.caller_texts t where t.tenant_id = a.tenant_id and t.appointment_id = a.id;
  insert into public.caller_texts (tenant_id, kind, call_id, appointment_id, to_e164, language, template_version, status,
    dedupe_key, visit_starts_at, appointment_version, consent_id)
  values (a.tenant_id, 'caller_confirmation', a.source_call_id, a.id, v_consent.phone_e164, v_consent.language, 'caller-v1',
    'waiting', 'caller_confirmation:' || a.id::text || ':' || v_seq::text, a.starts_at,
    private.appointment_text_version(a.starts_at, a.status), v_consent.id)
  returning id into v_id;
  update public.caller_texts
  set status = 'skipped', skip_reason = 'superseded', superseded_by = v_id, locked_at = null, held_until = null
  where tenant_id = a.tenant_id and appointment_id = a.id and id <> v_id and status in ('waiting', 'held');
  return v_id;
end;
$$;

-- ---------------------------------------------------------------- enqueue (one AFTER UPDATE trigger on appointments)
-- caller_confirmation: the visit first becomes booked, a granted consent belongs to its call, and no earlier text exists.
-- caller_moved: booked again with a start that differs from the start of the last text for the visit. Undo of "Mark
--   done", no_show back to confirmed and a reverted move leave the start equal to the last texted start: nothing.
-- caller_cancelled: the visit is cancelled after a confirmation or move was queued or sent.
-- A new row marks the visit's unsent rows skipped (superseded). A visit with no call (made by a person) has no consent.
create or replace function private.appointments_caller_text_trigger()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_new jsonb := to_jsonb(new);
  v_old jsonb := to_jsonb(old);
  v_last public.caller_texts;
  v_kind text;
  v_to text;
  v_lang text;
  v_consent_id uuid;
  v_seq integer;
  v_id uuid;
begin
  begin
    if new.source_call_id is null and (v_new ->> 'source_conversation_id') is null then
      return null;
    end if;

    if new.status = 'cancelled' and old.status <> 'cancelled' then
      select * into v_last from public.caller_texts t
      where t.tenant_id = new.tenant_id and t.appointment_id = new.id
        and t.kind in ('caller_confirmation', 'caller_moved')
        and t.status in ('waiting', 'held', 'sending', 'unknown', 'sent', 'delivered')
      order by t.seq desc limit 1;
      if not found then
        return null;
      end if;
      v_kind := 'caller_cancelled';
    elsif private.appointment_is_booked(v_new) and old.status not in ('completed', 'no_show') then
      select * into v_last from public.caller_texts t
      where t.tenant_id = new.tenant_id and t.appointment_id = new.id
        and t.kind in ('caller_confirmation', 'caller_moved')
      order by t.seq desc limit 1;
      if not found then
        if private.appointment_is_booked(v_old) then
          return null;
        end if;
        perform private.enqueue_caller_confirmation(new.tenant_id, new.id);
        return null;
      else
        if v_last.visit_starts_at = new.starts_at then
          return null;
        end if;
        v_kind := 'caller_moved';
      end if;
    else
      return null;
    end if;

    if v_kind in ('caller_moved', 'caller_cancelled') then
      v_to := v_last.to_e164;
      v_lang := v_last.language;
      v_consent_id := v_last.consent_id;
    end if;

    select count(*) + 1 into v_seq from public.caller_texts t where t.tenant_id = new.tenant_id and t.appointment_id = new.id;
    insert into public.caller_texts (tenant_id, kind, call_id, appointment_id, to_e164, language, template_version, status,
      dedupe_key, visit_starts_at, appointment_version, consent_id)
    values (new.tenant_id, v_kind, new.source_call_id, new.id, v_to, coalesce(v_lang, 'en'), 'caller-v1', 'waiting',
      v_kind || ':' || new.id::text || ':' || v_seq::text, new.starts_at,
      private.appointment_text_version(new.starts_at, new.status), v_consent_id)
    returning id into v_id;
    update public.caller_texts
    set status = 'skipped', skip_reason = 'superseded', superseded_by = v_id, locked_at = null, held_until = null
    where tenant_id = new.tenant_id and appointment_id = new.id and id <> v_id and status in ('waiting', 'held');
  exception when others then
    if sqlstate in ('40001', '40P01') then
      raise;
    end if;
    perform private.trigger_failed('appointments_caller_text', sqlstate);
  end;
  return null;
end;
$$;
create trigger appointments_caller_text after update on public.appointments
  for each row when (old.* is distinct from new.*)
  execute function private.appointments_caller_text_trigger();

-- A promised text that ends skipped, unknown, failed or undelivered tells a person to call (not for a replaced text).
create or replace function private.caller_texts_not_sent_trigger()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  begin
    if not (new.status = 'skipped' and coalesce(new.skip_reason, '') = 'superseded') then
      perform private.notify(new.tenant_id, 'caller_text_not_sent', 'appointment', new.appointment_id, false,
        'caller_text_not_sent:' || new.id::text, null, null, null, new.to_e164);
    end if;
  exception when others then
    if sqlstate in ('40001', '40P01') then
      raise;
    end if;
    perform private.trigger_failed('caller_texts_not_sent', sqlstate);
  end;
  return null;
end;
$$;
create trigger caller_texts_not_sent after update of status on public.caller_texts
  for each row when (new.status in ('skipped', 'unknown', 'failed', 'undelivered') and old.status is distinct from new.status)
  execute function private.caller_texts_not_sent_trigger();

-- ---------------------------------------------------------------- S3 seams
create or replace function public.text_consent_record_service(
  p_tenant_id uuid, p_provider_conversation_id text, p_phone_e164 text, p_granted boolean, p_language text,
  p_script_version text)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_conv text := btrim(p_provider_conversation_id);
  v_phone text := btrim(p_phone_e164);
  v_call_id uuid;
  v_call_tenant uuid;
  v_last public.text_consents;
  v_id uuid;
  v_appt uuid;
begin
  if v_conv is null or char_length(v_conv) not between 1 and 200
     or v_phone is null or v_phone !~ '^\+[1-9][0-9]{6,14}$'
     or p_granted is null or p_language is null or p_language not in ('en', 'es')
     or p_script_version is null or p_script_version !~ '^[A-Za-z0-9._-]{1,40}$' then
    return jsonb_build_object('error', 'invalid');
  end if;
  if not exists (select 1 from public.tenants t where t.id = p_tenant_id) then
    return jsonb_build_object('error', 'not_found');
  end if;
  select c.id, c.tenant_id into v_call_id, v_call_tenant from public.calls c
  where c.provider = 'phonic' and c.provider_conversation_id = v_conv;
  if found and v_call_tenant <> p_tenant_id then
    return jsonb_build_object('error', 'not_found');
  end if;

  -- Lock the visits of this call first (L-017); a yes may arrive after the visit was booked.
  if p_granted then
    perform 1 from public.appointments a
    where a.tenant_id = p_tenant_id
      and ((v_call_id is not null and a.source_call_id = v_call_id) or to_jsonb(a) ->> 'source_conversation_id' = v_conv)
    order by a.id for update;
  end if;
  select * into v_last from public.text_consents tc
  where tc.tenant_id = p_tenant_id and tc.scope = 'tenant' and tc.provider_conversation_id = v_conv and tc.phone_e164 = v_phone
  order by tc.seq desc limit 1;
  if found and v_last.granted = p_granted and v_last.language = p_language and v_last.script_version = p_script_version then
    return jsonb_build_object('id', v_last.id, 'created', false);
  end if;

  insert into public.text_consents (tenant_id, phone_e164, scope, granted, source, provider_conversation_id, call_id,
    language, script_version)
  values (p_tenant_id, v_phone, 'tenant', p_granted, 'call_verbal', v_conv, v_call_id, p_language, p_script_version)
  returning id into v_id;
  perform private.write_audit(p_tenant_id, null, 'service', 'text_consent.recorded', 'text_consent', v_id,
    jsonb_build_object('granted', p_granted, 'language', p_language, 'script_version', p_script_version));
  if p_granted then
    for v_appt in
      select a.id from public.appointments a
      where a.tenant_id = p_tenant_id and a.status = 'confirmed'
        and ((v_call_id is not null and a.source_call_id = v_call_id) or to_jsonb(a) ->> 'source_conversation_id' = v_conv)
      order by a.id
    loop
      perform private.enqueue_caller_confirmation(p_tenant_id, v_appt);
    end loop;
  end if;
  return jsonb_build_object('id', v_id, 'created', true);
end;
$$;

create or replace function public.caller_text_promise_allowed(p_tenant_id uuid, p_phone_e164 text)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select coalesce(p_phone_e164 ~ '^\+[1-9][0-9]{6,14}$', false)
    and exists (select 1 from public.text_senders s
                where s.scope = 'tenant' and s.tenant_id = p_tenant_id and s.state = 'ready')
    and not exists (select 1 from public.text_suppressions x
                    where x.scope = 'tenant' and x.tenant_id = p_tenant_id and x.phone_e164 = p_phone_e164
                      and x.cleared_at is null);
$$;

-- ---------------------------------------------------------------- sender state (platform admin)
create or replace function public.text_sender_set_state_service(
  p_actor_user_id uuid, p_scope text, p_tenant_id uuid, p_state text, p_reason text, p_messaging_service_sid text,
  p_phone_e164 text, p_spanish_keywords_set boolean)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v public.text_senders;
  v_reason text := nullif(btrim(p_reason), '');
  v_sid text;
  v_phone text;
  v_spanish boolean;
  v_from text;
begin
  if p_actor_user_id is null or not exists (select 1 from public.platform_admins a where a.user_id = p_actor_user_id) then
    return jsonb_build_object('error', 'not_allowed');
  end if;
  if p_scope is null or p_scope not in ('platform', 'tenant') or (p_scope = 'platform') <> (p_tenant_id is null)
     or p_state is null or p_state not in ('not_set_up', 'pending', 'ready', 'suspended')
     or (v_reason is not null and v_reason !~ '^[a-z_]{1,40}$')
     or (p_phone_e164 is not null and p_phone_e164 !~ '^\+[1-9][0-9]{6,14}$') then
    return jsonb_build_object('error', 'invalid');
  end if;
  if p_scope = 'tenant' and not exists (select 1 from public.tenants t where t.id = p_tenant_id) then
    return jsonb_build_object('error', 'not_found');
  end if;

  perform pg_advisory_xact_lock(hashtextextended('text_sender:' || p_scope || ':' || coalesce(p_tenant_id::text, ''), 0));
  select * into v from public.text_senders s where s.scope = p_scope and s.tenant_id is not distinct from p_tenant_id for update;
  if not found then
    insert into public.text_senders (scope, tenant_id) values (p_scope, p_tenant_id) returning * into v;
  end if;
  v_from := v.state;
  v_sid := coalesce(nullif(btrim(p_messaging_service_sid), ''), v.messaging_service_sid);
  v_phone := coalesce(p_phone_e164, v.phone_e164);
  v_spanish := coalesce(p_spanish_keywords_set, v.spanish_keywords_set);

  if p_state = 'ready' then
    if v_sid is null then
      return jsonb_build_object('error', 'not_ready', 'missing', 'messaging_service');
    elsif v_phone is null then
      return jsonb_build_object('error', 'not_ready', 'missing', 'phone');
    elsif not v_spanish then
      return jsonb_build_object('error', 'not_ready', 'missing', 'spanish_keywords');
    end if;
  elsif p_state <> 'not_set_up' and v_sid is null then
    return jsonb_build_object('error', 'not_ready', 'missing', 'messaging_service');
  end if;

  begin
    update public.text_senders
    set state = p_state, state_reason = v_reason, messaging_service_sid = v_sid, phone_e164 = v_phone,
        spanish_keywords_set = v_spanish, updated_at = now()
    where id = v.id;
  exception when unique_violation then
    return jsonb_build_object('error', 'sid_in_use');
  end;
  perform private.write_audit(p_tenant_id, p_actor_user_id, 'platform_admin', 'text_sender.state_set', 'text_sender', v.id,
    jsonb_build_object('scope', p_scope, 'from', v_from, 'to', p_state));
  return jsonb_build_object('id', v.id, 'state', p_state);
end;
$$;

-- ---------------------------------------------------------------- inbound (from the inbox processor)
create or replace function public.text_inbound_record_service(
  p_messaging_service_sid text, p_from_e164 text, p_message_sid text, p_opt_out_type text, p_opt_out_match text)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  s public.text_senders;
  v_phone text := btrim(p_from_e164);
  v_type text := upper(coalesce(btrim(p_opt_out_type), ''));
  v_sid text := nullif(btrim(p_message_sid), '');
begin
  select * into s from public.text_senders x where x.messaging_service_sid = btrim(p_messaging_service_sid);
  if not found then
    return jsonb_build_object('result', 'unknown_sender');
  end if;
  if v_phone is null or v_phone !~ '^\+[1-9][0-9]{6,14}$' then
    return jsonb_build_object('result', 'ignored');
  end if;

  if v_type = 'STOP' or p_opt_out_match = 'keyword_app' then
    perform private.text_suppress(s.scope, s.tenant_id, v_phone, case when v_type = 'STOP' then 'stop' else 'app_keyword' end, v_sid);
    return jsonb_build_object('result', 'suppressed', 'scope', s.scope);
  elsif v_type = 'START' then
    perform private.text_unsuppress(s.scope, s.tenant_id, v_phone);
    return jsonb_build_object('result', 'cleared', 'scope', s.scope);
  elsif v_type = 'HELP' then
    return jsonb_build_object('result', 'ignored');
  end if;

  if s.scope = 'tenant' and v_sid is not null then
    perform private.notify(s.tenant_id, 'customer_replied', 'system', null, false, 'customer_replied:' || v_sid,
      null, null, null, v_phone);
    return jsonb_build_object('result', 'replied');
  end if;
  return jsonb_build_object('result', 'ignored');
end;
$$;

-- ---------------------------------------------------------------- the one recorder of outcomes
create or replace function public.text_status_record_service(
  p_table text, p_id uuid, p_message_sid text, p_status text, p_error_code text, p_messaging_service_sid text)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_sid text := nullif(btrim(p_message_sid), '');
  v_code text := nullif(btrim(p_error_code), '');
  v_cur text;
  v_cur_sid text;
  v_tenant uuid;
  v_phone text;
  v_channel text;
  v_user uuid;
  s public.text_senders;
begin
  if p_table is null or p_table not in ('d', 'c') or p_id is null
     or v_sid is null or v_sid !~ '^[A-Za-z0-9]{6,64}$'
     or p_status is null or p_status not in ('sent', 'delivered', 'undelivered', 'failed')
     or (v_code is not null and v_code !~ '^[0-9]{3,6}$') then
    return jsonb_build_object('result', 'rejected', 'reason', 'invalid');
  end if;

  if p_table = 'd' then
    select d.status, d.provider_message_id, d.tenant_id, d.channel, d.user_id
      into v_cur, v_cur_sid, v_tenant, v_channel, v_user
    from public.notification_deliveries d where d.id = p_id for update;
    if not found or v_channel <> 'sms' then
      return jsonb_build_object('result', 'rejected', 'reason', 'not_found');
    end if;
    select ph.phone_e164 into v_phone from public.member_text_phones ph where ph.tenant_id = v_tenant and ph.user_id = v_user;
  else
    select c.status, c.provider_message_sid, c.tenant_id, c.to_e164
      into v_cur, v_cur_sid, v_tenant, v_phone
    from public.caller_texts c where c.id = p_id for update;
    if not found then
      return jsonb_build_object('result', 'rejected', 'reason', 'not_found');
    end if;
  end if;

  -- The tenant of a callback is the tenant of its Messaging Service, never a value in the payload.
  select * into s from public.text_senders x where x.messaging_service_sid = nullif(btrim(p_messaging_service_sid), '');
  if not found then
    return jsonb_build_object('result', 'rejected', 'reason', 'unknown_sender');
  end if;
  if (p_table = 'd' and s.scope <> 'platform') or (p_table = 'c' and (s.scope <> 'tenant' or s.tenant_id <> v_tenant)) then
    return jsonb_build_object('result', 'rejected', 'reason', 'sender_mismatch');
  end if;

  if v_cur_sid is not null and v_cur_sid <> v_sid then
    return jsonb_build_object('result', 'rejected', 'reason', 'sid_mismatch');
  end if;
  if v_cur_sid is null and v_cur not in ('sending', 'unknown') then
    return jsonb_build_object('result', 'rejected', 'reason', 'unexpected');
  end if;

  if not private.status_can_advance(v_cur, p_status) then
    if v_cur_sid is null then
      if p_table = 'd' then
        update public.notification_deliveries set provider_message_id = v_sid where id = p_id;
      else
        update public.caller_texts set provider_message_sid = v_sid where id = p_id;
      end if;
    end if;
    return jsonb_build_object('result', 'noop', 'status', v_cur);
  end if;

  if p_table = 'd' then
    update public.notification_deliveries
    set status = p_status, provider_message_id = v_sid, last_error_code = coalesce(v_code, last_error_code), locked_at = null,
        verify_code = null, sent_at = case when p_status = 'sent' then coalesce(sent_at, now()) else sent_at end
    where id = p_id;
  else
    update public.caller_texts
    set status = p_status, provider_message_sid = v_sid, error_code = coalesce(v_code, error_code), locked_at = null,
        held_until = null, sent_at = case when p_status = 'sent' then coalesce(sent_at, now()) else sent_at end
    where id = p_id;
  end if;
  if v_code is not null then
    perform private.text_error_effects(case when p_table = 'd' then 'platform' else 'tenant' end,
      case when p_table = 'd' then null else v_tenant end, v_phone, v_code);
  end if;
  return jsonb_build_object('result', 'applied', 'status', p_status);
end;
$$;

-- ---------------------------------------------------------------- caller text worker functions
create or replace function public.caller_texts_claim_service(p_limit integer)
returns setof public.caller_texts
language plpgsql
security definer
set search_path = ''
as $$
begin
  update public.caller_texts set status = 'unknown', locked_at = null
  where status = 'sending' and locked_at < now() - interval '5 minutes';

  return query
    with eligible as (
      select distinct on (c.tenant_id, c.appointment_id) c.id, c.seq
      from public.caller_texts c
      where ((c.status = 'waiting' and c.next_attempt_at <= now()) or (c.status = 'held' and c.held_until <= now()))
        and not exists (select 1 from public.caller_texts s
                        where s.tenant_id = c.tenant_id and s.appointment_id = c.appointment_id and s.status = 'sending')
      order by c.tenant_id, c.appointment_id, c.seq
    ), picked as (
      select c.id
      from public.caller_texts c
      join eligible e on e.id = c.id
      order by e.seq
      limit least(greatest(coalesce(p_limit, 1), 1), 100)
      for update of c skip locked
    ), claimed as (
      update public.caller_texts c
      set status = 'sending', attempts = c.attempts + 1, locked_at = now(), held_until = null
      from picked
      where c.id = picked.id
      returning c.*
    )
    select * from claimed;
end;
$$;

create or replace function public.caller_text_finish_service(
  p_tenant_id uuid, p_id uuid, p_outcome text, p_code text, p_sid text, p_until timestamptz)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v public.caller_texts;
  v_code text := nullif(btrim(p_code), '');
  v_sid text := nullif(btrim(p_sid), '');
  v_delay interval;
begin
  if p_outcome is null or p_outcome not in ('sent', 'held', 'skipped', 'retryable', 'rejected', 'not_configured', 'unknown')
     or (v_code is not null and v_code !~ '^[A-Za-z0-9_]{1,40}$')
     or (v_sid is not null and v_sid !~ '^[A-Za-z0-9]{6,64}$')
     or (p_outcome = 'held' and (p_until is null or p_until <= now())) then
    return jsonb_build_object('error', 'invalid');
  end if;
  select * into v from public.caller_texts c where c.id = p_id and c.tenant_id = p_tenant_id for update;
  if not found then
    return jsonb_build_object('error', 'not_found');
  end if;

  if p_outcome = 'sent' then
    if private.status_can_advance(v.status, 'sent') then
      update public.caller_texts
      set status = 'sent', provider_message_sid = coalesce(provider_message_sid, v_sid), sent_at = now(),
          locked_at = null, error_code = null
      where id = p_id;
      return jsonb_build_object('status', 'sent');
    end if;
    update public.caller_texts set provider_message_sid = coalesce(provider_message_sid, v_sid)
    where id = p_id and provider_message_sid is null and v_sid is not null;
    return jsonb_build_object('status', v.status, 'noop', true);
  end if;

  if v.status <> 'sending' then
    return jsonb_build_object('status', v.status, 'noop', true);
  end if;

  if p_outcome = 'held' then
    update public.caller_texts
    set status = 'held', held_until = p_until, attempts = greatest(attempts - 1, 0), locked_at = null
    where id = p_id;
    return jsonb_build_object('status', 'held');
  elsif p_outcome = 'skipped' then
    update public.caller_texts
    set status = 'skipped', skip_reason = coalesce(lower(v_code), 'skipped'), locked_at = null
    where id = p_id;
    return jsonb_build_object('status', 'skipped');
  elsif p_outcome = 'retryable' then
    v_delay := private.delivery_retry_delay('sms', v.attempts);
    if v_delay is null then
      update public.caller_texts set status = 'failed', error_code = v_code, locked_at = null where id = p_id;
      return jsonb_build_object('status', 'failed');
    end if;
    update public.caller_texts
    set status = 'waiting', next_attempt_at = now() + v_delay, error_code = v_code, locked_at = null
    where id = p_id;
    return jsonb_build_object('status', 'waiting');
  elsif p_outcome = 'rejected' then
    update public.caller_texts set status = 'failed', error_code = v_code, locked_at = null where id = p_id;
    if v_code is not null then
      perform private.text_error_effects('tenant', v.tenant_id, v.to_e164, v_code);
    end if;
    return jsonb_build_object('status', 'failed');
  elsif p_outcome = 'not_configured' then
    update public.caller_texts
    set status = 'waiting', attempts = greatest(attempts - 1, 0), next_attempt_at = now() + interval '10 minutes',
        skip_reason = 'not_set_up', locked_at = null
    where id = p_id;
    return jsonb_build_object('status', 'waiting');
  end if;
  update public.caller_texts set status = 'unknown', error_code = v_code where id = p_id;
  return jsonb_build_object('status', 'unknown');
end;
$$;

-- ---------------------------------------------------------------- what the gate needs for one text
-- Everything the TS gate reads, in one answer, so the gate stays a pure function. Live values: consent, opt-out,
-- sender state and the visit are read now, not copied at queue time.
create or replace function public.caller_text_context_service(p_tenant_id uuid, p_id uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  ct public.caller_texts;
  a public.appointments;
  t public.tenants;
  v_call public.calls;
  v_consent public.text_consents;
  v_sender public.text_senders;
  v_call_id uuid;
  v_granted boolean := false;
  v_suppressed boolean;
  v_first boolean;
begin
  select * into ct from public.caller_texts c where c.id = p_id and c.tenant_id = p_tenant_id;
  if not found then
    return jsonb_build_object('error', 'not_found');
  end if;
  select * into a from public.appointments x where x.id = ct.appointment_id and x.tenant_id = ct.tenant_id;
  select * into t from public.tenants x where x.id = ct.tenant_id;
  v_call_id := coalesce(ct.call_id, a.source_call_id);
  if v_call_id is not null then
    select * into v_call from public.calls x where x.id = v_call_id and x.tenant_id = ct.tenant_id;
  end if;
  select * into v_consent
  from private.caller_consent_for(ct.tenant_id, v_call_id,
    coalesce(to_jsonb(a) ->> 'source_conversation_id', v_call.provider_conversation_id), ct.to_e164);
  if found then
    v_granted := v_consent.granted;
  end if;
  select * into v_sender from public.text_senders x where x.scope = 'tenant' and x.tenant_id = ct.tenant_id;
  v_suppressed := ct.to_e164 is not null and exists (
    select 1 from public.text_suppressions x
    where x.scope = 'tenant' and x.tenant_id = ct.tenant_id and x.phone_e164 = ct.to_e164 and x.cleared_at is null);
  -- First text: no earlier text to this number for this business reached the caller (sent or delivered; undelivered
  -- and failed did not). That text carries the rates and STOP and HELP line.
  v_first := not exists (
    select 1 from public.caller_texts x
    where x.tenant_id = ct.tenant_id and x.to_e164 = ct.to_e164 and x.id <> ct.id
      and x.status in ('sent', 'delivered'));
  return jsonb_build_object(
    'first_text', v_first,
    'id', ct.id, 'kind', ct.kind, 'status', ct.status, 'language', ct.language, 'template_version', ct.template_version,
    'to_e164', ct.to_e164, 'attempts', ct.attempts, 'appointment_id', ct.appointment_id,
    'appointment_version', ct.appointment_version,
    'current_version', private.appointment_text_version(a.starts_at, a.status),
    'visit_starts_at', ct.visit_starts_at, 'current_starts_at', a.starts_at, 'visit_status', a.status,
    'business_name', t.name, 'timezone', t.timezone, 'business_phone_e164', v_call.dialed_e164,
    'consent_granted', v_granted, 'suppressed', v_suppressed,
    'sender_state', coalesce(v_sender.state, 'not_set_up'),
    'messaging_service_sid', v_sender.messaging_service_sid);
end;
$$;

create or replace function public.owner_text_context_service(p_tenant_id uuid, p_delivery_id uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  d public.notification_deliveries;
  t public.tenants;
  ph public.member_text_phones;
  e public.notification_events;
  v_sender public.text_senders;
  v_granted boolean := false;
  v_suppressed boolean := false;
begin
  select * into d from public.notification_deliveries x
  where x.id = p_delivery_id and x.tenant_id = p_tenant_id and x.channel = 'sms';
  if not found then
    return jsonb_build_object('error', 'not_found');
  end if;
  select * into t from public.tenants x where x.id = d.tenant_id;
  select * into ph from public.member_text_phones x where x.tenant_id = d.tenant_id and x.user_id = d.user_id;
  if d.notification_id is not null then
    select ev.* into e
    from public.notifications n
    join public.notification_events ev on ev.tenant_id = n.tenant_id and ev.id = n.event_id
    where n.tenant_id = d.tenant_id and n.id = d.notification_id;
  end if;
  select * into v_sender from public.text_senders x where x.scope = 'platform';
  if ph.phone_e164 is not null then
    select coalesce((select tc.granted from public.text_consents tc
                     where tc.scope = 'platform' and tc.phone_e164 = ph.phone_e164
                     order by tc.seq desc limit 1), false) into v_granted;
    v_suppressed := exists (select 1 from public.text_suppressions x
                            where x.scope = 'platform' and x.phone_e164 = ph.phone_e164 and x.cleared_at is null);
  end if;
  return jsonb_build_object(
    'id', d.id, 'kind', d.kind, 'status', d.status, 'attempts', d.attempts, 'user_id', d.user_id,
    'created_at', d.created_at, 'verify_code', d.verify_code,
    'phone_e164', ph.phone_e164, 'phone_state', ph.state,
    'consent_granted', v_granted, 'suppressed', v_suppressed,
    'sender_state', coalesce(v_sender.state, 'not_set_up'), 'messaging_service_sid', v_sender.messaging_service_sid,
    'business_name', t.name, 'timezone', t.timezone,
    'event_kind', e.kind, 'event_urgent', e.urgent, 'event_reason', e.reason, 'event_phone_e164', e.phone_e164,
    'event_subject_id', e.subject_id, 'event_created_at', e.created_at);
end;
$$;

-- ---------------------------------------------------------------- owner phone proof
create or replace function public.member_text_phone_start(p_tenant_id uuid, p_phone_e164 text)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid uuid := auth.uid();
  v_phone text := btrim(p_phone_e164);
  v_row public.member_text_phones;
  v_bytes bytea;
  v_code text;
  v_salt text;
  v_hash text;
  v_expires timestamptz := now() + interval '10 minutes';
begin
  if v_uid is null then
    raise exception 'not authenticated' using errcode = '42501';
  end if;
  if not private.has_role(p_tenant_id, array['owner', 'manager']::public.member_role[]) then
    return jsonb_build_object('error', 'forbidden');
  end if;
  if v_phone is null or v_phone !~ '^\+[1-9][0-9]{6,14}$' then
    return jsonb_build_object('error', 'invalid_phone');
  end if;
  if exists (select 1 from public.text_suppressions x
             where x.scope = 'platform' and x.phone_e164 = v_phone and x.cleared_at is null) then
    return jsonb_build_object('error', 'stopped');
  end if;

  select * into v_row from public.member_text_phones p where p.tenant_id = p_tenant_id and p.user_id = v_uid for update;
  if found then
    if v_row.phone_e164 = v_phone and v_row.state = 'verified' then
      return jsonb_build_object('error', 'already_verified');
    end if;
    if v_row.code_sent_at is not null and v_row.code_sent_at > now() - interval '30 seconds' then
      return jsonb_build_object('error', 'too_soon');
    end if;
    if v_row.window_started_at is not null and v_row.window_started_at > now() - interval '1 hour'
       and v_row.starts_in_window >= 5 then
      return jsonb_build_object('error', 'too_many');
    end if;
  end if;

  v_bytes := extensions.gen_random_bytes(4);
  v_code := lpad(((get_byte(v_bytes, 0)::bigint * 16777216 + get_byte(v_bytes, 1)::bigint * 65536
                   + get_byte(v_bytes, 2)::bigint * 256 + get_byte(v_bytes, 3)::bigint) % 1000000)::text, 6, '0');
  v_salt := encode(extensions.gen_random_bytes(8), 'hex');
  v_hash := v_salt || '$' || encode(extensions.digest(v_salt || ':' || v_code, 'sha256'), 'hex');

  insert into public.member_text_phones as p (tenant_id, user_id, phone_e164, state, code_hash, code_expires_at, attempts,
    code_sent_at, window_started_at, starts_in_window)
  values (p_tenant_id, v_uid, v_phone, 'unverified', v_hash, v_expires, 0, now(), now(), 1)
  on conflict (tenant_id, user_id) do update
    set phone_e164 = excluded.phone_e164, state = 'unverified', code_hash = excluded.code_hash,
        code_expires_at = excluded.code_expires_at, attempts = 0, code_sent_at = now(), verified_at = null,
        window_started_at = case when p.window_started_at is null or p.window_started_at <= now() - interval '1 hour'
                                 then now() else p.window_started_at end,
        starts_in_window = case when p.window_started_at is null or p.window_started_at <= now() - interval '1 hour'
                                then 1 else p.starts_in_window + 1 end;

  -- An older code that was not sent yet is replaced by this one.
  update public.notification_deliveries
  set status = 'skipped', skip_reason = 'superseded', verify_code = null
  where tenant_id = p_tenant_id and user_id = v_uid and kind = 'verify_code' and status = 'waiting';
  insert into public.notification_deliveries (tenant_id, user_id, kind, channel, verify_code)
  values (p_tenant_id, v_uid, 'verify_code', 'sms', v_code);

  perform private.write_audit(p_tenant_id, v_uid, 'user', 'member_text_phone.verify_started', 'member_text_phone', v_uid,
    '{}'::jsonb);
  return jsonb_build_object('ok', true, 'expires_at', v_expires);
end;
$$;

create or replace function public.member_text_phone_confirm(p_tenant_id uuid, p_code text)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid uuid := auth.uid();
  v_code text := btrim(p_code);
  v_row public.member_text_phones;
  v_salt text;
begin
  if v_uid is null then
    raise exception 'not authenticated' using errcode = '42501';
  end if;
  if not private.has_role(p_tenant_id, array['owner', 'manager']::public.member_role[]) then
    return jsonb_build_object('error', 'forbidden');
  end if;
  select * into v_row from public.member_text_phones p where p.tenant_id = p_tenant_id and p.user_id = v_uid for update;
  if not found or v_row.state <> 'unverified' or v_row.code_hash is null then
    return jsonb_build_object('error', 'no_code');
  end if;
  if v_row.attempts >= 5 then
    return jsonb_build_object('error', 'too_many_tries');
  end if;
  if v_row.code_expires_at is null or v_row.code_expires_at < now() then
    return jsonb_build_object('error', 'expired');
  end if;

  -- Every try counts, right or wrong, and the count is kept even when the answer is no.
  update public.member_text_phones set attempts = attempts + 1
  where tenant_id = p_tenant_id and user_id = v_uid;
  v_salt := split_part(v_row.code_hash, '$', 1);
  if v_code is null or v_code !~ '^[0-9]{6}$'
     or v_row.code_hash <> v_salt || '$' || encode(extensions.digest(v_salt || ':' || v_code, 'sha256'), 'hex') then
    return jsonb_build_object('error', 'wrong_code', 'tries_left', 5 - (v_row.attempts + 1));
  end if;

  update public.member_text_phones
  set state = 'verified', verified_at = now(), code_hash = null, code_expires_at = null, attempts = 0
  where tenant_id = p_tenant_id and user_id = v_uid;
  update public.notification_deliveries set verify_code = null
  where tenant_id = p_tenant_id and user_id = v_uid and kind = 'verify_code' and verify_code is not null;
  insert into public.text_consents (tenant_id, phone_e164, scope, granted, source, user_id, language, script_version)
  values (null, v_row.phone_e164, 'platform', true, 'settings', v_uid, 'en', 'settings-v1');
  perform private.write_audit(p_tenant_id, v_uid, 'user', 'member_text_phone.verified', 'member_text_phone', v_uid, '{}'::jsonb);
  return jsonb_build_object('ok', true);
end;
$$;

-- ---------------------------------------------------------------- privileges
revoke all on function private.text_breaker_errors() from public, anon, authenticated;
revoke all on function private.text_breaker_window() from public, anon, authenticated;
revoke all on function private.text_consents_append_only() from public, anon, authenticated;
revoke all on function private.text_suppress(text, uuid, text, text, text) from public, anon, authenticated;
revoke all on function private.text_unsuppress(text, uuid, text) from public, anon, authenticated;
revoke all on function private.text_breaker_check(text, uuid) from public, anon, authenticated;
revoke all on function private.text_error_effects(text, uuid, text, text) from public, anon, authenticated;
revoke all on function private.caller_consent_for(uuid, uuid, text, text) from public, anon, authenticated;
revoke all on function private.appointment_is_booked(jsonb) from public, anon, authenticated;
revoke all on function private.enqueue_caller_confirmation(uuid, uuid) from public, anon, authenticated;
revoke all on function private.appointment_text_version(timestamptz, text) from public, anon, authenticated;
revoke all on function private.appointments_caller_text_trigger() from public, anon, authenticated;
revoke all on function private.caller_texts_not_sent_trigger() from public, anon, authenticated;

revoke all on function public.member_text_phone_start(uuid, text) from public, anon;
revoke all on function public.member_text_phone_confirm(uuid, text) from public, anon;
grant execute on function public.member_text_phone_start(uuid, text) to authenticated;
grant execute on function public.member_text_phone_confirm(uuid, text) to authenticated;

revoke all on function public.text_consent_record_service(uuid, text, text, boolean, text, text) from public, anon, authenticated;
revoke all on function public.caller_text_promise_allowed(uuid, text) from public, anon, authenticated;
revoke all on function public.text_sender_set_state_service(uuid, text, uuid, text, text, text, text, boolean) from public, anon, authenticated;
revoke all on function public.text_inbound_record_service(text, text, text, text, text) from public, anon, authenticated;
revoke all on function public.text_status_record_service(text, uuid, text, text, text, text) from public, anon, authenticated;
revoke all on function public.caller_texts_claim_service(integer) from public, anon, authenticated;
revoke all on function public.caller_text_finish_service(uuid, uuid, text, text, text, timestamptz) from public, anon, authenticated;
revoke all on function public.caller_text_context_service(uuid, uuid) from public, anon, authenticated;
revoke all on function public.owner_text_context_service(uuid, uuid) from public, anon, authenticated;
grant execute on function public.text_consent_record_service(uuid, text, text, boolean, text, text) to service_role;
grant execute on function public.caller_text_promise_allowed(uuid, text) to service_role;
grant execute on function public.text_sender_set_state_service(uuid, text, uuid, text, text, text, text, boolean) to service_role;
grant execute on function public.text_inbound_record_service(text, text, text, text, text) to service_role;
grant execute on function public.text_status_record_service(text, uuid, text, text, text, text) to service_role;
grant execute on function public.caller_texts_claim_service(integer) to service_role;
grant execute on function public.caller_text_finish_service(uuid, uuid, text, text, text, timestamptz) to service_role;
grant execute on function public.caller_text_context_service(uuid, uuid) to service_role;
grant execute on function public.owner_text_context_service(uuid, uuid) to service_role;
