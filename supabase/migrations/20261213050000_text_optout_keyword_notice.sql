-- Q22: a reply our own word match took for a stop ("please cancel", "gracias por cancelar") still stops the texts, and now
-- also tells the owner like any reply, since the person may have meant the visit. A Twilio STOP stays silent; the platform
-- sender has no business owner. The notice goes to members by email only (private.notify sends no text for this kind):
-- nothing is sent to the person who replied. A failing notice never undoes the opt-out (logged as trigger.failed). Only the notify call is new; the rest is the 20261212020200 body.
create or replace function public.text_inbound_record_service(
  p_messaging_service_sid text, p_from_e164 text, p_message_sid text, p_opt_out_type text, p_opt_out_match text)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  s public.text_senders;
  v_phone text := btrim(p_from_e164);
  v_type text := upper(coalesce(btrim(p_opt_out_type), ''));
  v_sid text := nullif(btrim(p_message_sid), '');
begin
  select * into s from public.text_senders x where x.messaging_service_sid = btrim(p_messaging_service_sid);
  if not found then
    return jsonb_build_object('result', 'unknown_sender');
  end if;
  if v_phone is null or v_phone !~ '^\+[1-9][0-9]{6,14}$' then
    return jsonb_build_object('result', 'ignored');
  end if;

  if v_type = 'STOP' or p_opt_out_match = 'keyword_app' then
    perform private.text_suppress(s.scope, s.tenant_id, v_phone, case when v_type = 'STOP' then 'stop' else 'app_keyword' end, v_sid);
    if v_type <> 'STOP' and s.scope = 'tenant' and v_sid is not null then
      -- The opt-out above must stand even when the notice fails; only the sqlstate is logged (no text, no number).
      begin
        perform private.notify(s.tenant_id, 'customer_replied', 'system', null, false, 'customer_replied:' || v_sid,
          null, null, null, v_phone);
      exception when others then
        if sqlstate in ('40001', '40P01') then
          raise;
        end if;
        perform private.trigger_failed('text_optout_notice', sqlstate);
      end;
    end if;
    return jsonb_build_object('result', 'suppressed', 'scope', s.scope);
  elsif v_type = 'START' then
    perform private.text_unsuppress(s.scope, s.tenant_id, v_phone);
    return jsonb_build_object('result', 'cleared', 'scope', s.scope);
  elsif v_type = 'HELP' then
    return jsonb_build_object('result', 'ignored');
  end if;

  if s.scope = 'tenant' and v_sid is not null then
    perform private.notify(s.tenant_id, 'customer_replied', 'system', null, false, 'customer_replied:' || v_sid,
      null, null, null, v_phone);
    return jsonb_build_object('result', 'replied');
  end if;
  return jsonb_build_object('result', 'ignored');
end;
$$;
