-- Q20: link_call_contact opens the customer job from the call's disposition, but "booked" is only set here, when a visit from the
-- call is confirmed (often after the call was ingested). So a call that ended unknown and was booked later got no job.
-- When the call turns booked, link it again: it opens the job under its own rules and is a no-op when one exists.
-- Otherwise unchanged from 20261211000700. Lock order: the call is locked first here, then the contact in link_call_contact.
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
             and a.status in ('confirmed', 'completed')) then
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
    if v_new = 'booked' then
      perform public.link_call_contact(p_tenant_id, p_call_id);
    end if;
  end if;
end;
$$;

