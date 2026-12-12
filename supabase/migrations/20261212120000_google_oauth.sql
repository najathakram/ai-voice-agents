-- S6 B8 (Google connect) plus P26-F2. Forward migration; sorts after 20261212050000_billing.sql and
-- 20261211000700_scheduling_sync.sql, whose functions it re-creates or sits beside.
--
--  * public.oauth_states: one row per "Connect Google Calendar" attempt. Only the sha256 of the nonce is stored; the
--    nonce itself lives in the owner's browser cookie and in the `state` parameter. Service role only: RLS on, no
--    policy, no grant for anon or authenticated. Single use (used_at), ten minutes (expires_at).
--  * oauth_state_create_service / oauth_state_consume_service / oauth_states_purge_service: the only ways in.
--  * calendar_check_now_service: "Check now" asks the next reconcile to run now. It changes nothing else, and never
--    reads or writes Google (the reconcile job does that, under its own lease and budgets).
--  * calendar_connection_save_service (P26-F2): same signature and body as 20261211000700, plus ONE thing: a person's
--    upcoming confirmed visits that have no calendar yet (made before the first connect) are pointed at the new
--    connection, so the sync engine copies them to Google.
--  * A trigger stamps `last_checked_at` for the screen ("Checked 2 minutes ago") when the reconcile claims a calendar to be
--    listed. That is when it was last LOOKED AT, not proof that the listing worked: no P26 column is written only after a
--    successful listing, and the reconcile path is not changed here. If one is added later, move the stamp to it.
-- No customer text, no token and no nonce reaches an audit row: ids, counts and enum values only.

-- ---------------------------------------------------------------- oauth_states
create table public.oauth_states (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references public.tenants (id) on delete cascade,
  staff_id uuid not null,
  user_id uuid not null references auth.users (id) on delete cascade,
  -- Lowercase hex sha256 of the 32-byte nonce. The nonce is never stored.
  nonce_hash text not null unique check (nonce_hash ~ '^[0-9a-f]{64}$'),
  -- A seam for PKCE (contracts section 7 records no PKCE for this flow); unused today.
  code_verifier text check (code_verifier is null or char_length(code_verifier) between 43 and 128),
  created_at timestamptz not null default now(),
  expires_at timestamptz not null default now() + interval '10 minutes',
  used_at timestamptz,
  foreign key (tenant_id, staff_id) references public.staff (tenant_id, id) on delete cascade
);
create index oauth_states_expires_idx on public.oauth_states (expires_at);
alter table public.oauth_states enable row level security;
revoke all on public.oauth_states from anon, authenticated;
create trigger oauth_states_no_truncate before truncate on public.oauth_states
  for each statement execute function private.forbid_truncate();

-- ---------------------------------------------------------------- create
-- The route has already checked the signed-in owner and the active business; this checks again at the database, so a
-- staff id of another business, or a user who is not an owner of THIS business, never gets a state row.
create or replace function public.oauth_state_create_service(p_tenant_id uuid, p_staff_id uuid, p_user_id uuid, p_nonce_hash text)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
begin
  if p_tenant_id is null or p_staff_id is null or p_user_id is null or p_nonce_hash is null or p_nonce_hash !~ '^[0-9a-f]{64}$' then
    return jsonb_build_object('error', 'invalid');
  end if;
  perform 1 from public.staff s where s.id = p_staff_id and s.tenant_id = p_tenant_id;
  if not found then
    return jsonb_build_object('error', 'not_found');
  end if;
  perform 1
  from public.memberships m
  join public.tenants t on t.id = m.tenant_id
  where m.tenant_id = p_tenant_id and m.user_id = p_user_id and m.active and m.role = 'owner' and t.status <> 'suspended';
  if not found then
    return jsonb_build_object('error', 'forbidden');
  end if;
  begin
    insert into public.oauth_states (tenant_id, staff_id, user_id, nonce_hash)
    values (p_tenant_id, p_staff_id, p_user_id, p_nonce_hash);
  exception when unique_violation then
    return jsonb_build_object('error', 'invalid');
  end;
  return jsonb_build_object('ok', true);
end;
$$;

