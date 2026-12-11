-- S6 B2 | Team: invitations, the roster, role changes, removal and restore, joining a business.
-- Decision: factory/briefs/2026-12-11-s6/decision.md section 1. Requirements: UC15 (the owner runs the team), SRS-11.
--
-- Rules kept (RULES.md, L-010, L-017, L-019, L-027):
--  * clients never write memberships or invitations: every write is one SECURITY DEFINER function that checks the role,
--    locks the tenants row FIRST (L-017), checks again, writes, and writes the audit row in the same transaction;
--  * an unknown id, another tenant's id, a caller without the role and a suspended tenant all answer {error:'not_found'};
--  * the invitation row holds NO token. The Supabase Auth link proves the address; `invitation_accept` matches the verified
--    email of the signed-in user to the row. Nobody is added to a business without pressing Join;
--  * the last active owner of a business can never be demoted or removed (answers {error:'last_owner'});
--  * emails are read inside `team_roster` from auth.users and go only to an owner or a manager;
--  * whether an auth account exists is read in SQL by a service-only function, never learned from an error;
--  * audit metadata holds ids and enum values, never the typed email.

-- ---------------------------------------------------------------- invitations
create table public.invitations (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references public.tenants (id) on delete cascade,
  -- Stored lowercased; the check refuses anything that is not already lowercase or not shaped like an address.
  email text not null
    check (email = lower(email) and char_length(email) between 3 and 254 and email ~ '^[^@[:space:]]+@[^@[:space:]]+\.[^@[:space:]]+$'),
  role public.member_role not null,
  -- Null when a platform operator created it for a business that has no owner yet.
  invited_by uuid,
  created_at timestamptz not null default now(),
  expires_at timestamptz not null default (now() + interval '7 days'),
  accepted_at timestamptz,
  accepted_by uuid,
  revoked_at timestamptz,
  -- Send state (L-027). `send_started_at` is set when a send is claimed; `last_sent_at` is when an OUTCOME was recorded
  -- (success or failure); `last_send_error` is null after a success. A start newer than the last outcome is "unknown".
  send_started_at timestamptz,
  last_sent_at timestamptz,
  last_send_error text
    check (last_send_error is null or last_send_error in ('send_failed', 'rate_limited', 'not_configured', 'invalid_address')),
  send_count integer not null default 0 check (send_count >= 0),
  unique (tenant_id, id),
  foreign key (tenant_id, invited_by) references public.memberships (tenant_id, user_id) on delete set null (invited_by),
  foreign key (tenant_id, accepted_by) references public.memberships (tenant_id, user_id) on delete set null (accepted_by),
  check (expires_at > created_at),
  check (not (accepted_at is not null and revoked_at is not null))
);
-- One OPEN invitation per business and address.
create unique index invitations_open_uidx on public.invitations (tenant_id, email)
  where accepted_at is null and revoked_at is null;
create index invitations_email_open_idx on public.invitations (email)
  where accepted_at is null and revoked_at is null;

-- No client grant and no policy: the roster function is the only way an owner or manager reads invitations.
alter table public.invitations enable row level security;
revoke all on public.invitations from anon, authenticated;
create trigger invitations_no_truncate before truncate on public.invitations
  for each statement execute function private.forbid_truncate();

-- ---------------------------------------------------------------- helpers
-- The verified address of the signed-in user: the email claim of the JWT, which must also be the confirmed address on
-- the auth user. Null when there is none (so nothing can match).
create or replace function private.verified_email()
returns text
language sql
stable
security definer
set search_path = ''
as $$
  select lower(u.email)
  from auth.users u
  where u.id = (select auth.uid())
    and u.email_confirmed_at is not null
    and lower(u.email) = lower(coalesce(auth.jwt() ->> 'email', ''))
$$;
revoke all on function private.verified_email() from public, anon;
-- Only the definer functions below call it; a signed-in user has no reason to run it.
revoke all on function private.verified_email() from authenticated;
grant execute on function private.verified_email() to service_role;

create or replace function private.active_owner_count(p_tenant_id uuid)
returns integer
language sql
stable
security definer
set search_path = ''
as $$
  select count(*)::int from public.memberships m
  where m.tenant_id = p_tenant_id and m.active and m.role = 'owner'
