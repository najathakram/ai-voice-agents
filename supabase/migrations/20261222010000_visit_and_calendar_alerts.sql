-- The owner is also told when a visit is given up on after 30 minutes (pending_external to reconciliation_required),
-- and once a day when a calendar that still reads connected has been unreachable long enough to count as dead.

-- Copied whole from 20261212020100_notifications.sql lines 588-649; only the reconciliation_required branch and the
-- 30 minute cap on v_waiting are new.
create or replace function private.appointments_notify_trigger()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_assignee uuid;
  v_waiting boolean := false;
  v_cstatus text;
  v_cconv text;
  v_ccaller text;
  v_cid uuid;
  v_found boolean := false;
  v_conv text := to_jsonb(new) ->> 'source_conversation_id';
begin
  begin
    select s.user_id into v_assignee from public.staff s where s.tenant_id = new.tenant_id and s.id = new.staff_id;
    if new.status = 'confirmed' and old.status in ('held', 'pending_external') then
      perform private.notify(new.tenant_id, 'visit_booked', 'appointment', new.id, false,
        'visit_booked:' || new.id::text || ':' || private.micros(), v_assignee);
    elsif new.status = 'confirmed' and old.status in ('confirmed', 'reconciliation_required')
          and old.starts_at is distinct from new.starts_at then
      perform private.notify(new.tenant_id, 'visit_changed', 'appointment', new.id, false,
        'visit_changed:' || new.id::text || ':' || private.micros(), v_assignee);
    elsif new.status = 'cancelled' and old.status in ('confirmed', 'reconciliation_required') then
      perform private.notify(new.tenant_id, 'visit_cancelled', 'appointment', new.id, false,
        'visit_cancelled:' || new.id::text || ':' || private.micros(), v_assignee);
    elsif (new.status = 'failed' and old.status is distinct from 'failed')
          -- Google did not answer for 30 minutes, or the calendar is dead. Silent only when the finished call's own alert already said "not confirmed yet".
          or (new.status = 'reconciliation_required' and old.status = 'pending_external'
              and not exists (select 1 from public.calls c
                              join public.notification_events e on e.tenant_id = c.tenant_id and e.dedupe_key = 'call_needs_you:' || c.id::text
                              where c.tenant_id = new.tenant_id and c.id = new.source_call_id
                                and c.status = 'completed' and c.disposition = 'booking_pending')) then
      -- The visit knows its call by id (source_call_id) or, mid-call, only by the provider conversation id.
      if new.source_call_id is not null then
        select c.status, c.provider_conversation_id, c.caller_e164, c.id into v_cstatus, v_cconv, v_ccaller, v_cid
        from public.calls c where c.id = new.source_call_id and c.tenant_id = new.tenant_id;
        v_found := found;
      elsif v_conv is not null then
        select c.status, c.provider_conversation_id, c.caller_e164, c.id into v_cstatus, v_cconv, v_ccaller, v_cid
        from public.calls c where c.provider_conversation_id = v_conv and c.tenant_id = new.tenant_id;
        v_found := found;
        if not v_found then
          -- No call row yet: the call is still live.
          v_waiting := true;
          v_cconv := v_conv;
        end if;
      end if;
      if v_found then
        v_waiting := v_cstatus = 'in_progress';
      end if;
      -- A visit given up on after 30 minutes has no caller on the line, even when its call was never stored.
      v_waiting := v_waiting and new.created_at > now() - interval '30 minutes';
      perform private.notify(new.tenant_id, 'booking_not_confirmed', 'appointment', new.id, v_waiting,
        'booking_not_confirmed:' || new.id::text || ':' || private.micros(), v_assignee);
      if v_waiting then
        perform private.notify_urgent_call(new.tenant_id, v_cconv, v_cid, 'booking_waiting', v_ccaller);
      end if;
    end if;
  exception when others then
    if sqlstate in ('40001', '40P01') then
      raise;
    end if;
    perform private.trigger_failed('appointments_notify', sqlstate);
  end;
  return null;
end;
$$;

-- Copied whole from 20261212020100_notifications.sql lines 654-675; only the early return and the key are new.
create or replace function private.calendar_connections_notify_trigger()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_assignee uuid;
begin
  begin
    if new.status = 'connected' and not private.connection_dead(new.tenant_id, new.id) then
      return null;
    end if;
    select s.user_id into v_assignee from public.staff s where s.tenant_id = new.tenant_id and s.id = new.staff_id;
    perform private.notify(new.tenant_id, 'calendar_disconnected', 'calendar_connection', new.id, false,
      'calendar_disconnected:' || new.id::text || ':' || case when new.status = 'connected'
        then 'dead:' || to_char(now() at time zone 'utc', 'YYYY-MM-DD') else new.status || ':' || private.micros() end, v_assignee);
  exception when others then
    if sqlstate in ('40001', '40P01') then
      raise;
    end if;
    perform private.trigger_failed('calendar_connections_notify', sqlstate);
  end;
  return null;
end;
$$;

create or replace trigger calendar_connections_notify after update of status, unavailable_count on public.calendar_connections
  for each row when ((new.status in ('revoked', 'error') and old.status is distinct from new.status)
                     or (new.status = 'connected' and new.unavailable_count > old.unavailable_count))
  execute function private.calendar_connections_notify_trigger();

revoke all on function private.appointments_notify_trigger() from public, anon, authenticated;
revoke all on function private.calendar_connections_notify_trigger() from public, anon, authenticated;
