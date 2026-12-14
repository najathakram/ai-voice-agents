-- Q45 voice booking (docs/adr/ADR-q45-voice-booking.md, section 4). Forward migration; nothing earlier is edited.
--  * appointments.source_conversation_id: the provider conversation a visit was made in (the text and notification triggers
--    already read it through to_jsonb; the column was never added). At most one LIVE visit per conversation.
--  * the tool_calls tool list and tool_call_begin_service accept check_availability and book_visit.
--  * private.appointment_confirm_core: the body of appointment_confirm, moved unchanged, with the actor passed in.
--    appointment_confirm is re-created as the same membership wrapper around it.
--  * appointment_hold_voice_service / appointment_confirm_voice_service / appointment_link_conversation_service: the narrow
--    service-role paths the receptionist uses. Nothing here lets the service role confirm a visit a person made, or one that
--    belongs to another conversation or tenant.
-- Triggers on appointments, read before this was written (L-067): updated_at, no_truncate, status_guard (guards status, times,
-- staff, current_event only), sync_bump (bumps only on a time, status-class or connection change), notify (status or start
-- changes), caller_text (any change; a visit with a conversation id passes its first test but queues nothing unless a text
-- consent was granted for that call, and no consent is recorded by anything yet). Setting source_conversation_id on a held
-- visit fires none of their branches.

-- ---------------------------------------------------------------- the visit knows its conversation
alter table public.appointments add column source_conversation_id text
  check (source_conversation_id is null or char_length(source_conversation_id) between 1 and 200);
create unique index appointments_conversation_live_uidx on public.appointments (tenant_id, source_conversation_id)
  where source_conversation_id is not null and status in ('held', 'pending_external', 'confirmed', 'reconciliation_required');

-- ---------------------------------------------------------------- the two booking tools are known tools
alter table public.tool_calls drop constraint tool_calls_tool_check;
alter table public.tool_calls add constraint tool_calls_tool_check
  check (tool in ('knowledge', 'pricing', 'lead', 'callback', 'emergency', 'check_availability', 'book_visit'));

-- Verbatim from 20261212010000_receptionist.sql except the tool list.
create or replace function public.tool_call_begin_service(
  p_tenant_id uuid, p_conversation_id text, p_tool text, p_request_key text, p_lang text, p_topic text)
returns table (id uuid, existing_result jsonb, is_new boolean)
language plpgsql
security definer
set search_path = ''
as $$
#variable_conflict use_column
declare
  v_id uuid;
begin
  if p_conversation_id is null or char_length(p_conversation_id) not between 1 and 200
     or p_request_key is null or char_length(p_request_key) not between 1 and 200
     or p_tool is null or p_tool not in ('knowledge', 'pricing', 'lead', 'callback', 'emergency', 'check_availability', 'book_visit')
     or p_lang is null or p_lang not in ('en', 'es') then
    raise exception 'invalid_tool_call' using errcode = '22023';
  end if;
  insert into public.tool_calls as t (tenant_id, provider_conversation_id, tool, request_key, lang, topic)
  values (p_tenant_id, p_conversation_id, p_tool, p_request_key, p_lang, left(p_topic, 40))
  on conflict (tenant_id, provider_conversation_id, tool, request_key) do nothing
  returning t.id into v_id;
  if v_id is not null then
    return query select v_id, null::jsonb, true;
    return;
  end if;
  return query
    select t.id, t.result, false from public.tool_calls t
    where t.tenant_id = p_tenant_id and t.provider_conversation_id = p_conversation_id
      and t.tool = p_tool and t.request_key = p_request_key;
end;
$$;

-- ---------------------------------------------------------------- confirm: one body, two doors
-- The body of public.appointment_confirm (20261211000700_scheduling_sync.sql) with the actor passed in: a member's id and
-- 'user', or null and 'service' for the receptionist. Nothing else changed.
create or replace function private.appointment_confirm_core(p_tenant_id uuid, p_id uuid, p_actor uuid, p_actor_kind text)
returns jsonb
language plpgsql
set search_path = ''
as $$
declare
  v_row public.appointments;
  v_conn public.calendar_connections;
  v_meta jsonb;
begin
  v_row := private.lock_visit_ordered(p_tenant_id, p_id);
  if v_row.id is null then
    return jsonb_build_object('error', 'not_found');
  end if;
  if v_row.status in ('confirmed', 'pending_external') then
    -- A second click on Confirm: nothing is written.
    return private.appointment_json(v_row, true) || case when v_row.status = 'pending_external' then jsonb_build_object('needs_external', true) else '{}'::jsonb end;
  end if;
  if v_row.status <> 'held' then
    return jsonb_build_object('error', 'invalid_state', 'status', v_row.status);
  end if;
  if v_row.hold_expires_at <= now() then
    perform private.appointment_transition(p_tenant_id, p_id, 'expired');
    perform private.write_audit(p_tenant_id, null, 'service', 'appointment.hold_expired', 'appointment', p_id, '{}'::jsonb);
    return jsonb_build_object('error', 'hold_expired', 'status', 'expired');
  end if;
  v_conn := private.staff_calendar(p_tenant_id, v_row.staff_id);
  if v_conn.id is not null then
    perform private.appointment_write_on();
    update public.appointments set calendar_connection_id = v_conn.id where id = p_id and tenant_id = p_tenant_id;
    perform private.appointment_write_off();
    v_row := private.appointment_transition(p_tenant_id, p_id, 'pending_external');
    perform private.write_audit(p_tenant_id, p_actor, p_actor_kind, 'appointment.external_begun', 'appointment', p_id,
      jsonb_build_object('staff_id', v_row.staff_id, 'provider', v_conn.provider));
    return private.appointment_json(v_row) || jsonb_build_object('needs_external', true);
  end if;

  v_row := private.appointment_transition(p_tenant_id, p_id, 'confirmed');
  v_meta := private.appointment_booked_effects(v_row, p_actor);
  perform private.write_audit(p_tenant_id, p_actor, p_actor_kind, 'appointment.confirmed', 'appointment', p_id,
    jsonb_build_object('from', 'held', 'external', false) || v_meta);
  return private.appointment_json(v_row);
