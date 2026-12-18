-- The claim served every business and both channels in one queue by age, so an urgent text (sms is alert-only) could wait behind a burst of ordinary emails. Same function as in 20261216200000; only the pick's order changes: texts first, then the old order.
create or replace function public.notification_deliveries_claim_service(p_limit integer, p_channels text[] default array['email', 'sms'])
returns setof public.notification_deliveries
language plpgsql
security definer
set search_path = ''
as $$
begin
  update public.notification_deliveries set status = 'unknown', verify_code = null
  where status = 'sending' and locked_at < now() - interval '5 minutes';
  update public.notification_deliveries set status = 'skipped', skip_reason = 'too_late', locked_at = null
  where status = 'waiting' and kind = 'alert' and channel = 'sms' and created_at < now() - interval '6 hours';
  update public.notification_deliveries set status = 'skipped', skip_reason = 'expired', verify_code = null, locked_at = null
  where status = 'waiting' and kind = 'verify_code' and created_at < now() - interval '10 minutes';
  -- Texts first (a skipped urgent text queues a fallback email), then email and push.
  update public.notification_deliveries d set status = 'skipped', skip_reason = 'not_a_member', verify_code = null, locked_at = null
  where d.status = 'waiting' and d.channel = 'sms'
    and not exists (select 1 from public.memberships m
                    where m.tenant_id = d.tenant_id and m.user_id = d.user_id and m.active);
  update public.notification_deliveries d set status = 'skipped', skip_reason = 'not_a_member', locked_at = null
  where d.status = 'waiting' and d.channel in ('email', 'push')
    and not exists (select 1 from public.memberships m
                    where m.tenant_id = d.tenant_id and m.user_id = d.user_id and m.active
                      and (d.channel <> 'push' or m.role in ('owner', 'manager')));
  update public.notification_deliveries d set status = 'skipped', skip_reason = 'too_late', locked_at = null
  from public.notifications n
  where d.status = 'waiting' and d.kind = 'alert' and d.channel = 'email'
    and n.tenant_id = d.tenant_id and n.id = d.notification_id and n.created_at < now() - interval '24 hours';
  update public.notification_deliveries d set status = 'skipped', skip_reason = 'too_late', locked_at = null
  from public.notifications n
  where d.status = 'waiting' and d.kind = 'alert' and d.channel = 'push'
    and n.tenant_id = d.tenant_id and n.id = d.notification_id and n.created_at < now() - interval '1 hour';

  return query
    with picked as (
      select d.id
      from public.notification_deliveries d
      where d.status = 'waiting' and d.next_attempt_at <= now()
        and d.channel = any (p_channels)
        and exists (select 1 from public.memberships m
                    where m.tenant_id = d.tenant_id and m.user_id = d.user_id and m.active
                      and (d.channel <> 'push' or m.role in ('owner', 'manager')))
        and (d.notification_id is null
             or exists (select 1 from public.notifications n
                        where n.tenant_id = d.tenant_id and n.id = d.notification_id
                          and n.created_at > now() - interval '24 hours'))
      order by (d.channel = 'sms') desc, d.next_attempt_at, d.id
      limit least(greatest(coalesce(p_limit, 1), 1), 100)
      for update skip locked
    ), claimed as (
      update public.notification_deliveries d
      set status = 'sending', attempts = d.attempts + 1, locked_at = now()
      from picked
      where d.id = picked.id
      returning d.*
    )
    select * from claimed;
end;
$$;

revoke all on function public.notification_deliveries_claim_service(integer, text[]) from public, anon, authenticated;
grant execute on function public.notification_deliveries_claim_service(integer, text[]) to service_role;
