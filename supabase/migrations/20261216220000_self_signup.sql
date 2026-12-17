-- Self sign-up, database half (PR-A of SIGNUP; panel decision 2026-12-16, rulings 1 to 3).
-- 1. tenants.signed_up_by: set only by public.signup_create_business(); null for every business made any other way
--    (platform_tenant_create leaves it null), so an admin can still create any number of businesses.
-- 2. public.signup_create_business(): a confirmed person with no business of their own gets one, once.
-- 3. private.tenant_may_spend(): a self-created business may set up everything but may not send texts or invites until
--    its first payment is recorded. Both sending functions copy their only earlier body and add one refusal line.
-- No backfill: existing businesses keep signed_up_by null, which keeps today's behaviour.

alter table public.tenants add column signed_up_by uuid unique references auth.users (id) on delete set null;

-- ---------------------------------------------------------------- the spend gate
create or replace function private.tenant_may_spend(p_tenant uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (select 1 from public.tenants t
                 where t.id = p_tenant
                   and (t.signed_up_by is null or exists (select 1 from public.billing_payments p where p.tenant_id = t.id)));
$$;
revoke all on function private.tenant_may_spend(uuid) from public, anon, authenticated;
grant execute on function private.tenant_may_spend(uuid) to service_role;

-- The same answer for server code that holds the service role (the staff Connect step); never callable by a signed-in user.
create or replace function public.tenant_may_spend_service(p_tenant uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select private.tenant_may_spend(p_tenant);
$$;
revoke all on function public.tenant_may_spend_service(uuid) from public, anon, authenticated;
grant execute on function public.tenant_may_spend_service(uuid) to service_role;

-- ---------------------------------------------------------------- signup_create_business
-- Any signed-in user. Answers {ok:true, tenant_id, created} or {error:'not_found'|'invited'}. Every refusal is neutral
-- and comes before any write or audit row. The business name and time zone come from the sign-up form's user metadata;
-- the confirmed address comes from private.verified_email(), never from the token or the metadata.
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

-- ---------------------------------------------------------------- member_text_phone_start
-- Body copied from 20261212020200_texts.sql (its only definition); the one added refusal sits before any write.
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
  if not private.tenant_may_spend(p_tenant_id) then
    return jsonb_build_object('error', 'payment_required');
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

-- ---------------------------------------------------------------- invitation_send_target_service
-- Body copied from 20261212040200_team.sql (its only definition); the one added refusal sits before the claim.
-- The invitation row stays; "Send again" works after the first payment.
create or replace function public.invitation_send_target_service(
  p_invitation_id uuid, p_tenant_id uuid default null, p_min_gap_seconds integer default 90)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_inv public.invitations;
  v_gap integer := least(greatest(coalesce(p_min_gap_seconds, 90), 90), 86400);
begin
  select * into v_inv from public.invitations i where i.id = p_invitation_id for update;
  if not found
     or (p_tenant_id is not null and v_inv.tenant_id <> p_tenant_id)
     or v_inv.accepted_at is not null or v_inv.revoked_at is not null or v_inv.expires_at <= now()
     or exists (select 1 from public.tenants t where t.id = v_inv.tenant_id and t.status = 'suspended') then
    return jsonb_build_object('error', 'not_found');
  end if;
  if not private.tenant_may_spend(v_inv.tenant_id) then
    return jsonb_build_object('error', 'payment_required');
  end if;
  -- The public "send me a new link" path (no business given) has a total of 5 sends over the invitation's life.
  if p_tenant_id is null and v_inv.send_count >= 5 then
    return jsonb_build_object('error', 'too_soon');
  end if;
  if v_inv.send_started_at is not null and v_inv.send_started_at > now() - make_interval(secs => v_gap) then
    return jsonb_build_object('error', 'too_soon');
  end if;
  update public.invitations set send_started_at = now(), send_count = send_count + 1 where id = v_inv.id;
  return jsonb_build_object('ok', true, 'email', v_inv.email,
    'account_confirmed', exists (select 1 from auth.users u where lower(u.email) = v_inv.email and u.email_confirmed_at is not null));
end;
$$;
