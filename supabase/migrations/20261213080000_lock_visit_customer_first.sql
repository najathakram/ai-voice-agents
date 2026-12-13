-- P19 | Confirming a held visit that names its customer (a contact, no job) deadlocked (40P01) with a second hold for the
-- same customer and person, and with contact_merge of that customer. private.lock_visit_ordered locked the visit's own
-- contact only for a visit already past `held`, but confirming a held visit writes the customer's history (add_event), so it
-- took the person and the visit first and reached the contact last: the opposite order to hold, move, cancel and merge.
--
-- Forward migration. The only change: the visit's own contact is locked for every status, together with the job's contact
-- in id order, before the job, the people and the visit. Everything else (re-check after locking, the sub-transaction
-- retry, grants, search_path, security mode) is as 20261211000700 left it.
create or replace function private.lock_visit_ordered(p_tenant_id uuid, p_id uuid, p_extra_staff uuid default null)
returns public.appointments
language plpgsql
set search_path = ''
as $$
declare
  v_lead uuid;
  v_contact uuid;
  v_staff uuid;
  v_lead_contact uuid;
  v_job public.leads;
  v_row public.appointments;
  v_try integer := 0;
begin
  loop
    v_try := v_try + 1;
    select a.lead_id, a.contact_id, a.staff_id into v_lead, v_contact, v_staff
    from public.appointments a where a.id = p_id and a.tenant_id = p_tenant_id;
    if not found then
      return null;
    end if;
    v_lead_contact := null;
    if v_lead is not null then
      select l.contact_id into v_lead_contact from public.leads l where l.id = v_lead and l.tenant_id = p_tenant_id;
    end if;
    begin
      -- The job's contact and the visit's own contact (the customer's history is written under it), both in id order, the
      -- order contact_merge and contact_unmerge use. Nothing to lock when the visit has neither.
      perform 1 from public.contacts c
      where c.tenant_id = p_tenant_id
        and c.id = any (array_remove(array[v_lead_contact, v_contact], null))
      order by c.id for update;
      if v_lead is not null then
        select * into v_job from public.leads l where l.id = v_lead and l.tenant_id = p_tenant_id for update;
        if not found or v_job.contact_id is distinct from v_lead_contact then
          raise exception 'lock_retry' using errcode = 'LL001';
        end if;
      end if;
      if p_extra_staff is null or p_extra_staff = v_staff then
        perform private.lock_staff(p_tenant_id, v_staff);
      else
        perform private.lock_staff(p_tenant_id, least(v_staff, p_extra_staff));
        perform private.lock_staff(p_tenant_id, greatest(v_staff, p_extra_staff));
      end if;
      select * into v_row from public.appointments a where a.id = p_id and a.tenant_id = p_tenant_id for update;
      if not found then
        return null;
      end if;
      if v_row.lead_id is not distinct from v_lead and v_row.contact_id is not distinct from v_contact and v_row.staff_id = v_staff then
        return v_row;
      end if;
      raise exception 'lock_retry' using errcode = 'LL001';
    exception
      when sqlstate 'LL001' then
        null; -- the sub-transaction is rolled back: nothing from this attempt stays locked
    end;
    if v_try >= 3 then
      return null;
    end if;
  end loop;
end;
$$;
revoke all on function private.lock_visit_ordered(uuid, uuid, uuid) from public, anon, authenticated;
