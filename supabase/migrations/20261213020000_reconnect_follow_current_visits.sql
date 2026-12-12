-- Q11: a reconnect moved EVERY visit of the person to the new connection, past ones included. On another calendar each
-- moved visit takes a new generation and is written there, so a long-time customer's first reconnect would flood the new
-- calendar with years of history. Only visits that have not ended follow (one in progress still does). Past visits stay on the
-- replaced connection and the dead-connection sweep marks them no_calendar, as before. Same signature, body, grants and
-- search_path as 20261212120000; the only change is `and a.ends_at > now()` in the first update.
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
    and a.ends_at > now()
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

revoke all on function public.calendar_connection_save_service(uuid, uuid, uuid, text, text, text, text, text, timestamptz) from public, anon, authenticated;
grant execute on function public.calendar_connection_save_service(uuid, uuid, uuid, text, text, text, text, text, timestamptz) to service_role;
