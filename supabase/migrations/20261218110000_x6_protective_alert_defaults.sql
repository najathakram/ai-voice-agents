-- X6 (needs owner approval): the three protective alert emails (call_needs_you, new_job, visit_booked) start ON for the owner
-- and managers of a NEW business. A saved switch row is how a person's choice is stored (a null/absent row means the role default
-- in private.notify_default_email, which stays as it is), so the defaults are written as ordinary rows when the membership is
-- created. Existing businesses are never touched: the flag is false for every row that exists now and true only for rows inserted
-- after this migration, and the trigger fires only on a new membership of a flagged business, never on an existing one.
alter table public.tenants add column protective_alert_defaults boolean not null default false;
alter table public.tenants alter column protective_alert_defaults set default true;

create or replace function private.seed_protective_alert_prefs()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if new.role in ('owner', 'manager')
     and exists (select 1 from public.tenants t where t.id = new.tenant_id and t.protective_alert_defaults) then
    insert into public.notification_prefs (tenant_id, user_id, kind, email)
    select new.tenant_id, new.user_id, k, true from unnest(array['call_needs_you', 'new_job', 'visit_booked']) as k
    on conflict (tenant_id, user_id, kind) do nothing;
  end if;
  return new;
end;
$$;
revoke all on function private.seed_protective_alert_prefs() from public, anon, authenticated;

create trigger memberships_seed_protective_alert_prefs after insert on public.memberships
  for each row execute function private.seed_protective_alert_prefs();
