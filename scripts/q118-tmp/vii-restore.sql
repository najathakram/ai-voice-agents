create or replace function private.expire_stale_holds(p_tenant_id uuid, p_staff_id uuid, p_limit integer default null)
returns integer
language plpgsql
set search_path = ''
as $$
declare
  r record;
  v_count integer := 0;
begin
  perform 1 from public.calls k
  where k.id in (
    select a.source_call_id from public.appointments a
    where (p_tenant_id is null or a.tenant_id = p_tenant_id)
      and (p_staff_id is null or a.staff_id = p_staff_id)
      and a.status = 'held' and a.hold_expires_at <= now() and a.source_call_id is not null)
  order by k.id for no key update;
  for r in
    select a.id, a.tenant_id from public.appointments a
    where (p_tenant_id is null or a.tenant_id = p_tenant_id)
      and (p_staff_id is null or a.staff_id = p_staff_id)
      and a.status = 'held' and a.hold_expires_at <= now()
    order by a.id
    limit p_limit
    for update skip locked
  loop
    perform private.appointment_transition(r.tenant_id, r.id, 'expired');
    perform private.write_audit(r.tenant_id, null, 'service', 'appointment.hold_expired', 'appointment', r.id, '{}'::jsonb);
    v_count := v_count + 1;
  end loop;
  return v_count;
end;
$$;