-- ---------------------------------------------------------------- consume
-- ONE statement decides: a state is used by the first caller whose update finds it unused and unexpired. A second
-- caller (a replay, a double click, a parallel request) waits for the row lock, re-reads, and finds it used.
create or replace function public.oauth_state_consume_service(p_nonce_hash text)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_row public.oauth_states;
begin
  if p_nonce_hash is null or p_nonce_hash !~ '^[0-9a-f]{64}$' then
    return jsonb_build_object('error', 'state_unknown');
  end if;
  update public.oauth_states
  set used_at = now()
  where nonce_hash = p_nonce_hash and used_at is null and expires_at > now()
  returning * into v_row;
  if found then
    return jsonb_build_object('tenant_id', v_row.tenant_id, 'staff_id', v_row.staff_id, 'user_id', v_row.user_id);
  end if;
  select * into v_row from public.oauth_states where nonce_hash = p_nonce_hash;
  if not found then
    return jsonb_build_object('error', 'state_unknown');
  end if;
  if v_row.used_at is not null then
    return jsonb_build_object('error', 'state_used');
  end if;
  return jsonb_build_object('error', 'state_expired');
end;
$$;

-- ---------------------------------------------------------------- purge
-- Called by /api/jobs/maintenance. A row is kept a day after it expires (so "used" and "expired" can still be told apart
-- in the first day), then removed.
create or replace function public.oauth_states_purge_service()
returns integer
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_deleted integer;
begin
  delete from public.oauth_states where expires_at < now() - interval '1 day';
  get diagnostics v_deleted = row_count;
  return v_deleted;
end;
$$;

