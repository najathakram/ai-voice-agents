-- H02 PR-A | Provider keys a platform admin enters on the dashboard (never in chat or git). Stored encrypted: AES-256-GCM is done
-- in the application (src/server/crypto.ts, key TOKEN_ENCRYPTION_KEY, additional data `platform_secret:<NAME>`), so the database
-- only ever holds ciphertext and a plaintext value is never an argument inside Postgres, where it could reach a log. Same shape
-- as public.calendar_tokens: RLS on, no policy, no grant; the service role reads it with a plain select (src/server/config.ts).
-- Writes and status go through admin-only SECURITY DEFINER functions (L-010): the admin rule first (`private.is_platform_admin()`,
-- aal2 and a fresh code), anyone else gets {error:'not_found'} and no audit row (L-062); no session raises 42501.
-- Audit rows hold the NAME (set) or the provider and the result (tested), never any part of a value.

create table public.platform_secrets (
  name text primary key check (name in (
    'STRIPE_SECRET_KEY', 'STRIPE_WEBHOOK_SECRET',
    'TWILIO_ACCOUNT_SID', 'TWILIO_AUTH_TOKEN', 'TWILIO_PLATFORM_MESSAGING_SERVICE_SID',
    'PHONIC_API_KEY', 'PHONIC_WEBHOOK_SECRET',
    'GOOGLE_CLIENT_ID', 'GOOGLE_CLIENT_SECRET',
    'RESEND_API_KEY', 'EMAIL_FROM')),
  ciphertext text not null check (char_length(ciphertext) between 1 and 16384),
  iv text not null check (char_length(iv) between 1 and 64),
  auth_tag text not null check (char_length(auth_tag) between 1 and 64),
  last4 text not null check (char_length(last4) between 1 and 4),
  updated_by uuid references auth.users (id) on delete set null,
  updated_at timestamptz not null default now()
);
alter table public.platform_secrets enable row level security;
revoke all on public.platform_secrets from anon, authenticated;

-- Which provider a stored name belongs to (a test result covers every name of its provider).
create function private.platform_secret_provider(p_name text) returns text
language sql immutable set search_path = ''
as $$
  select case
    when p_name like 'STRIPE\_%' then 'stripe'
    when p_name like 'TWILIO\_%' then 'twilio'
    when p_name like 'PHONIC\_%' then 'phonic'
    when p_name like 'GOOGLE\_%' then 'google'
    when p_name in ('RESEND_API_KEY', 'EMAIL_FROM') then 'resend'
  end
$$;
revoke all on function private.platform_secret_provider(text) from public, anon, authenticated;

create function public.platform_secret_set(p_name text, p_ciphertext text, p_iv text, p_auth_tag text, p_last4 text)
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
  if private.platform_secret_provider(p_name) is null
     or char_length(coalesce(p_ciphertext, '')) not between 1 and 16384
     or char_length(coalesce(p_iv, '')) not between 1 and 64
     or char_length(coalesce(p_auth_tag, '')) not between 1 and 64
     or char_length(coalesce(p_last4, '')) not between 1 and 4 then
    return jsonb_build_object('error', 'invalid');
  end if;
  insert into public.platform_secrets as s (name, ciphertext, iv, auth_tag, last4, updated_by, updated_at)
    values (p_name, p_ciphertext, p_iv, p_auth_tag, p_last4, v_uid, now())
    on conflict (name) do update set ciphertext = excluded.ciphertext, iv = excluded.iv, auth_tag = excluded.auth_tag,
      last4 = excluded.last4, updated_by = excluded.updated_by, updated_at = excluded.updated_at;
  perform private.write_audit(null, v_uid, 'platform_admin', 'platform.secret_set', 'platform', null, jsonb_build_object('name', p_name));
  return jsonb_build_object('ok', true);
end;
$$;

create function public.platform_secret_tested(p_provider text, p_ok boolean)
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
  if p_provider is null or p_ok is null or p_provider not in ('stripe', 'twilio', 'google', 'phonic', 'resend') then
    return jsonb_build_object('error', 'invalid');
  end if;
  perform private.write_audit(null, v_uid, 'platform_admin', 'platform.secret_tested', 'platform', null,
    jsonb_build_object('provider', p_provider, 'ok', p_ok));
  return jsonb_build_object('ok', true);
end;
$$;

-- Names with their last four and who saved them, plus each provider's latest test that came after the provider's latest save
-- (a test of an older key says nothing about the new one; ordered by audit id, never by time, so one transaction orders too).
-- Never the ciphertext. Audited like the other console reads (count only).
create function public.platform_secrets_status()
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
      from public.audit_log where action = 'platform.secret_set' group by 1),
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

revoke all on function public.platform_secret_set(text, text, text, text, text) from public, anon;
revoke all on function public.platform_secret_tested(text, boolean) from public, anon;
revoke all on function public.platform_secrets_status() from public, anon;
grant execute on function public.platform_secret_set(text, text, text, text, text) to authenticated;
grant execute on function public.platform_secret_tested(text, boolean) to authenticated;
grant execute on function public.platform_secrets_status() to authenticated;
