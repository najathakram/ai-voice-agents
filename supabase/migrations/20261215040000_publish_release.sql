-- P50 publish and roll back a release. Service role only. The push to Phonic happens in the application under a per-agent
-- lease (job_leases, name 'agent-publish:<agent id>'); these functions are the only writers of the outcome.
--  * agents.publishing_release_id: a durable marker saved BEFORE the first Phonic write and cleared only by the mark function.
--    While it is set an update has started and not finished (a failed push, a crash, a function time limit): the screen says
--    so and makes no claim about what callers hear. Failures never clear it.
--  * agent_release_publish_begin_service: sets the marker (needs the live lease, locks the agent first).
--  * agent_release_mark_published_service: in ONE transaction marks the release published, supersedes the previous one, bumps
--    agents.published_version and clears the marker. Needs the live lease (fencing), locks the agent row first, and is a no-op
--    that returns the version (and clears the marker) when the release is already published.
--    The begin function also accepts a published release: an owner's roll back after an unfinished publish sends it again.
--  * agent_release_publish_failed_service: an audit row only (ids and a reason code); the marker stays.
--  * tool_knowledge_service: the knowledge a call is answered from: the version linked to the agent's published release, and the
--    published knowledge row only when that agent has no published release (so publishing facts does not reach callers until
--    Publish, and a roll back restores the facts too).
-- p_actor is the owner who acted (checked as an active owner of the tenant); null only for a system caller.

alter table public.agents add column publishing_release_id uuid;

create or replace function public.agent_release_publish_begin_service(p_tenant_id uuid, p_release_id uuid, p_lease uuid, p_actor uuid)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_agent uuid;
begin
  select r.agent_id into v_agent from public.agent_releases r where r.id = p_release_id and r.tenant_id = p_tenant_id;
  if not found then
    raise exception 'not_found' using errcode = 'P0002';
  end if;
  if p_actor is not null and not exists (
    select 1 from public.memberships m where m.tenant_id = p_tenant_id and m.user_id = p_actor and m.role = 'owner' and m.active
  ) then
    raise exception 'not_allowed' using errcode = '42501';
  end if;
  perform 1 from public.agents a where a.id = v_agent and a.tenant_id = p_tenant_id for update;
  if p_lease is null or not exists (
    select 1 from public.job_leases l where l.name = 'agent-publish:' || v_agent::text and l.token = p_lease and l.until > now()
  ) then
    raise exception 'lease_lost' using errcode = '55P03';
  end if;
  if not exists (
    select 1 from public.agent_releases r
    where r.id = p_release_id and r.tenant_id = p_tenant_id and r.agent_id = v_agent and r.status in ('approved', 'superseded', 'published')
  ) then
    raise exception 'not_publishable' using errcode = '55000';
  end if;
  update public.agents set publishing_release_id = p_release_id where id = v_agent and tenant_id = p_tenant_id;
  perform private.write_audit(p_tenant_id, p_actor, case when p_actor is null then 'service' else 'user' end,
    'agent_release.publish_started', 'agent_release', p_release_id, jsonb_build_object('agent_id', v_agent));
  return true;
end;
$$;

create or replace function public.agent_release_mark_published_service(p_tenant_id uuid, p_release_id uuid, p_lease uuid, p_actor uuid)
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
  if p_actor is not null and not exists (
    select 1 from public.memberships m where m.tenant_id = p_tenant_id and m.user_id = p_actor and m.role = 'owner' and m.active
  ) then
    raise exception 'not_allowed' using errcode = '42501';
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
    -- Sent again (the owner's roll back after an unfinished publish): the same release stays published, the marker clears.
    update public.agents set publishing_release_id = null where id = v_agent and tenant_id = p_tenant_id
    returning published_version into v_version;
    return v_version;
  end if;
  if v_status not in ('approved', 'superseded') then
    raise exception 'not_publishable' using errcode = '55000';
  end if;
  update public.agent_releases set status = 'superseded'
  where tenant_id = p_tenant_id and agent_id = v_agent and status = 'published' and id <> p_release_id;
  update public.agent_releases set status = 'published' where id = p_release_id and tenant_id = p_tenant_id;
  update public.agents set published_version = coalesce(published_version, 0) + 1, publishing_release_id = null
  where id = v_agent and tenant_id = p_tenant_id
  returning published_version into v_version;
  perform private.write_audit(p_tenant_id, p_actor, case when p_actor is null then 'service' else 'user' end,
    'agent_release.published', 'agent_release', p_release_id,
    jsonb_build_object('agent_id', v_agent, 'version', v_version, 'from_status', v_status));
  return v_version;
end;
$$;

create or replace function public.agent_release_publish_failed_service(p_tenant_id uuid, p_release_id uuid, p_reason text, p_actor uuid)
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
  if p_actor is not null and not exists (
    select 1 from public.memberships m where m.tenant_id = p_tenant_id and m.user_id = p_actor and m.active
  ) then
    raise exception 'not_allowed' using errcode = '42501';
  end if;
  perform private.write_audit(p_tenant_id, p_actor, case when p_actor is null then 'service' else 'user' end,
    'agent_release.publish_failed', 'agent_release', p_release_id, jsonb_build_object('agent_id', v_agent, 'reason', p_reason));
  return true;
end;
$$;

create or replace function public.tool_knowledge_service(p_tenant_id uuid, p_agent_id uuid)
returns table (version integer, content jsonb, published_at timestamptz)
language sql
stable
security definer
set search_path = ''
as $$
  select kv.version, kv.content, kv.published_at
  from public.knowledge_versions kv
  where kv.tenant_id = p_tenant_id
    and kv.id = coalesce(
      (select r.knowledge_version_id from public.agent_releases r
       where r.tenant_id = p_tenant_id and r.agent_id = p_agent_id and r.status = 'published'),
      (select k.id from public.knowledge_versions k where k.tenant_id = p_tenant_id and k.status = 'published'))
$$;

revoke all on function public.agent_release_publish_begin_service(uuid, uuid, uuid, uuid) from public, anon, authenticated;
revoke all on function public.agent_release_mark_published_service(uuid, uuid, uuid, uuid) from public, anon, authenticated;
revoke all on function public.agent_release_publish_failed_service(uuid, uuid, text, uuid) from public, anon, authenticated;
revoke all on function public.tool_knowledge_service(uuid, uuid) from public, anon, authenticated;
grant execute on function public.agent_release_publish_begin_service(uuid, uuid, uuid, uuid) to service_role;
grant execute on function public.agent_release_mark_published_service(uuid, uuid, uuid, uuid) to service_role;
grant execute on function public.agent_release_publish_failed_service(uuid, uuid, text, uuid) to service_role;
grant execute on function public.tool_knowledge_service(uuid, uuid) to service_role;
