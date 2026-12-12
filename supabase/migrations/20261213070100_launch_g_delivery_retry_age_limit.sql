-- Launch blocker Q24 (Try again on an alert that became too old). Forward only.
-- notification_delivery_retry put any failed, unknown or undelivered delivery back to waiting, but the claim skips a waiting
-- text alert older than 6 hours (from the delivery) and a waiting email alert older than 24 hours (from its ALERT; see
-- 20261213010000), so a page left open past the limit answered "ok" and then nothing went out. The same two limits are
-- checked here and the answer is {error:'too_old'}, which the screen shows as "Too old to send again." Nothing is
-- changed on a refusal: no state, no audit row. The rest is the 20261212020100 body.
create or replace function public.notification_delivery_retry(p_tenant_id uuid, p_delivery_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid uuid := auth.uid();
  v_row public.notification_deliveries;
begin
  if v_uid is null then
    raise exception 'not authenticated' using errcode = '42501';
  end if;
  if not private.is_member(p_tenant_id) then
    return jsonb_build_object('error', 'not_found');
  end if;
  select * into v_row from public.notification_deliveries d
  where d.id = p_delivery_id and d.tenant_id = p_tenant_id and d.user_id = v_uid and d.kind = 'alert'
  for update;
  if not found then
    return jsonb_build_object('error', 'not_found');
  end if;
  if not private.has_role(p_tenant_id, array['owner', 'manager']::public.member_role[]) then
    return jsonb_build_object('error', 'forbidden');
  end if;
  if v_row.status not in ('failed', 'unknown', 'undelivered') then
    return jsonb_build_object('error', 'invalid_state', 'status', v_row.status);
  end if;
  -- Past what the claim would send: a text 6 hours after its delivery, an email 24 hours after its alert.
  if (v_row.channel = 'sms' and v_row.created_at < now() - interval '6 hours')
     or (v_row.channel = 'email' and exists (select 1 from public.notifications n
                                             where n.tenant_id = v_row.tenant_id and n.id = v_row.notification_id
                                               and n.created_at < now() - interval '24 hours')) then
    return jsonb_build_object('error', 'too_old');
  end if;
  -- A fresh send gets a fresh provider id; a late callback for the old one no longer matches.
  update public.notification_deliveries
  set status = 'waiting', attempts = 0, next_attempt_at = now(), skip_reason = null, last_error_code = null,
      provider_message_id = null, locked_at = null
  where id = p_delivery_id and tenant_id = p_tenant_id;
  perform private.write_audit(p_tenant_id, v_uid, 'user', 'notification.delivery_retried', 'notification_delivery', p_delivery_id,
    jsonb_build_object('channel', v_row.channel, 'from', v_row.status));
  return jsonb_build_object('ok', true);
end;
$$;

revoke all on function public.notification_delivery_retry(uuid, uuid) from public, anon;
grant execute on function public.notification_delivery_retry(uuid, uuid) to authenticated;