end;
$$;

create or replace function public.appointment_confirm(p_tenant_id uuid, p_id uuid)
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
  if not private.is_member(p_tenant_id) then
    return jsonb_build_object('error', 'not_found');
  end if;
  return private.appointment_confirm_core(p_tenant_id, p_id, v_uid, 'user');
end;
$$;

-- ---------------------------------------------------------------- the receptionist's hold
-- Lead time is enforced (p_skip_lead false); the visit is the receptionist's (created_by_kind). The conversation id is set in the
-- same sub-block, so a second live visit on the call rolls the whole hold back and answers already_booked. An existing call row for the
-- conversation is linked in the same hold (source_call_id); the link function below covers the other order.
create or replace function public.appointment_hold_voice_service(
  p_tenant_id uuid, p_conversation_id text, p_staff_id uuid, p_appointment_type_id uuid, p_starts_at timestamptz,
  p_lead_id uuid, p_site_address text, p_notes text, p_idempotency_key text)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_res jsonb;
  v_call uuid;
begin
  if p_conversation_id is null or char_length(p_conversation_id) not between 1 and 200 then
    return jsonb_build_object('error', 'invalid');
  end if;
  if not exists (select 1 from public.tenants t where t.id = p_tenant_id and t.status <> 'suspended') then
    return jsonb_build_object('error', 'not_found');
  end if;
  -- The call row may already exist (the call-ended event can be processed before this hold commits): link at once, as the lead path does.
  select c.id into v_call from public.calls c
  where c.tenant_id = p_tenant_id and c.provider = 'phonic' and c.provider_conversation_id = p_conversation_id;
  begin
    v_res := private.appointment_hold_core(p_tenant_id, p_staff_id, p_appointment_type_id, p_starts_at, null, p_lead_id, v_call,
      p_site_address, p_notes, 15, p_idempotency_key, null, 'service', 'receptionist', false);
    if v_res ? 'id' then
      -- A replay already carries it; the null test keeps a replay from touching the row.
      update public.appointments set source_conversation_id = p_conversation_id
      where tenant_id = p_tenant_id and id = (v_res ->> 'id')::uuid and source_conversation_id is null;
    end if;
  exception when unique_violation then
    return jsonb_build_object('error', 'already_booked');
  end;
  return v_res;
end;
$$;

-- ---------------------------------------------------------------- the receptionist's confirm
-- Only a visit the receptionist made in this conversation. Anything else (a person's visit, another call, another business)
-- is not_found. With a calendar the visit waits as pending_external; without one it is confirmed at once.
create or replace function public.appointment_confirm_voice_service(p_tenant_id uuid, p_conversation_id text, p_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
begin
  if not exists (select 1 from public.tenants t where t.id = p_tenant_id and t.status <> 'suspended') then
    return jsonb_build_object('error', 'not_found');
  end if;
  if not exists (select 1 from public.appointments a
                 where a.tenant_id = p_tenant_id and a.id = p_id and a.created_by_kind = 'receptionist'
                   and a.source_conversation_id = p_conversation_id) then
    return jsonb_build_object('error', 'not_found');
  end if;
  return private.appointment_confirm_core(p_tenant_id, p_id, null, 'service');
end;
$$;

-- ---------------------------------------------------------------- the call row learns about its visits
-- Called by the inbox worker right after link_conversation_artifacts_service. The visits of this conversation point at the call,
-- then the call's disposition is recomputed (booked, booking_pending). Lock order: the visit row, then the call row, the same as
-- every confirm and hold (they reach refresh_call_booking with the visit already locked); expire_stale_holds locks calls first
-- but skips a visit it cannot lock, so it never waits on this. Idempotent.
create or replace function public.appointment_link_conversation_service(p_tenant_id uuid, p_call_id uuid)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_conv text;
begin
  select c.provider_conversation_id into v_conv from public.calls c where c.id = p_call_id and c.tenant_id = p_tenant_id;
  if not found then
    return false;
  end if;
  update public.appointments set source_call_id = p_call_id
  where tenant_id = p_tenant_id and source_conversation_id = v_conv and source_call_id is null;
  perform private.refresh_call_booking(p_tenant_id, p_call_id);
  return true;
end;
$$;

-- ---------------------------------------------------------------- grants
revoke all on function private.appointment_confirm_core(uuid, uuid, uuid, text) from public, anon, authenticated, service_role;
revoke all on function public.appointment_confirm(uuid, uuid) from public, anon;
grant execute on function public.appointment_confirm(uuid, uuid) to authenticated;
revoke all on function public.appointment_hold_voice_service(uuid, text, uuid, uuid, timestamptz, uuid, text, text, text) from public, anon, authenticated;
revoke all on function public.appointment_confirm_voice_service(uuid, text, uuid) from public, anon, authenticated;
revoke all on function public.appointment_link_conversation_service(uuid, uuid) from public, anon, authenticated;
grant execute on function public.appointment_hold_voice_service(uuid, text, uuid, uuid, timestamptz, uuid, text, text, text) to service_role;
grant execute on function public.appointment_confirm_voice_service(uuid, text, uuid) to service_role;
grant execute on function public.appointment_link_conversation_service(uuid, uuid) to service_role;
