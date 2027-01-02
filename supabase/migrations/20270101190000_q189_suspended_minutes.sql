-- Q189 | Minutes of calls that began while staff had a business suspended never count as usage, so they can never be charged
-- as overage. Like a lapse (Q138), this is judged from the call's own start time against recorded ranges: the business may be
-- active again when the billing job runs.
--  * On the tenant, not the subscription: a suspension outlives a subscription and can come before one.
--  * A trigger records it, so a status changed by hand is recorded too.
--  * No lock on the tenant in booking: a call that began after the suspension is younger than it, and the cursor stays 5
--    minutes behind, so a booking that ran at the same moment is corrected by the next scan.

alter table public.tenants add column suspended_during tstzmultirange not null default '{}';

-- History from the audit log: each suspension runs to the next status change of that business, or is still open.
update public.tenants t
set suspended_during = h.ranges
from (
  select s.tenant_id, pg_catalog.range_agg(pg_catalog.tstzrange(s.created_at, s.until_at)) as ranges
  from (
    select a.tenant_id, a.metadata ->> 'to' as to_status, a.created_at,
      lead(a.created_at) over (partition by a.tenant_id order by a.created_at, a.id) as until_at
    from public.audit_log a
    where a.action = 'platform.tenant_status_changed'
  ) s
  where s.to_status = 'suspended'
  group by s.tenant_id
) h
where t.id = h.tenant_id;

create function private.tenant_track_suspension()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if new.status = 'suspended' then
    -- The union keeps the first start when suspended is written again.
    new.suspended_during := new.suspended_during + pg_catalog.tstzmultirange(pg_catalog.tstzrange(now(), null));
  else
    new.suspended_during := new.suspended_during * pg_catalog.tstzmultirange(pg_catalog.tstzrange(null, now()));
  end if;
  return new;
end;
$$;
revoke all on function private.tenant_track_suspension() from public, anon, authenticated;

create trigger tenants_track_suspension before insert or update of status
  on public.tenants for each row execute function private.tenant_track_suspension();

-- Records a suspension that has no audit row from now on, and closes the open range of a business made active by hand.
update public.tenants set status = status where status = 'suspended' or upper_inf(suspended_during);
