-- Launch F (Q26a) | A platform admin sees, and can take back, an open first owner invitation.
-- Before this, an admin who mistyped the first owner's address could not see it or withdraw it, and whoever held that
-- address could join as owner for 7 days.
--
-- Rules kept (L-010, L-017, L-062, the style of the platform_* functions in 20261213030000):
--  * `platform_tenant_get` (its newest body, unchanged except the one added key) now carries `first_owner_invitations`:
--    id and address of each OPEN owner invitation, only while the business has no active owner. The page lists the same
--    address the admin typed; the list and every other read still hold counts only;
--  * `platform_first_owner_invitation_revoke` is the one way an admin withdraws an invitation. Admin rule first, the tenant
--    row locked FIRST (an accept locks it too), the rule judged again, then the same close the team function does
--    (`invitation_revoke`, 20261212040200). It refuses a team invitation (any role but owner) and every invitation once
--    the business has an active owner. Every refusal is the same neutral {error:'not_found'} and writes no audit row;
--  * the audit row holds ids only (business, admin, invitation), never the address.

create or replace function public.platform_tenant_get(p_tenant_id uuid)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_uid uuid := auth.uid();
  v_row jsonb;
begin
  if v_uid is null then
    raise exception 'not authenticated' using errcode = '42501';
  end if;
  if p_tenant_id is null or not private.is_platform_admin() then
    return jsonb_build_object('error', 'not_found');
  end if;
  v_row := private.platform_tenant_row(p_tenant_id);
  if v_row is null then
    return jsonb_build_object('error', 'not_found');
  end if;
  v_row := v_row || jsonb_build_object('first_owner_invitations', coalesce((
    select jsonb_agg(jsonb_build_object('id', i.id, 'email', i.email) order by i.created_at, i.id)
    from public.invitations i
    where i.tenant_id = p_tenant_id and i.role = 'owner' and i.accepted_at is null and i.revoked_at is null
      and i.expires_at > now() and private.active_owner_count(p_tenant_id) = 0), '[]'::jsonb));
  perform private.write_audit(p_tenant_id, v_uid, 'platform_admin', 'platform.tenant_viewed', 'tenant', p_tenant_id, '{}'::jsonb);
  return jsonb_build_object('ok', true, 'tenant', v_row);
end;
$$;

create or replace function public.platform_first_owner_invitation_revoke(p_tenant_id uuid, p_invitation_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid uuid := auth.uid();
  v_row public.invitations;
begin
  if v_uid is null then
    raise exception 'not authenticated' using errcode = '42501';
  end if;
  if p_tenant_id is null or p_invitation_id is null or not private.is_platform_admin() then
    return jsonb_build_object('error', 'not_found');
  end if;
  perform 1 from public.tenants t where t.id = p_tenant_id for update;
  if not found or not private.is_platform_admin() or private.active_owner_count(p_tenant_id) > 0 then
    return jsonb_build_object('error', 'not_found');
  end if;

  select * into v_row from public.invitations i
   where i.id = p_invitation_id and i.tenant_id = p_tenant_id and i.role = 'owner' and i.accepted_at is null and i.revoked_at is null
   for update;
  if not found then
    return jsonb_build_object('error', 'not_found');
  end if;
  update public.invitations set revoked_at = now() where id = v_row.id;
  perform private.write_audit(p_tenant_id, v_uid, 'platform_admin', 'platform.first_owner_invitation_revoked', 'invitation', v_row.id, '{}'::jsonb);
  return jsonb_build_object('ok', true);
end;
$$;

revoke all on function public.platform_first_owner_invitation_revoke(uuid, uuid) from public, anon;
grant execute on function public.platform_first_owner_invitation_revoke(uuid, uuid) to authenticated;
