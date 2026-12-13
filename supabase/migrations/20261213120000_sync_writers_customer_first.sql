-- Q33 | The two Google sync writers that move a waiting booking (pending_external) to a person, the flag job and the
-- connection-dead flagging, locked the visit first and updated it twice; the second update takes a KEY SHARE lock on the
-- visit's customer (L-069). A confirm, move or hold locks the customer first (private.lock_visit_ordered), so the two could
-- deadlock (40P01). The writer failed and was retried: no wrong data.
--
-- Forward migration. The only change in each function: before its loop, the waiting visits are taken through
-- private.lock_visit_ordered (customer, job, person, visit). The loop and everything else (grants, which create or
-- replace keeps, search_path, security mode) are as 20261211000700 left them.
create or replace function private.flag_dead_connection_visits(p_tenant_id uuid, p_connection_id uuid)
returns integer
language plpgsql
set search_path = ''
as $$
declare
  r record;
  v_count integer := 0;
begin
  -- A waiting booking is updated twice below (the state change, then the sync problem): customer first (L-017, L-069).
  perform private.lock_visit_ordered(x.tenant_id, x.id) from (
    select a.tenant_id, a.id from public.appointments a
    where a.tenant_id = p_tenant_id and a.calendar_connection_id = p_connection_id and a.status = 'pending_external'
    order by a.id
  ) x;
  for r in
    select a.id, a.status from public.appointments a
    where a.tenant_id = p_tenant_id and a.calendar_connection_id = p_connection_id
      and (a.synced_version is distinct from a.sync_version or a.sync_problem is distinct from 'no_calendar')
      and (a.status in ('pending_external', 'reconciliation_required', 'confirmed', 'completed', 'no_show')
           or a.synced_version is distinct from a.sync_version)
    order by a.id
    for update skip locked
  loop
    if r.status in ('cancelled', 'failed', 'expired') then
      perform private.appointment_write_on();
      update public.appointments set synced_version = sync_version, sync_dirty_since = null where id = r.id and tenant_id = p_tenant_id;
      perform private.appointment_write_off();
    else
      if r.status = 'pending_external' then
        perform private.appointment_transition(p_tenant_id, r.id, 'reconciliation_required');
        perform private.write_audit(p_tenant_id, null, 'service', 'appointment.reconciliation_required', 'appointment', r.id,
          jsonb_build_object('from', 'pending_external', 'reason', 'no_calendar'));
      end if;
      perform private.appointment_write_on();
      update public.appointments set sync_problem = 'no_calendar', sync_problem_at = now()
      where id = r.id and tenant_id = p_tenant_id and (sync_problem is null or sync_problem in ('stale', 'no_calendar'));
      perform private.appointment_write_off();
    end if;
    v_count := v_count + 1;
  end loop;
  return v_count;
end;
$$;

create or replace function public.appointments_flag_stale_service()
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  r record;
  v_dead integer := 0;
  v_pending integer := 0;
  v_confirmed integer := 0;
  v_put integer := 0;
begin
  for r in
    select distinct a.tenant_id, a.calendar_connection_id from public.appointments a
    where a.calendar_connection_id is not null
      and private.connection_dead(a.tenant_id, a.calendar_connection_id)
      and (a.synced_version is distinct from a.sync_version or a.sync_problem is distinct from 'no_calendar')
    limit 200
  loop
    v_dead := v_dead + private.flag_dead_connection_visits(r.tenant_id, r.calendar_connection_id);
  end loop;

  -- A waiting booking is updated twice below (the state change, then the sync problem): customer first (L-017, L-069).
  perform private.lock_visit_ordered(x.tenant_id, x.id) from (
    select a.tenant_id, a.id from public.appointments a
    where a.status = 'pending_external' and a.sync_dirty_since <= now() - interval '30 minutes'
    order by a.id limit 500
  ) x;
  for r in
    select a.tenant_id, a.id from public.appointments a
    where a.status = 'pending_external' and a.sync_dirty_since <= now() - interval '30 minutes'
    order by a.id limit 500 for update skip locked
  loop
    perform private.appointment_transition(r.tenant_id, r.id, 'reconciliation_required');
    perform private.appointment_write_on();
    update public.appointments set sync_problem = coalesce(sync_problem, 'stale'), sync_problem_at = coalesce(sync_problem_at, now())
    where id = r.id and tenant_id = r.tenant_id;
    perform private.appointment_write_off();
    perform private.write_audit(r.tenant_id, null, 'service', 'appointment.reconciliation_required', 'appointment', r.id,
      jsonb_build_object('from', 'pending_external', 'reason', 'stale'));
    v_pending := v_pending + 1;
  end loop;

  for r in
    select a.tenant_id, a.id from public.appointments a
    where a.status in ('confirmed', 'completed', 'no_show', 'reconciliation_required') and a.calendar_connection_id is not null
      and a.synced_version is distinct from a.sync_version and a.sync_problem is null
      and a.sync_dirty_since <= now() - interval '30 minutes'
    order by a.id limit 500 for update skip locked
  loop
    perform private.appointment_write_on();
    update public.appointments set sync_problem = 'stale', sync_problem_at = now() where id = r.id and tenant_id = r.tenant_id;
    perform private.appointment_write_off();
    perform private.write_audit(r.tenant_id, null, 'service', 'appointment.sync_problem', 'appointment', r.id, jsonb_build_object('problem', 'stale'));
    v_confirmed := v_confirmed + 1;
  end loop;

  for r in
    select a.tenant_id, a.id from public.appointments a
    where a.sync_problem = 'edited_in_google' and a.status = 'confirmed' and a.starts_at > now()
      and a.starts_at <= now() + interval '60 minutes'
    order by a.id limit 500 for update skip locked
  loop
    perform private.appointment_write_on();
    update public.appointments
    set sync_problem = null, sync_problem_at = null, sync_seen_starts_at = null, sync_seen_ends_at = null,
        sync_version = sync_version + 1, sync_attempts = 0, next_sync_at = null,
        sync_dirty_since = coalesce(sync_dirty_since, now())
    where id = r.id and tenant_id = r.tenant_id;
    perform private.appointment_write_off();
    perform private.write_audit(r.tenant_id, null, 'service', 'appointment.sync_put_back', 'appointment', r.id, '{}'::jsonb);
    v_put := v_put + 1;
  end loop;
  return jsonb_build_object('dead', v_dead, 'pending_stale', v_pending, 'confirmed_stale', v_confirmed, 'put_back', v_put);
end;
$$;
