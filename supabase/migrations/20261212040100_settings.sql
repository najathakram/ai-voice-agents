-- S6 B1 | Business settings: the owner's voicemail number and one audited save for name, time zone and number.
-- Decision: factory/briefs/2026-12-11-s6/decision.md section 2. Requirements: UC15, D3 (the number a paused receptionist
-- would hand calls to; nothing reads it for routing yet, S3 and S8 build that).
--
-- Rules kept (RULES.md, L-010, L-017, L-025):
--  * the client never writes tenants: one SECURITY DEFINER function checks the role, locks the tenant row, compares the
--    version the screen loaded, writes and audits in the same transaction;
--  * an unknown tenant, another tenant, a manager, staff and a suspended tenant all answer {error:'not_found'};
--  * audit metadata holds field names only, never the typed values.

-- ---------------------------------------------------------------- column
-- E.164: a plus, a first digit 1 to 9, then 6 to 14 more digits. Null means "not set".
alter table public.tenants
  add column voicemail_number text
  constraint tenants_voicemail_number_e164 check (voicemail_number is null or voicemail_number ~ '^\+[1-9][0-9]{6,14}$');

-- ---------------------------------------------------------------- loop guard seam
-- The numbers customers call this business on. Nothing creates them yet (phone_numbers arrives with S3), so the set is
-- empty today. S3 must redefine this function over phone_numbers and add its test: the voicemail number may never be
-- one of them, or a paused call would be forwarded back to the receptionist.
create or replace function private.tenant_own_numbers(p_tenant_id uuid)
returns setof text
language sql
stable
security definer
set search_path = ''
as $$
  select null::text where false;
$$;
-- Only the definer function above calls it, so nobody else may list a tenant's numbers through it. S3 keeps these grants
-- when it redefines the function (create or replace keeps them) and must not widen them.
revoke all on function private.tenant_own_numbers(uuid) from public, anon, authenticated;
grant execute on function private.tenant_own_numbers(uuid) to service_role;

-- ---------------------------------------------------------------- tenant_settings_save
-- Answers:
--   {ok:true, updated_at, changed:[field names], previous:{name, timezone, voicemail_number}}
--   {error:'not_found'}                  not an owner of this tenant (or no such tenant, or suspended)
--   {error:'stale'}                      the screen's version is not the row's version: nothing written
--   {error:'invalid', field:'name'|'timezone'|'voicemail_number'}
-- `previous` is what the row held before this call, so the screen can offer Undo with the new version.
-- A save that changes nothing writes nothing (no audit row) and returns changed:[].
create or replace function public.tenant_settings_save(
  p_tenant_id uuid, p_name text, p_timezone text, p_voicemail_number text, p_expected_updated_at timestamptz)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid uuid := auth.uid();
  v_t public.tenants;
  v_name text := nullif(btrim(p_name), '');
  v_tz text := nullif(btrim(p_timezone), '');
  v_vm text := nullif(btrim(p_voicemail_number), '');
  v_changed text[] := '{}';
  v_new timestamptz;
begin
  if v_uid is null then
    raise exception 'not authenticated' using errcode = '42501';
  end if;
  if p_tenant_id is null
     or not private.has_role(p_tenant_id, array['owner']::public.member_role[]) then
    return jsonb_build_object('error', 'not_found');
  end if;

  -- Lock the tenant row first (L-017), then look again: the role may have changed while we waited.
  select * into v_t from public.tenants t where t.id = p_tenant_id for update;
  if not found or not private.has_role(p_tenant_id, array['owner']::public.member_role[]) then
    return jsonb_build_object('error', 'not_found');
  end if;

  -- The version check comes after the lock and before anything else is judged (L-025, L-035).
  if p_expected_updated_at is distinct from v_t.updated_at then
    return jsonb_build_object('error', 'stale');
  end if;

  if v_name is null or char_length(v_name) > 200 then
    return jsonb_build_object('error', 'invalid', 'field', 'name');
  end if;
  if v_tz is null or not private.is_valid_timezone(v_tz) then
    return jsonb_build_object('error', 'invalid', 'field', 'timezone');
  end if;
  if v_vm is not null and (v_vm !~ '^\+[1-9][0-9]{6,14}$'
       or exists (select 1 from private.tenant_own_numbers(p_tenant_id) n where n = v_vm)) then
    return jsonb_build_object('error', 'invalid', 'field', 'voicemail_number');
  end if;

  if v_name is distinct from v_t.name then v_changed := array_append(v_changed, 'name'::text); end if;
  if v_tz is distinct from v_t.timezone then v_changed := array_append(v_changed, 'timezone'::text); end if;
  if v_vm is distinct from v_t.voicemail_number then v_changed := array_append(v_changed, 'voicemail_number'::text); end if;

  if cardinality(v_changed) = 0 then
    return jsonb_build_object('ok', true, 'updated_at', v_t.updated_at, 'changed', '[]'::jsonb,
      'previous', jsonb_build_object('name', v_t.name, 'timezone', v_t.timezone, 'voicemail_number', v_t.voicemail_number));
  end if;

  update public.tenants set name = v_name, timezone = v_tz, voicemail_number = v_vm
  where id = p_tenant_id
  returning updated_at into v_new;

  perform private.write_audit(p_tenant_id, v_uid, 'user', 'tenant.settings_saved', 'tenant', p_tenant_id,
    jsonb_build_object('changed', to_jsonb(v_changed)));

  return jsonb_build_object('ok', true, 'updated_at', v_new, 'changed', to_jsonb(v_changed),
    'previous', jsonb_build_object('name', v_t.name, 'timezone', v_t.timezone, 'voicemail_number', v_t.voicemail_number));
end;
$$;
revoke all on function public.tenant_settings_save(uuid, text, text, text, timestamptz) from public, anon;
grant execute on function public.tenant_settings_save(uuid, text, text, text, timestamptz) to authenticated;
