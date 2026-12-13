-- Launch I Q28 | The platform admin start page shows whether billing alerts are waiting and when each billing job last ran.
-- `platform_billing_health()`: admin rule first (`private.is_platform_admin()`), any other caller gets {error:'not_found'}
-- and no audit row, empty search_path, no grant to anon. A signed-in admin read is audited like the other console reads
-- (counts only). It returns the count of undelivered `billing_alerts` and the two jobs' heartbeats from
-- `provider_sync_state` (provider stripe; scopes billing-job and billing-reconcile-job, written by src/modules/billing).
-- Whether PLATFORM_ALERT_EMAIL is set is known only to the server, so the page reads it from its own environment.

create or replace function public.platform_billing_health()
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_uid uuid := auth.uid();
  v_undelivered integer;
  v_billing jsonb;
  v_reconcile jsonb;
begin
  if v_uid is null then
    raise exception 'not authenticated' using errcode = '42501';
  end if;
  if not private.is_platform_admin() then
    return jsonb_build_object('error', 'not_found');
  end if;
  select count(*)::int into v_undelivered from public.billing_alerts where delivered_at is null;
  select jsonb_build_object('last_run_at', s.last_run_at, 'last_result', s.last_result) into v_billing
    from public.provider_sync_state s where s.provider = 'stripe' and s.scope = 'billing-job';
  select jsonb_build_object('last_run_at', s.last_run_at, 'last_result', s.last_result) into v_reconcile
    from public.provider_sync_state s where s.provider = 'stripe' and s.scope = 'billing-reconcile-job';
  perform private.write_audit(null, v_uid, 'platform_admin', 'platform.billing_health_viewed', 'platform', null,
    jsonb_build_object('undelivered', v_undelivered));
  return jsonb_build_object('ok', true, 'undelivered', v_undelivered, 'billing_job', v_billing, 'reconcile_job', v_reconcile);
end;
$$;

revoke all on function public.platform_billing_health() from public, anon;
grant execute on function public.platform_billing_health() to authenticated;
