-- X6. Approved by the architect panel 2026-12-21 on the owner's delegation. Review after 100 real calls.
-- Four protective alert emails (call_needs_you, visit_booked, booking_not_confirmed, calendar_disconnected) start ON for the
-- owner and managers of a NEW business. new_job is not seeded, so one callback or job call sends one email. A saved switch row
-- is how a person's choice is stored (no row means the role default in private.notify_default_email, which stays as it is), so
-- the defaults are written as ordinary rows when a person becomes an active owner or manager: on a new membership, on a
-- promotion from staff, or when an inactive member is reactivated. A saved choice is never overwritten (on conflict do
-- nothing). Existing businesses are never touched: the flag is false for every row that exists now and true only for rows
-- inserted after this migration.
alter table public.tenants add column protective_alert_defaults boolean not null default false;
alter table public.tenants alter column protective_alert_defaults set default true;

create or replace function private.seed_protective_alert_prefs()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if new.active and new.role in ('owner', 'manager')
     and (tg_op = 'INSERT' or old.role = 'staff' or not old.active)
     and exists (select 1 from public.tenants t where t.id = new.tenant_id and t.protective_alert_defaults) then
    insert into public.notification_prefs (tenant_id, user_id, kind, email)
    select new.tenant_id, new.user_id, k, true from unnest(array['call_needs_you', 'visit_booked', 'booking_not_confirmed', 'calendar_disconnected']) as k
    on conflict (tenant_id, user_id, kind) do nothing;
  end if;
  return new;
end;
$$;
revoke all on function private.seed_protective_alert_prefs() from public, anon, authenticated;

create trigger memberships_seed_protective_alert_prefs after insert or update of role, active on public.memberships
  for each row execute function private.seed_protective_alert_prefs();
