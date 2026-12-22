-- Who can do a visit type: the person's own ticks decide, as the settings screen and the free times already say.
-- A person with no rows in staff_appointment_types can do every type; a person with rows can do those types only.
-- (Replaces the rule written at 20261209000550:184, which let the ticks of OTHER people decide.)
-- Re-created whole from 20261209000550_scheduling_v2.sql:766-818; one condition changed.

-- Returns the code a time is refused with, or null when it is allowed. The visit itself must sit inside the
-- opening hours of its local day; buffers may stick out. min_lead is skipped when p_skip_lead (a member).
create or replace function private.appointment_slot_error(
  p_tenant_id uuid, p_staff_id uuid, p_type public.appointment_types,
  p_starts_at timestamptz, p_ends_at timestamptz, p_skip_lead boolean)
returns text
language plpgsql
stable
set search_path = ''
as $$
declare
  v_staff public.staff;
  v_tz text;
  v_ls timestamp;
  v_le timestamp;
  v_hours public.business_hours;
begin
  select * into v_staff from public.staff s where s.id = p_staff_id and s.tenant_id = p_tenant_id;
  if not found or not v_staff.active then
    return 'staff_unavailable';
  end if;
  if exists (select 1 from public.staff_appointment_types t
             where t.tenant_id = p_tenant_id and t.staff_id = p_staff_id)
     and not exists (select 1 from public.staff_appointment_types t
                     where t.tenant_id = p_tenant_id and t.appointment_type_id = p_type.id and t.staff_id = p_staff_id) then
    return 'staff_unavailable';
  end if;
  if p_starts_at <= now() then
    return 'in_past';
  end if;
  select t.timezone into v_tz from public.tenants t where t.id = p_tenant_id;
  v_ls := p_starts_at at time zone v_tz;
  v_le := p_ends_at at time zone v_tz;
  if exists (select 1 from public.closed_dates d where d.tenant_id = p_tenant_id and d.day = v_ls::date) then
    return 'closed_day';
  end if;
  select * into v_hours from public.business_hours h
  where h.tenant_id = p_tenant_id and h.weekday = extract(dow from v_ls)::integer;
  if not found then
    return 'closed_day';
  end if;
  if v_le::date <> v_ls::date or v_ls::time < v_hours.opens or v_le::time > v_hours.closes then
    return 'outside_hours';
  end if;
  if not p_skip_lead and p_starts_at < now() + p_type.min_lead_minutes * interval '1 minute' then
    return 'too_soon';
  end if;
  if p_starts_at > now() + p_type.horizon_days * interval '24 hours' then
    return 'too_far';
  end if;
  return null;
end;
$$;

revoke all on function private.appointment_slot_error(uuid, uuid, public.appointment_types, timestamptz, timestamptz, boolean) from public, anon, authenticated;
