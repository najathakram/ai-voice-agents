-- A visit marked no show was still booked by the receptionist: the call stays "booked" (and out of "Needs you").
-- Only the status list changes; the body, lock, search_path and grants are those of 20261211000700_scheduling_sync.sql.
create or replace function private.refresh_call_booking(p_tenant_id uuid, p_call_id uuid)
returns void
language plpgsql
set search_path = ''
as $$
declare
  v_old text;
  v_new text;
begin
  select c.disposition into v_old from public.calls c where c.id = p_call_id and c.tenant_id = p_tenant_id for no key update;
  if not found then
    return;
  end if;
  if exists (select 1 from public.appointments a where a.tenant_id = p_tenant_id and a.source_call_id = p_call_id
             and a.status in ('confirmed', 'completed', 'no_show')) then
    v_new := 'booked';
  elsif exists (select 1 from public.appointments a where a.tenant_id = p_tenant_id and a.source_call_id = p_call_id
                and a.status in ('held', 'pending_external', 'reconciliation_required')) then
    v_new := 'booking_pending';
  elsif v_old in ('booked', 'booking_pending') then
    v_new := 'unknown';
  else
    return;
  end if;
  if v_new <> v_old then
    update public.calls set disposition = v_new where id = p_call_id and tenant_id = p_tenant_id;
  end if;
end;
$$;
