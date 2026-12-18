-- Sign-up gate, enforced in the database (audit finding F3).
-- Before: SITE_SIGNUP_OPEN only hid the sign-up screen, while public.signup_create_business() (callable by any signed-in
-- user through the Data API) made a business for anyone hosted Auth let sign up. Now creating a business needs a fresh
-- ticket that only the server can write, and the server writes one only while SITE_SIGNUP_OPEN is on.
-- An invited person, an owner, a platform admin and a replay are all answered before the new check, so they are unchanged.

create table public.signup_allowed (
  user_id uuid primary key references auth.users (id) on delete cascade,
  allowed_at timestamptz not null default now()
);
alter table public.signup_allowed enable row level security;
revoke all on table public.signup_allowed from public, anon, authenticated;

-- Service role only (the /welcome route, after it has read the verified session and found the flag on).
create or replace function public.signup_allow_service(p_user_id uuid)
returns void
language sql
security definer
set search_path = ''
as $$
  insert into public.signup_allowed (user_id) values (p_user_id)
  on conflict (user_id) do update set allowed_at = now();
$$;
revoke all on function public.signup_allow_service(uuid) from public, anon, authenticated;
grant execute on function public.signup_allow_service(uuid) to service_role;

-- Body copied from 20261216220000_self_signup.sql (its only definition); the one added refusal sits after the invitation
-- check and before the first write. A refusal is the same neutral answer as every other refusal.
create or replace function public.signup_create_business()
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid uuid := auth.uid();
  v_id uuid;
  v_email text;
  v_meta jsonb;
  v_name text;
  v_tz text;
  v_base text;
  v_slug text;
  v_constraint text;
  v_try integer := 0;
begin
  if v_uid is null then
    raise exception 'not authenticated' using errcode = '42501';
  end if;

  -- One person, one business at a time (L-017): serialise two tabs first, then look.
  perform pg_advisory_xact_lock(hashtext('signup:' || v_uid::text));

  -- Already created: the same answer again, before the owner refusal (the caller now owns that business).
  select t.id into v_id from public.tenants t where t.signed_up_by = v_uid;
  if found then
    return jsonb_build_object('ok', true, 'tenant_id', v_id, 'created', false);
  end if;

  v_email := private.verified_email();
  if v_email is null then
    return jsonb_build_object('error', 'not_found');
  end if;

  -- A platform admin, or anyone who already owns a business (active or not, any status), gets nothing.
  if exists (select 1 from public.platform_admins a where a.user_id = v_uid)
     or exists (select 1 from public.memberships m where m.user_id = v_uid and m.role = 'owner') then
    return jsonb_build_object('error', 'not_found');
  end if;

  -- An open invitation for this address goes to /join instead; it only tells callers about themselves.
  if exists (select 1 from public.invitations i join public.tenants t on t.id = i.tenant_id
             where i.email = v_email and i.accepted_at is null and i.revoked_at is null
               and i.expires_at > now() and t.status <> 'suspended') then
    return jsonb_build_object('error', 'invited');
  end if;

  -- Sign-up closed: no business without a ticket the server wrote within the last hour (public.signup_allow_service).
  if not exists (select 1 from public.signup_allowed s where s.user_id = v_uid and s.allowed_at > now() - interval '1 hour') then
    return jsonb_build_object('error', 'not_found');
  end if;

  select u.raw_user_meta_data into v_meta from auth.users u where u.id = v_uid;
  v_name := btrim(coalesce(v_meta ->> 'business_name', ''));
  if char_length(v_name) not between 1 and 200 then
    return jsonb_build_object('error', 'not_found');
  end if;
  v_tz := btrim(coalesce(v_meta ->> 'time_zone', ''));
  if not private.is_valid_timezone(v_tz) then
    v_tz := 'America/New_York';
  end if;

  -- slug: the name in lower case with dashes, cut to leave room for "-" and 6 hex characters (at most 48 in all).
  v_base := btrim(left(btrim(regexp_replace(lower(v_name), '[^a-z0-9]+', '-', 'g'), '-'), 41), '-');
  if v_base = '' then
    v_base := 'biz';
  end if;

  loop
    v_try := v_try + 1;
    v_slug := v_base || '-' || encode(extensions.gen_random_bytes(3), 'hex');
    begin
      insert into public.tenants (slug, name, timezone, status, signed_up_by)
      values (v_slug, v_name, v_tz, 'onboarding', v_uid)
      returning id into v_id;
      exit;
    exception when unique_violation then
      -- Only a taken slug is worth another try; any other unique violation is a real error.
      get stacked diagnostics v_constraint = constraint_name;
      if v_constraint is distinct from 'tenants_slug_key' or v_try >= 3 then
        raise;
      end if;
    end;
  end loop;

  insert into public.memberships (tenant_id, user_id, role, active, invited_by)
  values (v_id, v_uid, 'owner', true, null);
  perform private.write_audit(v_id, v_uid, 'user', 'tenant.self_created', 'tenant', v_id,
    jsonb_build_object('status', 'onboarding'));
  return jsonb_build_object('ok', true, 'tenant_id', v_id, 'created', true);
end;
$$;
revoke all on function public.signup_create_business() from public, anon;
grant execute on function public.signup_create_business() to authenticated;
