-- Q95 B3 | A platform admin can clear a stored provider value (a wrong Twilio Account SID could be replaced but never emptied).
-- Same guard as platform_secret_set: no session raises 42501, anyone who is not an admin with a fresh code gets {error:'not_found'} and
-- no row or audit change (L-062). The audit row holds the NAME only, never any part of a value. A clear counts like a save when the
-- status hides a provider's older test (a test of a removed value says nothing about what is stored now).

create function public.platform_secret_clear(p_name text)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_uid uuid := auth.uid();
  v_gone integer;
begin
  if v_uid is null then
    raise exception 'not authenticated' using errcode = '42501';
  end if;
  if not private.is_platform_admin() then
    return jsonb_build_object('error', 'not_found');
  end if;
  if private.platform_secret_provider(p_name) is null then
    return jsonb_build_object('error', 'invalid');
  end if;
  delete from public.platform_secrets where name = p_name;
  get diagnostics v_gone = row_count;
  if v_gone = 0 then
    return jsonb_build_object('ok', true, 'cleared', false);
  end if;
  perform private.write_audit(null, v_uid, 'platform_admin', 'platform.secret_cleared', 'platform', null, jsonb_build_object('name', p_name));
  return jsonb_build_object('ok', true, 'cleared', true);
end;
$$;
revoke all on function public.platform_secret_clear(text) from public, anon;
grant execute on function public.platform_secret_clear(text) to authenticated;

-- The same function as in 20261214000000 with a clear counted like a save.
create or replace function public.platform_secrets_status()
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_uid uuid := auth.uid();
  v_secrets jsonb;
  v_tests jsonb;
begin
  if v_uid is null then
    raise exception 'not authenticated' using errcode = '42501';
  end if;
  if not private.is_platform_admin() then
    return jsonb_build_object('error', 'not_found');
  end if;
  select coalesce(jsonb_agg(jsonb_build_object('name', s.name, 'last4', s.last4, 'updated_at', s.updated_at,
           'updated_by_email', u.email) order by s.name), '[]'::jsonb) into v_secrets
    from public.platform_secrets s left join auth.users u on u.id = s.updated_by;
  with saves as (
    select private.platform_secret_provider(metadata ->> 'name') as provider, max(id) as last_save
      from public.audit_log where action in ('platform.secret_set', 'platform.secret_cleared') group by 1),
  latest as (
    select distinct on (metadata ->> 'provider') metadata ->> 'provider' as provider, (metadata ->> 'ok')::boolean as ok,
           created_at, id
      from public.audit_log where action = 'platform.secret_tested' order by metadata ->> 'provider', id desc)
  select coalesce(jsonb_agg(jsonb_build_object('provider', l.provider, 'ok', l.ok, 'at', l.created_at) order by l.provider), '[]'::jsonb)
    into v_tests
    from latest l left join saves v on v.provider = l.provider
    where l.id > coalesce(v.last_save, 0);
  perform private.write_audit(null, v_uid, 'platform_admin', 'platform.secrets_viewed', 'platform', null,
    jsonb_build_object('stored', jsonb_array_length(v_secrets)));
  return jsonb_build_object('ok', true, 'secrets', v_secrets, 'tests', v_tests);
end;
$$;
