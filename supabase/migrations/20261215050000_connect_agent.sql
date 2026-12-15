-- P51 connect a phone number and a Phonic agent to a business. Service role only.
--  * agents.provider_project_name: the project NAME the conversation list sends as `project` (provider_project_id holds the id
--    that conversations and webhooks carry). Null for rows made before this: the list then sends the id as before.
--  * phone_numbers.agent_id: the agent the number reaches, composite foreign key (tenant_id, agent_id), one number per agent.
--    public_number becomes nullable: the number connected here is OUR line (forwarding_did); the business's own public number
--    is saved by the owner and may not exist yet.
--  * agent_connect_revoke_service: revokes the agent's live tool credentials. The connect step calls it BEFORE it writes the
--    secret into the business's tools, so a half-finished connect leaves no live credential and publishing is refused.
--  * agent_connect_service: in ONE transaction, with the business row and its agent row locked first, activates the agent row
--    (a draft keeps its id; an active one is never replaced, only its number moves, or its connection is repaired), links the
--    number (this agent's row, else the business's oldest unlinked row, whatever it held), stores the tool secret's hash through
--    tool_credential_rotate_service, and writes an audit row holding ids only. Both functions need the live per-business lease
--    'agent-connect:<tenant id>' (fencing, as the publish functions do): a stalled first connect cannot finish after a second one.
--  * agent_release_mark_published_service (from 20261215040000, which is already applied elsewhere and must not change) is replaced
--    here: marking a release that is already published (the owner's roll back after an unfinished publish) now writes an
--    'agent_release.resend_finished' audit row (ids and the version only). Everything else in it is unchanged.
--  * tool_credential_lookup_service now reports a credential of a DISABLED agent as revoked, so tool calls to it are refused.
alter table public.agents add column provider_project_name text check (provider_project_name is null or char_length(provider_project_name) between 1 and 200);
alter table public.phone_numbers alter column public_number drop not null;
alter table public.phone_numbers add column agent_id uuid;
alter table public.phone_numbers add constraint phone_numbers_agent_fk foreign key (tenant_id, agent_id) references public.agents (tenant_id, id);
create unique index phone_numbers_agent_uidx on public.phone_numbers (agent_id) where agent_id is not null;

create or replace function public.tool_credential_lookup_service(p_agent_id uuid)
returns table (tenant_id uuid, secret_hash text, revoked boolean)
language sql
stable
security definer
set search_path = ''
as $$
  select c.tenant_id, c.secret_hash, (c.revoked or a.status = 'disabled')
  from public.tool_credentials c
  join public.agents a on a.id = c.agent_id and a.tenant_id = c.tenant_id
  where c.agent_id = p_agent_id
  order by c.seq desc;
$$;

create or replace function public.agent_connect_revoke_service(p_tenant_id uuid, p_agent_id uuid, p_lease uuid, p_actor uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  perform 1 from public.agents a where a.id = p_agent_id and a.tenant_id = p_tenant_id for update;
  if not found then
    raise exception 'not_found' using errcode = 'P0002';
  end if;
  if p_lease is null or not exists (
    select 1 from public.job_leases l where l.name = 'agent-connect:' || p_tenant_id::text and l.token = p_lease and l.until > now()
  ) then
    raise exception 'lease_lost' using errcode = '55P03';
  end if;
  update public.tool_credentials set revoked = true where tenant_id = p_tenant_id and agent_id = p_agent_id and not revoked;
  perform private.write_audit(p_tenant_id, p_actor, case when p_actor is null then 'service' else 'platform_admin' end,
    'tool_credential.revoked', 'agent', p_agent_id, jsonb_build_object('agent_id', p_agent_id));
end;
$$;

create or replace function public.agent_connect_service(
  p_tenant_id uuid, p_agent_id uuid, p_provider_project text, p_provider_project_name text, p_provider_agent_id text,
  p_number text, p_secret_hash text, p_actor uuid, p_lease uuid)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_agent public.agents;
  v_row public.phone_numbers;
  v_number_id uuid;
  v_credential uuid;
  v_state text;
begin
  if p_number is null or p_number !~ '^\+[1-9][0-9]{6,14}$' then
    raise exception 'invalid_number' using errcode = '22023';
  end if;
  if p_provider_project is null or char_length(p_provider_project) not between 1 and 200
     or p_provider_agent_id is null or char_length(p_provider_agent_id) not between 1 and 200
     or (p_provider_project_name is not null and char_length(p_provider_project_name) not between 1 and 200) then
    raise exception 'invalid_provider_ids' using errcode = '22023';
  end if;
  if p_secret_hash is not null and p_secret_hash !~ '^[0-9a-f]{64}$' then
    raise exception 'invalid_hash' using errcode = '22023';
  end if;
  -- Parent first (L-017). NO KEY UPDATE serialises two connects without blocking other writers' foreign keys.
  perform 1 from public.tenants t where t.id = p_tenant_id for no key update;
  if not found then
    raise exception 'not_found' using errcode = 'P0002';
  end if;
  if p_lease is null or not exists (
    select 1 from public.job_leases l where l.name = 'agent-connect:' || p_tenant_id::text and l.token = p_lease and l.until > now()
  ) then
    raise exception 'lease_lost' using errcode = '55P03';
  end if;
  select * into v_agent from public.agents a
  where a.tenant_id = p_tenant_id and a.provider = 'phonic' order by a.created_at, a.id limit 1 for update;
  if found then
    if v_agent.id <> p_agent_id then
      raise exception 'agent_conflict' using errcode = '22023';
    end if;
    if v_agent.status = 'disabled' then
      raise exception 'not_connectable' using errcode = '55000';
    end if;
    if v_agent.status = 'active' and (v_agent.provider_agent_id <> p_provider_agent_id
        or v_agent.provider_project_id <> p_provider_project) then
      raise exception 'already_active' using errcode = '55000';
    end if;
  elsif exists (select 1 from public.agents a where a.id = p_agent_id) then
    raise exception 'agent_conflict' using errcode = '22023';
  end if;
  if (v_agent.id is null or v_agent.status = 'draft') and p_secret_hash is null then
    raise exception 'invalid_hash' using errcode = '22023';
  end if;
  if exists (select 1 from public.agents a where a.provider = 'phonic' and a.provider_agent_id = p_provider_agent_id and a.id <> p_agent_id) then
    raise exception 'agent_taken' using errcode = '22023';
  end if;

  begin
    if v_agent.id is null then
      insert into public.agents (id, tenant_id, provider_project_id, provider_project_name, provider_agent_id, name, status)
      values (p_agent_id, p_tenant_id, p_provider_project, p_provider_project_name, p_provider_agent_id, 'receptionist', 'active');
      v_state := 'connected';
    elsif v_agent.status = 'draft' then
      update public.agents set provider_project_id = p_provider_project, provider_project_name = p_provider_project_name,
        provider_agent_id = p_provider_agent_id, status = 'active'
      where id = p_agent_id and tenant_id = p_tenant_id;
      v_state := 'connected';
    else
      v_state := case when p_secret_hash is null then 'number_changed' else 'repaired' end;
    end if;
  exception when unique_violation then
    raise exception 'agent_taken' using errcode = '22023';
  end;

  -- The number: this agent's row, else the business's oldest row not linked to an agent yet (whatever forwarding number it
  -- held: the same number then works and the forwarding page shows the new one), else a new row.
  select * into v_row from public.phone_numbers p where p.tenant_id = p_tenant_id and p.agent_id = p_agent_id for update;
  if not found then
    select * into v_row from public.phone_numbers p
    where p.tenant_id = p_tenant_id and p.agent_id is null order by p.created_at, p.id limit 1 for update;
  end if;
  if v_row.public_number = p_number
     or exists (select 1 from public.phone_numbers p where (p.public_number = p_number or p.forwarding_did = p_number)
                and (v_row.id is null or p.id <> v_row.id)) then
    raise exception 'number_unavailable' using errcode = '22023';
  end if;
  begin
    if v_row.id is null then
      insert into public.phone_numbers (tenant_id, public_number, forwarding_did, agent_id)
      values (p_tenant_id, null, p_number, p_agent_id) returning id into v_number_id;
    else
      update public.phone_numbers set forwarding_did = p_number, agent_id = p_agent_id
      where id = v_row.id and tenant_id = p_tenant_id returning id into v_number_id;
    end if;
  exception when unique_violation then
    raise exception 'number_unavailable' using errcode = '22023';
  end;

  if p_secret_hash is not null then
    v_credential := public.tool_credential_rotate_service(p_tenant_id, p_agent_id, p_secret_hash, p_actor);
  end if;
  perform private.write_audit(p_tenant_id, p_actor, case when p_actor is null then 'service' else 'platform_admin' end,
    case v_state when 'connected' then 'agent.connected' when 'repaired' then 'agent.repaired' else 'agent.number_changed' end, 'agent', p_agent_id,
    jsonb_build_object('agent_id', p_agent_id, 'phone_number_id', v_number_id, 'credential_id', v_credential));
  return jsonb_build_object('state', v_state, 'agent_id', p_agent_id, 'number_id', v_number_id);
end;
$$;

revoke all on function public.agent_connect_service(uuid, uuid, text, text, text, text, text, uuid, uuid) from public, anon, authenticated;
grant execute on function public.agent_connect_service(uuid, uuid, text, text, text, text, text, uuid, uuid) to service_role;
revoke all on function public.agent_connect_revoke_service(uuid, uuid, uuid, uuid) from public, anon, authenticated;
grant execute on function public.agent_connect_revoke_service(uuid, uuid, uuid, uuid) to service_role;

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
    perform private.write_audit(p_tenant_id, p_actor, case when p_actor is null then 'service' else 'user' end,
      'agent_release.resend_finished', 'agent_release', p_release_id,
      jsonb_build_object('agent_id', v_agent, 'version', v_version));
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
