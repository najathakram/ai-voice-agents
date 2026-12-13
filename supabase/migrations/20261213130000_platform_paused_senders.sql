-- S4-F2 | The platform admin start page lists text senders the breaker has paused (state 'suspended'), so an admin who is
-- not a member of any business is told. `platform_paused_senders()`: admin rule first (`private.is_platform_admin()`), any
-- other caller gets {error:'not_found'} and no audit row, empty search_path, no grant to anon. A signed-in admin read is
-- audited like the other console reads (count only). Returns tenant id and name (null for the platform sender), scope,
-- and reason. No time: the breaker does not touch updated_at, so it would show the last setup, not the pause. Never the phone number, the Messaging Service id or any token.

create or replace function public.platform_paused_senders()
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_uid uuid := auth.uid();
  v_rows jsonb;
begin
  if v_uid is null then
    raise exception 'not authenticated' using errcode = '42501';
  end if;
  if not private.is_platform_admin() then
    return jsonb_build_object('error', 'not_found');
  end if;
  select coalesce(jsonb_agg(jsonb_build_object('tenant_id', s.tenant_id, 'tenant_name', t.name, 'scope', s.scope,
           'state_reason', s.state_reason) order by t.name nulls first), '[]'::jsonb) into v_rows
    from public.text_senders s left join public.tenants t on t.id = s.tenant_id
    where s.state = 'suspended';
  perform private.write_audit(null, v_uid, 'platform_admin', 'platform.paused_senders_viewed', 'platform', null,
    jsonb_build_object('paused', jsonb_array_length(v_rows)));
  return jsonb_build_object('ok', true, 'senders', v_rows);
end;
$$;

revoke all on function public.platform_paused_senders() from public, anon;
grant execute on function public.platform_paused_senders() to authenticated;