-- ---------------------------------------------------------------- check now
-- "Check now" on a connected calendar: the next reconcile run lists it. No Google call here, nothing else changes.
-- A calendar in backoff stays in backoff (the engine's retry rule); `waiting` says so.
create or replace function public.calendar_check_now_service(p_tenant_id uuid, p_connection_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_backoff timestamptz;
begin
  update public.calendar_connections c
  set next_reconcile_at = least(c.next_reconcile_at, now())
  where c.id = p_connection_id and c.tenant_id = p_tenant_id and c.status = 'connected'
  returning c.sync_backoff_until into v_backoff;
  if not found then
    return jsonb_build_object('error', 'not_found');
  end if;
  return jsonb_build_object('ok', true, 'waiting', v_backoff is not null and v_backoff > now());
end;
$$;

-- "Checked" for the screen: the moment the reconcile claims a calendar to list (next_reconcile_at moves forward from a due time,
-- by calendar_reconcile_due_service). It means "last looked at": a listing that then fails still shows the claim time. Check now
-- moves the time backward and a new connection is an insert, so neither counts as a check.
create or replace function private.calendar_connection_checked_stamp()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if new.status = 'connected' and new.next_reconcile_at > old.next_reconcile_at and old.next_reconcile_at <= now() then
    new.last_checked_at := now();
  end if;
  return new;
end;
$$;
create trigger calendar_connections_checked_stamp before update of next_reconcile_at on public.calendar_connections
  for each row execute function private.calendar_connection_checked_stamp();

-- ---------------------------------------------------------------- connections (P26-F2)
-- A reconnect replaces the person's live connection. Their visits that were on an earlier connection follow it:
-- same provider calendar = the same events (version bump, the first sync finds them by id); another calendar = the
-- trigger takes the next generation and the visit is written there. Audited by count.
-- P26-F2: a person's upcoming confirmed visits that have no calendar at all (booked before their first connect) are
-- pointed at the new connection too. The trigger bumps sync_version and takes the next generation (the visit is not
-- held, so a copy may exist: it is looked up and removed later), and the sync engine copies the visit to Google. Past,
-- held, cancelled and other people's visits are not touched.
create or replace function public.calendar_connection_save_service(
  p_tenant_id uuid, p_staff_id uuid, p_connection_id uuid, p_provider_calendar_id text, p_account_email text,
  p_ciphertext text, p_iv text, p_auth_tag text, p_expires_at timestamptz)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_old public.calendar_connections;
  v_conn public.calendar_connections;
  v_email text := nullif(btrim(p_account_email), '');
  v_moved integer;
  v_copied integer;
begin
  if p_connection_id is null or p_provider_calendar_id is null or char_length(p_provider_calendar_id) not between 1 and 1024
     or char_length(v_email) > 254
     or p_ciphertext is null or p_iv is null or p_auth_tag is null
     or char_length(p_ciphertext) not between 1 and 16384 or char_length(p_iv) not between 1 and 64
     or char_length(p_auth_tag) not between 1 and 64 then
    return jsonb_build_object('error', 'invalid');
  end if;
  perform 1 from public.staff s where s.id = p_staff_id and s.tenant_id = p_tenant_id for no key update;
  if not found then
    return jsonb_build_object('error', 'not_found');
  end if;
  select * into v_old from public.calendar_connections c
  where c.tenant_id = p_tenant_id and c.staff_id = p_staff_id and c.status not in ('revoked', 'replaced') for no key update;
  if exists (select 1 from public.calendar_connections c where c.id = p_connection_id) then
    return jsonb_build_object('error', 'invalid');
  end if;
  if found then
    update public.calendar_connections set status = 'replaced', last_checked_at = now()
    where id = v_old.id and tenant_id = p_tenant_id;
    delete from public.calendar_tokens where connection_id = v_old.id and tenant_id = p_tenant_id;
    perform private.write_audit(p_tenant_id, null, 'service', 'calendar.replaced', 'calendar_connection', v_old.id,
      jsonb_build_object('staff_id', p_staff_id, 'new_connection_id', p_connection_id));
  end if;
  insert into public.calendar_connections (id, tenant_id, staff_id, provider, provider_calendar_id, account_email, status, last_checked_at, next_reconcile_at)
  values (p_connection_id, p_tenant_id, p_staff_id, 'google', p_provider_calendar_id, v_email, 'connected', now(),
    now() + (abs(hashtext(p_connection_id::text)) % 5) * interval '1 minute')
  returning * into v_conn;
  insert into public.calendar_tokens (connection_id, tenant_id, ciphertext, iv, auth_tag, expires_at)
  values (v_conn.id, p_tenant_id, p_ciphertext, p_iv, p_auth_tag, p_expires_at);

  perform private.appointment_write_on();
  update public.appointments a
  set calendar_connection_id = v_conn.id,
      sync_problem = case when a.sync_problem = 'no_calendar' then null else a.sync_problem end,
      sync_problem_at = case when a.sync_problem = 'no_calendar' then null else a.sync_problem_at end
  where a.tenant_id = p_tenant_id and a.staff_id = p_staff_id and a.calendar_connection_id is not null
    and a.calendar_connection_id <> v_conn.id
    and a.status in ('pending_external', 'confirmed', 'reconciliation_required');
  get diagnostics v_moved = row_count;
  -- P26-F2: visits with no calendar yet.
  update public.appointments a
  set calendar_connection_id = v_conn.id,
      sync_problem = case when a.sync_problem = 'no_calendar' then null else a.sync_problem end,
      sync_problem_at = case when a.sync_problem = 'no_calendar' then null else a.sync_problem_at end
  where a.tenant_id = p_tenant_id and a.staff_id = p_staff_id and a.calendar_connection_id is null
    and a.status = 'confirmed' and a.ends_at > now();
  get diagnostics v_copied = row_count;
  perform private.appointment_write_off();

  perform private.write_audit(p_tenant_id, null, 'service', 'calendar.connected', 'calendar_connection', v_conn.id,
    jsonb_build_object('staff_id', p_staff_id, 'provider', 'google', 'reconnect', v_old.id is not null, 'visits_followed', v_moved,
      'visits_copied', v_copied));
  return jsonb_build_object('id', v_conn.id, 'status', 'connected');
end;
$$;

-- ---------------------------------------------------------------- grants
revoke all on function public.oauth_state_create_service(uuid, uuid, uuid, text) from public, anon, authenticated;
revoke all on function public.oauth_state_consume_service(text) from public, anon, authenticated;
revoke all on function public.oauth_states_purge_service() from public, anon, authenticated;
revoke all on function public.calendar_check_now_service(uuid, uuid) from public, anon, authenticated;
revoke all on function private.calendar_connection_checked_stamp() from public, anon, authenticated;
grant execute on function public.oauth_state_create_service(uuid, uuid, uuid, text) to service_role;
grant execute on function public.oauth_state_consume_service(text) to service_role;
grant execute on function public.oauth_states_purge_service() to service_role;
grant execute on function public.calendar_check_now_service(uuid, uuid) to service_role;
