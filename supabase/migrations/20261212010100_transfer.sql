-- S3 row L7: live transfer to ONE approved number (pricing decision item 4).
--  * calls.follow_up_need: why a call needs a person (null or one of callback, lead, booking_pending, failed, transfer_check).
--  * One active transfer destination per tenant; a destination is E.164 and never one of our own numbers
--    (any phone_numbers public_number or forwarding_did of any tenant, which includes the tenant's forwarded business line).
--  * call_transfer_checks_service (the source of truth for the rule; no TypeScript copy): after link_conversation_artifacts_service, a call with a transfer gets
--    follow_up needs_action / transfer_check, and a call whose caller number is one of our numbers gets ONE
--    platform audit row call.loop_suspected. Safe to run again.
-- The same rules run in TypeScript in src/modules/receptionist/transfer.ts. The config is compiled, never pushed (L4, BLK-02).

alter table public.calls add column follow_up_need text;
alter table public.calls add constraint calls_follow_up_need_check
  check (follow_up_need is null or follow_up_need in ('callback', 'lead', 'booking_pending', 'failed', 'transfer_check'));

-- Existing rows: keep only the newest active destination per tenant, then enforce one.
update public.transfer_destinations d set active = false
where d.active and exists (
  select 1 from public.transfer_destinations n
  where n.tenant_id = d.tenant_id and n.active and (n.updated_at, n.id) > (d.updated_at, d.id));
create unique index transfer_destinations_one_active_idx on public.transfer_destinations (tenant_id) where active;

create or replace function private.is_our_number(p_e164 text)
returns boolean
language sql
stable
set search_path = ''
as $$
  select exists (select 1 from public.phone_numbers p where p.public_number = p_e164 or p.forwarding_did = p_e164);
$$;
revoke all on function private.is_our_number(text) from public, anon, authenticated;

create or replace function public.transfer_destination_save(p_tenant_id uuid, p_label text, p_phone_e164 text)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid uuid := auth.uid();
  v_label text;
  v_id uuid;
begin
  if v_uid is null then
    raise exception 'not authenticated' using errcode = '42501';
  end if;
  if not private.has_role(p_tenant_id, array['owner']::public.member_role[]) then
    raise exception 'not_allowed' using errcode = '42501';
  end if;
  v_label := private.clean_text(p_label, 80);
  if v_label is null or p_phone_e164 is null or p_phone_e164 !~ '^\+[1-9][0-9]{7,14}$' then
    raise exception 'invalid_destination' using errcode = '22023';
  end if;
  if private.is_our_number(p_phone_e164) then
    raise exception 'number_unavailable' using errcode = '22023';
  end if;
  if exists (select 1 from public.transfer_destinations d
             where d.tenant_id = p_tenant_id and d.active and d.phone_e164 <> p_phone_e164) then
    raise exception 'one_active_destination' using errcode = '23505';
  end if;
  insert into public.transfer_destinations (tenant_id, label, phone_e164) values (p_tenant_id, v_label, p_phone_e164)
  on conflict (tenant_id, phone_e164) do update set label = excluded.label, active = true
  returning id into v_id;
  perform private.write_audit(p_tenant_id, v_uid, 'user', 'transfer_destination.saved', 'transfer_destination', v_id, '{}'::jsonb);
  return v_id;
end;
$$;

create or replace function public.transfer_destination_set_active(p_tenant_id uuid, p_id uuid, p_active boolean)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid uuid := auth.uid();
  v_phone text;
begin
  if v_uid is null then
    raise exception 'not authenticated' using errcode = '42501';
  end if;
  if not private.has_role(p_tenant_id, array['owner']::public.member_role[]) then
    raise exception 'not_allowed' using errcode = '42501';
  end if;
  if p_active is null then
    raise exception 'invalid_destination' using errcode = '22023';
  end if;
  select d.phone_e164 into v_phone from public.transfer_destinations d where d.id = p_id and d.tenant_id = p_tenant_id;
  if not found then
    raise exception 'not_found' using errcode = 'P0002';
  end if;
  if p_active then
    if private.is_our_number(v_phone) then
      raise exception 'number_unavailable' using errcode = '22023';
    end if;
    if exists (select 1 from public.transfer_destinations d
               where d.tenant_id = p_tenant_id and d.active and d.id <> p_id) then
      raise exception 'one_active_destination' using errcode = '23505';
    end if;
  end if;
  update public.transfer_destinations set active = p_active where id = p_id and tenant_id = p_tenant_id;
  perform private.write_audit(p_tenant_id, v_uid, 'user', 'transfer_destination.set_active', 'transfer_destination', p_id,
    jsonb_build_object('active', p_active));
  return true;
end;
$$;

-- One loop alert per call, and the dedupe lookup above is an index probe (the partial index only holds these rows).
create unique index audit_log_loop_suspected_uidx on public.audit_log (resource_id) where action = 'call.loop_suspected';

-- Ingest helper, called by the inbox worker after link_conversation_artifacts_service.
create or replace function public.call_transfer_checks_service(p_tenant_id uuid, p_call_id uuid)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_call public.calls;
  v_transfer boolean;
begin
  select * into v_call from public.calls c where c.id = p_call_id and c.tenant_id = p_tenant_id for update;
  if not found then
    return false;
  end if;

  -- A person closed it (done): never reopened. A transfer wins over a callback request, because the callback
  -- usually follows a transfer that was not answered and the owner still needs to know a transfer was tried.
  v_transfer := v_call.transferred_to_e164 is not null or v_call.disposition = 'transferred';
  -- An earlier ingest may already have said 'callback'; a transfer that arrives later upgrades it.
  if v_call.follow_up_status in ('none', 'needs_action')
     and (v_call.follow_up_need is null or (v_call.follow_up_need = 'callback' and v_transfer)) then
    if v_transfer then
      update public.calls
      set follow_up_status = 'needs_action', follow_up_need = 'transfer_check'
      where id = p_call_id and tenant_id = p_tenant_id;
      perform private.write_audit(p_tenant_id, null, 'service', 'call.transfer_check_opened', 'call', p_call_id, '{}'::jsonb);
    elsif v_call.follow_up_status = 'needs_action' and v_call.follow_up_need is null and exists (
      select 1 from public.conversation_intents i
      where i.tenant_id = p_tenant_id and i.kind = 'callback'
        and (i.call_id = p_call_id or i.provider_conversation_id = v_call.provider_conversation_id)) then
      update public.calls set follow_up_need = 'callback' where id = p_call_id and tenant_id = p_tenant_id;
    end if;
  end if;

  if v_call.caller_e164 is not null and private.is_our_number(v_call.caller_e164)
     and not exists (select 1 from public.audit_log a
                     where a.action = 'call.loop_suspected' and a.resource_id = p_call_id::text) then
    perform private.write_audit(null, null, 'service', 'call.loop_suspected', 'call', p_call_id,
      jsonb_build_object('tenant_id', p_tenant_id));
  end if;
  return true;
end;
$$;

revoke all on function public.transfer_destination_save(uuid, text, text) from public, anon;
revoke all on function public.transfer_destination_set_active(uuid, uuid, boolean) from public, anon;
grant execute on function public.transfer_destination_save(uuid, text, text) to authenticated;
grant execute on function public.transfer_destination_set_active(uuid, uuid, boolean) to authenticated;
revoke all on function public.call_transfer_checks_service(uuid, uuid) from public, anon, authenticated;
grant execute on function public.call_transfer_checks_service(uuid, uuid) to service_role;