$$;
-- Definer paths only: a signed-in user must not be able to count the owners of any business id.
revoke all on function private.active_owner_count(uuid) from public, anon, authenticated;
grant execute on function private.active_owner_count(uuid) to service_role;

-- ---------------------------------------------------------------- invitation_create
-- Answers {ok:true, invitation_id, expires_at} or {error: not_found | invalid | already_member | already_invited | too_many}.
-- Owner branch first. The platform branch exists only for a business with no active owner, only for the owner role, and
-- never for the caller's own address (an admin must not mint a lasting membership for themselves).
create or replace function public.invitation_create(p_tenant_id uuid, p_email text, p_role public.member_role)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid uuid := auth.uid();
  v_email text := lower(btrim(coalesce(p_email, '')));
  v_kind text;
  v_id uuid;
  v_exp timestamptz;
  v_open_id uuid;
  v_replaced_id uuid;
begin
  if v_uid is null then
    raise exception 'not authenticated' using errcode = '42501';
  end if;
  if p_tenant_id is null or p_role is null
     or not (private.has_role(p_tenant_id, array['owner']::public.member_role[]) or private.is_platform_admin()) then
    return jsonb_build_object('error', 'not_found');
  end if;

  -- Lock the tenant row first (L-017), then judge again: the role may have changed while we waited.
  perform 1 from public.tenants t where t.id = p_tenant_id for update;
  if not found then
    return jsonb_build_object('error', 'not_found');
  end if;
  if private.has_role(p_tenant_id, array['owner']::public.member_role[]) then
    v_kind := 'user';
  elsif private.is_platform_admin()
        and p_role = 'owner'
        and private.active_owner_count(p_tenant_id) = 0
        and v_email <> lower(coalesce(auth.jwt() ->> 'email', ''))
        and not exists (select 1 from auth.users u where u.id = v_uid and lower(u.email) = v_email) then
    v_kind := 'platform_admin';
  else
    return jsonb_build_object('error', 'not_found');
  end if;

  if char_length(v_email) > 254 or v_email !~ '^[^@[:space:]]+@[^@[:space:]]+\.[^@[:space:]]+$' then
    return jsonb_build_object('error', 'invalid', 'field', 'email');
  end if;

  if exists (
    select 1 from public.memberships m join auth.users u on u.id = m.user_id
    where m.tenant_id = p_tenant_id and m.active and lower(u.email) = v_email
  ) then
    return jsonb_build_object('error', 'already_member');
  end if;

  -- An open invitation that ran out is closed here so this address can be invited again. The close is audited (L-010)
  -- with the new invitation's row, which names the one it replaced.
  update public.invitations
     set revoked_at = now()
   where tenant_id = p_tenant_id and email = v_email
     and accepted_at is null and revoked_at is null and expires_at <= now()
  returning id into v_replaced_id;

  select i.id into v_open_id from public.invitations i
   where i.tenant_id = p_tenant_id and i.email = v_email and i.accepted_at is null and i.revoked_at is null;
  if found then
    return jsonb_build_object('error', 'already_invited', 'invitation_id', v_open_id);
  end if;

  if (select count(*) from public.invitations i
       where i.tenant_id = p_tenant_id and i.accepted_at is null and i.revoked_at is null) >= 50 then
    return jsonb_build_object('error', 'too_many');
  end if;

  insert into public.invitations (tenant_id, email, role, invited_by)
  values (p_tenant_id, v_email, p_role,
          case when v_kind = 'user'
               then (select m.user_id from public.memberships m where m.tenant_id = p_tenant_id and m.user_id = v_uid)
               else null end)
  returning id, expires_at into v_id, v_exp;

  perform private.write_audit(p_tenant_id, v_uid, v_kind, 'invitation.created', 'invitation', v_id,
    jsonb_build_object('role', p_role) ||
    case when v_replaced_id is null then '{}'::jsonb else jsonb_build_object('replaced_invitation_id', v_replaced_id) end);
  return jsonb_build_object('ok', true, 'invitation_id', v_id, 'expires_at', v_exp);
end;
$$;

