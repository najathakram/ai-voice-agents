-- S6-F6 | text_sender_set_state_service asks one shared helper whether the passed actor is a platform admin.
-- `private.is_platform_admin()` reads the caller's session (auth.uid(), aal2, a fresh totp, iat after the grant). This
-- function is service-role only and takes the actor id, so there is no session to read and the shared check would always
-- refuse. `private.is_platform_admin_user(uuid)` is the same fact the session check starts from (a platform_admins row)
-- for a user id the server already knows; the session rules (MFA, token age) stay with the route that authenticates the
-- person before it calls this function. Nothing else in the body changes. No caller in src yet.

create or replace function private.is_platform_admin_user(p_user_id uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (select 1 from public.platform_admins a where a.user_id = p_user_id);
$$;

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
  if p_actor_user_id is null or not private.is_platform_admin_user(p_actor_user_id) then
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

revoke all on function private.is_platform_admin_user(uuid) from public, anon, authenticated;
