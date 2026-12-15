-- P50 publish and roll back a release. Service role only. The push to Phonic happens in the application under a per-agent
-- lease (job_leases, name 'agent-publish:<agent id>'); these two functions are the only writers of the outcome.
--  * agent_release_mark_published_service: in ONE transaction marks the release published, supersedes the previous published
--    one and bumps agents.published_version. It needs the live lease (fencing: an expired or foreign lease is refused), locks
--    the agent row first, and is a no-op that returns the version when the release is already published.
--  * agent_release_publish_failed_service: an audit row only (ids and a reason code). The release keeps its status, so a
--    retry is possible; nothing is ever shown as published because of a failed attempt.

create or replace function public.agent_release_mark_published_service(p_tenant_id uuid, p_release_id uuid, p_lease uuid)
returns integer
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_agent uuid;
  v_status text;
  v_version integer;
begin
  select r.agent_id into v_agent from public.agent_releases r where r.id = p_release_id and r.tenant_id = p_tenant_id;
  if not found then
    raise exception 'not_found' using errcode = 'P0002';
  end if;
  -- Lock the parent first, then re-read the release (L-017).
  perform 1 from public.agents a where a.id = v_agent and a.tenant_id = p_tenant_id for update;
  select r.status into v_status from public.agent_releases r
  where r.id = p_release_id and r.tenant_id = p_tenant_id and r.agent_id = v_agent for update;
  if not found then
    raise exception 'not_found' using errcode = 'P0002';
  end if;
  if p_lease is null or not exists (
    select 1 from public.job_leases l where l.name = 'agent-publish:' || v_agent::text and l.token = p_lease and l.until > now()
  ) then
    raise exception 'lease_lost' using errcode = '55P03';
  end if;
  if v_status = 'published' then
    select a.published_version into v_version from public.agents a where a.id = v_agent and a.tenant_id = p_tenant_id;
    return v_version;
  end if;
  if v_status not in ('approved', 'superseded') then
    raise exception 'not_publishable' using errcode = '55000';
  end if;
  update public.agent_releases set status = 'superseded'
  where tenant_id = p_tenant_id and agent_id = v_agent and status = 'published' and id <> p_release_id;
  update public.agent_releases set status = 'published' where id = p_release_id and tenant_id = p_tenant_id;
  update public.agents set published_version = coalesce(published_version, 0) + 1
  where id = v_agent and tenant_id = p_tenant_id
  returning published_version into v_version;
  perform private.write_audit(p_tenant_id, null, 'service', 'agent_release.published', 'agent_release', p_release_id,
    jsonb_build_object('agent_id', v_agent, 'version', v_version, 'from_status', v_status));
  return v_version;
end;
$$;

create or replace function public.agent_release_publish_failed_service(p_tenant_id uuid, p_release_id uuid, p_reason text)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_agent uuid;
begin
  if p_reason is null or p_reason !~ '^[a-z_]{1,40}$' then
    raise exception 'invalid_reason' using errcode = '22023';
  end if;
  select r.agent_id into v_agent from public.agent_releases r where r.id = p_release_id and r.tenant_id = p_tenant_id;
  if not found then
    raise exception 'not_found' using errcode = 'P0002';
  end if;
  perform private.write_audit(p_tenant_id, null, 'service', 'agent_release.publish_failed', 'agent_release', p_release_id,
    jsonb_build_object('agent_id', v_agent, 'reason', p_reason));
  return true;
end;
$$;

revoke all on function public.agent_release_mark_published_service(uuid, uuid, uuid) from public, anon, authenticated;
revoke all on function public.agent_release_publish_failed_service(uuid, uuid, text) from public, anon, authenticated;
grant execute on function public.agent_release_mark_published_service(uuid, uuid, uuid) to service_role;
grant execute on function public.agent_release_publish_failed_service(uuid, uuid, text) to service_role;