-- ---------------------------------------------------------------- invitation_revoke
create or replace function public.invitation_revoke(p_tenant_id uuid, p_invitation_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid uuid := auth.uid();
  v_row public.invitations;
begin
  if v_uid is null then
    raise exception 'not authenticated' using errcode = '42501';
  end if;
  if p_tenant_id is null or p_invitation_id is null
     or not private.has_role(p_tenant_id, array['owner']::public.member_role[]) then
    return jsonb_build_object('error', 'not_found');
  end if;
  perform 1 from public.tenants t where t.id = p_tenant_id for update;
  if not found or not private.has_role(p_tenant_id, array['owner']::public.member_role[]) then
    return jsonb_build_object('error', 'not_found');
  end if;

  select * into v_row from public.invitations i
   where i.id = p_invitation_id and i.tenant_id = p_tenant_id and i.accepted_at is null and i.revoked_at is null
   for update;
  if not found then
    return jsonb_build_object('error', 'not_found');
  end if;
  update public.invitations set revoked_at = now() where id = v_row.id;
  perform private.write_audit(p_tenant_id, v_uid, 'user', 'invitation.revoked', 'invitation', v_row.id,
    jsonb_build_object('role', v_row.role));
  return jsonb_build_object('ok', true);
end;
$$;

-- ---------------------------------------------------------------- invitation_accept
-- Any signed-in user. The invitation must carry the verified address of the caller; anyone else gets not_found (a
-- revoked, used or unknown invitation looks the same). An invitation that ran out answers {error:'expired'} to its own
-- address only. A removed membership is reactivated with the INVITED role; the old role is never revived.
create or replace function public.invitation_accept(p_invitation_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid uuid := auth.uid();
  v_email text;
  v_tenant uuid;
  v_inv public.invitations;
  v_m public.memberships;
  v_reactivated boolean := false;
  v_already boolean := false;
begin
  if v_uid is null then
    raise exception 'not authenticated' using errcode = '42501';
  end if;
  v_email := private.verified_email();
  if v_email is null or p_invitation_id is null then
    return jsonb_build_object('error', 'not_found');
  end if;

  select i.tenant_id into v_tenant from public.invitations i where i.id = p_invitation_id;
  if not found then
    return jsonb_build_object('error', 'not_found');
  end if;

  -- Tenant row first (L-017), then the invitation row.
  perform 1 from public.tenants t where t.id = v_tenant and t.status <> 'suspended' for update;
  if not found then
    return jsonb_build_object('error', 'not_found');
  end if;
  select * into v_inv from public.invitations i where i.id = p_invitation_id for update;
  if not found or v_inv.email <> v_email or v_inv.accepted_at is not null or v_inv.revoked_at is not null then
    return jsonb_build_object('error', 'not_found');
  end if;
  if v_inv.expires_at <= now() then
    return jsonb_build_object('error', 'expired');
  end if;

  select * into v_m from public.memberships m where m.tenant_id = v_inv.tenant_id and m.user_id = v_uid for update;
  if not found then
    insert into public.memberships (tenant_id, user_id, role, active, invited_by)
    values (v_inv.tenant_id, v_uid, v_inv.role, true, v_inv.invited_by);
  elsif not v_m.active then
    update public.memberships set active = true, role = v_inv.role, invited_by = v_inv.invited_by
     where tenant_id = v_inv.tenant_id and user_id = v_uid;
    v_reactivated := true;
  else
    -- Already an active member (joined another way): nothing changes, and an invitation never demotes anyone.
    v_already := true;
  end if;

  update public.invitations set accepted_at = now(), accepted_by = v_uid where id = v_inv.id;
  perform private.write_audit(v_inv.tenant_id, v_uid, 'user', 'invitation.accepted', 'invitation', v_inv.id,
    jsonb_build_object('role', v_inv.role, 'reactivated', v_reactivated, 'already_member', v_already));
  return jsonb_build_object('ok', true, 'tenant_id', v_inv.tenant_id,
    'role', case when v_already then v_m.role else v_inv.role end);
end;
$$;

-- ---------------------------------------------------------------- my_open_invitations
-- What /join lists: the open invitations for the caller's verified address, with the business name. Expired ones are
-- included and marked, so the screen can say so. Suspended businesses are left out.
create or replace function public.my_open_invitations()
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_email text;
begin
  if auth.uid() is null then
    raise exception 'not authenticated' using errcode = '42501';
  end if;
  v_email := private.verified_email();
  if v_email is null then
    return '[]'::jsonb;
  end if;
  return coalesce((
    select jsonb_agg(jsonb_build_object(
             'id', i.id, 'tenant_name', t.name, 'timezone', t.timezone, 'role', i.role,
             'expires_at', i.expires_at, 'expired', i.expires_at <= now())
           order by i.created_at desc)
    from public.invitations i join public.tenants t on t.id = i.tenant_id
    where i.email = v_email and i.accepted_at is null and i.revoked_at is null and t.status <> 'suspended'
  ), '[]'::jsonb);
end;
$$;

-- ---------------------------------------------------------------- membership_set_role
-- Answers {ok:true, changed, previous_role} or {error: not_found | stale | last_owner}.
-- p_expected_role is the role the screen showed: a person whose role changed meanwhile is not overwritten.
create or replace function public.membership_set_role(
  p_tenant_id uuid, p_user_id uuid, p_role public.member_role, p_expected_role public.member_role)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid uuid := auth.uid();
  v_m public.memberships;
begin
  if v_uid is null then
    raise exception 'not authenticated' using errcode = '42501';
  end if;
  if p_tenant_id is null or p_user_id is null or p_role is null
     or not private.has_role(p_tenant_id, array['owner']::public.member_role[]) then
    return jsonb_build_object('error', 'not_found');
  end if;
  perform 1 from public.tenants t where t.id = p_tenant_id for update;
  if not found then
    return jsonb_build_object('error', 'not_found');
  end if;

  select * into v_m from public.memberships m
   where m.tenant_id = p_tenant_id and m.user_id = p_user_id and m.active for update;
  if not found then
    return jsonb_build_object('error', 'not_found');
  end if;
  -- The guard is judged after the lock, on what is committed now. A caller who stopped being an owner while waiting
  -- (the other owner removed them first) is told the owner rule, which is what stopped the second removal.
  if v_m.role = 'owner' and p_role <> 'owner' and private.active_owner_count(p_tenant_id) <= 1 then
    return jsonb_build_object('error', 'last_owner');
  end if;
  if not private.has_role(p_tenant_id, array['owner']::public.member_role[]) then
    return jsonb_build_object('error', 'not_found');
  end if;
  if p_expected_role is distinct from v_m.role then
    return jsonb_build_object('error', 'stale', 'role', v_m.role);
  end if;
  if v_m.role = p_role then
    return jsonb_build_object('ok', true, 'changed', false, 'previous_role', v_m.role);
  end if;

  update public.memberships set role = p_role where tenant_id = p_tenant_id and user_id = p_user_id;
  perform private.write_audit(p_tenant_id, v_uid, 'user', 'membership.role_set', 'membership', p_user_id,
    jsonb_build_object('from', v_m.role, 'to', p_role));
  return jsonb_build_object('ok', true, 'changed', true, 'previous_role', v_m.role);
end;
$$;

-- ---------------------------------------------------------------- membership_remove
-- Sets active = false (nothing is deleted: the person's staff row and calendar stay, they are scheduling data).
-- Answers {ok:true, role} (the role they had, for Undo) or {error: not_found | last_owner}.
create or replace function public.membership_remove(p_tenant_id uuid, p_user_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid uuid := auth.uid();
  v_m public.memberships;
begin
  if v_uid is null then
    raise exception 'not authenticated' using errcode = '42501';
  end if;
  if p_tenant_id is null or p_user_id is null
     or not private.has_role(p_tenant_id, array['owner']::public.member_role[]) then
    return jsonb_build_object('error', 'not_found');
  end if;
  perform 1 from public.tenants t where t.id = p_tenant_id for update;
  if not found then
    return jsonb_build_object('error', 'not_found');
  end if;

  select * into v_m from public.memberships m
   where m.tenant_id = p_tenant_id and m.user_id = p_user_id and m.active for update;
  if not found then
    return jsonb_build_object('error', 'not_found');
  end if;
  if v_m.role = 'owner' and private.active_owner_count(p_tenant_id) <= 1 then
    return jsonb_build_object('error', 'last_owner');
  end if;
  if not private.has_role(p_tenant_id, array['owner']::public.member_role[]) then
    return jsonb_build_object('error', 'not_found');
  end if;

  update public.memberships set active = false where tenant_id = p_tenant_id and user_id = p_user_id;
  perform private.write_audit(p_tenant_id, v_uid, 'user', 'membership.removed', 'membership', p_user_id,
    jsonb_build_object('role', v_m.role));
  return jsonb_build_object('ok', true, 'role', v_m.role);
end;
$$;

-- ---------------------------------------------------------------- membership_restore
-- The Undo of a removal. Only a membership removed in the last 2 minutes can be restored this way: anyone removed
-- earlier comes back through a new invitation and their own Join (nobody is added without pressing Join).
-- Answers {ok:true} or {error: not_found | stale}. `stale` = already active again.
create or replace function public.membership_restore(p_tenant_id uuid, p_user_id uuid, p_role public.member_role)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid uuid := auth.uid();
  v_m public.memberships;
begin
  if v_uid is null then
    raise exception 'not authenticated' using errcode = '42501';
  end if;
  if p_tenant_id is null or p_user_id is null or p_role is null
     or not private.has_role(p_tenant_id, array['owner']::public.member_role[]) then
    return jsonb_build_object('error', 'not_found');
  end if;
  perform 1 from public.tenants t where t.id = p_tenant_id for update;
  if not found or not private.has_role(p_tenant_id, array['owner']::public.member_role[]) then
    return jsonb_build_object('error', 'not_found');
  end if;

  select * into v_m from public.memberships m where m.tenant_id = p_tenant_id and m.user_id = p_user_id for update;
  if not found then
    return jsonb_build_object('error', 'not_found');
  end if;
  if v_m.active then
    return jsonb_build_object('error', 'stale');
  end if;
  if v_m.updated_at < now() - interval '2 minutes' then
    return jsonb_build_object('error', 'not_found');
  end if;

  update public.memberships set active = true, role = p_role where tenant_id = p_tenant_id and user_id = p_user_id;
  perform private.write_audit(p_tenant_id, v_uid, 'user', 'membership.restored', 'membership', p_user_id,
    jsonb_build_object('role', p_role));
  return jsonb_build_object('ok', true);
end;
$$;

-- ---------------------------------------------------------------- team_roster
-- Owner and manager only; anyone else (staff, another business, a platform admin who is not a member) gets
-- {error:'not_found'} and no email. Returns every membership (the screen shows the active ones) and the open invitations
-- with their send state: sent | failed | unknown | sending | not_sent.
create or replace function public.team_roster(p_tenant_id uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_uid uuid := auth.uid();
begin
  if v_uid is null then
    raise exception 'not authenticated' using errcode = '42501';
  end if;
  if p_tenant_id is null
     or not private.has_role(p_tenant_id, array['owner', 'manager']::public.member_role[]) then
    return jsonb_build_object('error', 'not_found');
  end if;
  return jsonb_build_object(
    'members', coalesce((
      select jsonb_agg(jsonb_build_object(
               'user_id', m.user_id,
               'name', left(coalesce(nullif(btrim(u.raw_user_meta_data ->> 'full_name'), ''),
                                     nullif(btrim(u.raw_user_meta_data ->> 'name'), ''),
                                     nullif(split_part(u.email, '@', 1), ''),
                                     'Team member'), 80),
               'email', lower(u.email),
               'role', m.role,
               'active', m.active,
               'is_me', m.user_id = v_uid)
             order by m.active desc, (m.role = 'owner') desc, (m.role = 'manager') desc, lower(u.email))
      from public.memberships m join auth.users u on u.id = m.user_id
      where m.tenant_id = p_tenant_id
    ), '[]'::jsonb),
    'invitations', coalesce((
      select jsonb_agg(jsonb_build_object(
               'id', i.id, 'email', i.email, 'role', i.role,
               'created_at', i.created_at, 'expires_at', i.expires_at, 'expired', i.expires_at <= now(),
               'last_sent_at', i.last_sent_at, 'send_count', i.send_count,
               'send_state', case
                 when i.send_started_at is null then 'not_sent'
                 when i.last_sent_at is not null and i.last_sent_at >= i.send_started_at
                      then case when i.last_send_error is null then 'sent' else 'failed' end
                 when i.send_started_at > now() - interval '3 minutes' then 'sending'
                 else 'unknown' end,
               'send_error', i.last_send_error)
             order by i.created_at desc)
      from public.invitations i
      where i.tenant_id = p_tenant_id and i.accepted_at is null and i.revoked_at is null
    ), '[]'::jsonb));
end;
$$;

-- ---------------------------------------------------------------- service functions (send)
-- Claims one send of an invitation. Reads in SQL whether the address already has a confirmed sign-in account, so the
-- server picks "invite" or "sign-in link" from a fact, not from an error. Answers
--   {ok:true, email, account_confirmed}   (and records the start: send_started_at, send_count)
--   {error:'not_found'}                    unknown, another business's, closed (accepted, revoked) or expired
--   {error:'too_soon'}                     a send started less than the gap ago (the gap is never under 90 seconds, longer than
--                                          the hosted Auth minimum interval per address, so a refusal cannot depend on whether
--                                          the address has an account), or the public path has used its 5 sends
-- A business that is suspended is never mailed: its invitations cannot be accepted.
-- p_tenant_id, when given, must be the invitation's business (the owner path); the public "send me a new link" path
-- passes null and can only ever reach the invitation's own address.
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

-- Records what the send did. p_error null = the mail provider accepted it; otherwise one of the enum values (anything
-- else is stored as send_failed). A send that is never recorded stays "unknown" on the roster.
create or replace function public.invitation_send_record_service(p_invitation_id uuid, p_error text)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_inv public.invitations;
  v_err text := case
    when p_error is null then null
    when p_error in ('send_failed', 'rate_limited', 'not_configured', 'invalid_address') then p_error
    else 'send_failed' end;
begin
  select * into v_inv from public.invitations i where i.id = p_invitation_id for update;
  if not found or v_inv.accepted_at is not null or v_inv.revoked_at is not null then
    return jsonb_build_object('error', 'not_found');
  end if;
  update public.invitations set last_sent_at = now(), last_send_error = v_err where id = v_inv.id;
  perform private.write_audit(v_inv.tenant_id, null, 'service', 'invitation.send_recorded', 'invitation', v_inv.id,
    jsonb_build_object('ok', v_err is null, 'error', v_err));
  return jsonb_build_object('ok', true);
end;
$$;

-- Read-only: is this invitation still open (not used, not cancelled, not expired)? For the expired-link page.
create or replace function public.invitation_is_open_service(p_invitation_id uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1 from public.invitations i
    where i.id = p_invitation_id and i.accepted_at is null and i.revoked_at is null and i.expires_at > now()
      and not exists (select 1 from public.tenants t where t.id = i.tenant_id and t.status = 'suspended'));
$$;

-- ---------------------------------------------------------------- grants
revoke all on function public.invitation_create(uuid, text, public.member_role) from public, anon;
revoke all on function public.invitation_revoke(uuid, uuid) from public, anon;
revoke all on function public.invitation_accept(uuid) from public, anon;
revoke all on function public.my_open_invitations() from public, anon;
revoke all on function public.membership_set_role(uuid, uuid, public.member_role, public.member_role) from public, anon;
revoke all on function public.membership_remove(uuid, uuid) from public, anon;
revoke all on function public.membership_restore(uuid, uuid, public.member_role) from public, anon;
revoke all on function public.team_roster(uuid) from public, anon;
grant execute on function public.invitation_create(uuid, text, public.member_role) to authenticated;
grant execute on function public.invitation_revoke(uuid, uuid) to authenticated;
grant execute on function public.invitation_accept(uuid) to authenticated;
grant execute on function public.my_open_invitations() to authenticated;
grant execute on function public.membership_set_role(uuid, uuid, public.member_role, public.member_role) to authenticated;
grant execute on function public.membership_remove(uuid, uuid) to authenticated;
grant execute on function public.membership_restore(uuid, uuid, public.member_role) to authenticated;
grant execute on function public.team_roster(uuid) to authenticated;

revoke all on function public.invitation_send_target_service(uuid, uuid, integer) from public, anon, authenticated;
revoke all on function public.invitation_send_record_service(uuid, text) from public, anon, authenticated;
revoke all on function public.invitation_is_open_service(uuid) from public, anon, authenticated;
grant execute on function public.invitation_send_target_service(uuid, uuid, integer) to service_role;
grant execute on function public.invitation_send_record_service(uuid, text) to service_role;
grant execute on function public.invitation_is_open_service(uuid) to service_role;
