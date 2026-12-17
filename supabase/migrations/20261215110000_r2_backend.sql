-- Round 2 backend fixes.
--  Q77  first_real_call: an unprocessed Phonic inbox row of no business (inbox_enqueue never sets tenant_id; only the processor does,
--       after it resolves the agent) may be this business's call, so it makes the record not complete, from the business's creation.
--       recording.copy jobs are left out (queued only after a call row exists). Reconcile cursor clause and facts_key unchanged.
--  Q78  pricing_rule_approve and knowledge_publish carry what the owner's screen showed (the row's updated_at, the draft revision);
--       a row changed since is 55006 stale_version, the knowledge save's wording.
--  Q79  book_visit: a refused or failed answer runs again on the same call (the visit hold key keeps a re-run safe); ok and pending replay.
--  Q81  one partial index for the confirmed-visit audit lookup in visits_booked and platform_pilot_review.

-- ---------------------------------------------------------------- Q77
-- none: nothing to look at and the record is complete. unknown: everything else. "live" is never answered.
-- Complete: no unprocessed Phonic inbox row of this business or of no business since the business was created (recording.copy jobs
-- excluded), and every agent project has a reconcile cursor at or after the window end. facts_key changes when a call arrives,
-- changes or goes, or the amount changes.
create or replace function private.first_real_call(p_tenant_id uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  r public.setup_fee_refunds;
  v_cand uuid[];
  v_und uuid[];
  v_del integer;
  v_complete boolean;
  v_result text;
begin
  select f.* into r from public.setup_fee_refunds f where f.tenant_id = p_tenant_id;
  if not found then
    return jsonb_build_object('result', 'unknown');
  end if;
  select coalesce(array_agg(x.call_id order by x.sort_at, x.call_id) filter (where x.class = 'candidate'), '{}'),
         coalesce(array_agg(x.call_id order by x.sort_at, x.call_id) filter (where x.class = 'undecided'), '{}')
    into v_cand, v_und
  from private.first_real_call_candidates(p_tenant_id) x;
  select count(*)::int into v_del
  from public.deleted_conversations d
  where d.tenant_id = p_tenant_id
    and not exists (select 1 from public.calls c where c.provider = d.provider and c.provider_conversation_id = d.provider_conversation_id);
  v_complete := not exists (select 1 from public.webhook_inbox w
                            where w.provider = 'phonic' and w.state <> 'processed' and w.event_type <> 'recording.copy'
                              and (w.tenant_id = p_tenant_id or w.tenant_id is null)
                              and w.received_at >= (select t.created_at from public.tenants t where t.id = p_tenant_id))
    and not exists (select 1 from public.agents a
                    where a.tenant_id = p_tenant_id
                      and not exists (select 1 from public.provider_sync_state s
                                      where s.provider = 'phonic' and s.scope = 'conversations:' || a.provider_project_id
                                        and s.cursor_at >= r.window_ends_at));
  v_result := case when cardinality(v_cand) = 0 and cardinality(v_und) = 0 and v_del = 0 and v_complete then 'none' else 'unknown' end;
  return jsonb_build_object('result', v_result, 'candidates', to_jsonb(v_cand), 'undecided', to_jsonb(v_und), 'deleted', v_del,
    'complete', v_complete,
    'facts_key', md5(concat_ws('|', v_result, array_to_string(v_cand, ','), array_to_string(v_und, ','), v_del, r.amount_cents)));
end;
$$;

-- ---------------------------------------------------------------- Q78
drop function public.pricing_rule_approve(uuid, uuid);
create function public.pricing_rule_approve(p_tenant_id uuid, p_rule_id uuid, p_expected_updated_at timestamptz)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid uuid := auth.uid();
  v_rule public.pricing_rules;
  v_retired uuid[];
begin
  if v_uid is null then
    raise exception 'not authenticated' using errcode = '42501';
  end if;
  if not private.has_role(p_tenant_id, array['owner']::public.member_role[]) then
    raise exception 'not_allowed' using errcode = '42501';
  end if;
  select * into v_rule from public.pricing_rules r where r.id = p_rule_id and r.tenant_id = p_tenant_id for update;
  if not found then
    raise exception 'not_found' using errcode = 'P0002';
  end if;
  -- Already approved: a retry after a lost response answers true (approving bumped updated_at, so the stale check comes after).
  if v_rule.status = 'approved' then
    return true;
  end if;
  -- A deleted (retired) draft is gone, whatever its updated_at now says: that answer comes before the stale check.
  if v_rule.status <> 'draft' then
    raise exception 'not_draft' using errcode = '55000';
  end if;
  -- The figures the owner saw: a row edited since (a manager saves a draft in place) is not approved unseen.
  if v_rule.updated_at is distinct from p_expected_updated_at then
    raise exception 'stale_version' using errcode = '55006';
  end if;
  with r as (
    update public.pricing_rules set status = 'retired'
    where tenant_id = p_tenant_id and service_key = v_rule.service_key and valid_from = v_rule.valid_from
      and status = 'approved' and id <> p_rule_id
    returning id)
  select coalesce(array_agg(id), '{}') into v_retired from r;
  update public.pricing_rules set status = 'approved', approved_by = v_uid, approved_at = now()
  where id = p_rule_id and tenant_id = p_tenant_id;
  perform private.write_audit(p_tenant_id, v_uid, 'user', 'pricing_rule.approved', 'pricing_rule', p_rule_id,
    jsonb_build_object('service_key', v_rule.service_key, 'retired', v_retired));
  return true;
end;
$$;
revoke all on function public.pricing_rule_approve(uuid, uuid, timestamptz) from public, anon;
grant execute on function public.pricing_rule_approve(uuid, uuid, timestamptz) to authenticated;

drop function public.knowledge_publish(uuid);
create function public.knowledge_publish(p_tenant_id uuid, p_expected_revision integer, p_expected_draft_id uuid)
returns integer
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid uuid := auth.uid();
  v_draft public.knowledge_versions;
  v_old uuid;
begin
  if v_uid is null then
    raise exception 'not authenticated' using errcode = '42501';
  end if;
  if not private.has_role(p_tenant_id, array['owner']::public.member_role[]) then
    raise exception 'not_allowed' using errcode = '42501';
  end if;
  perform pg_advisory_xact_lock(hashtextextended('knowledge:' || p_tenant_id::text, 0));
  select * into v_draft from public.knowledge_versions k
  where k.tenant_id = p_tenant_id and k.status = 'draft' for update;
  if not found then
    raise exception 'no_draft' using errcode = 'P0002';
  end if;
  -- The draft the owner saw: one a manager saved again since is not published unseen. The id too: a discarded draft's
  -- replacement restarts at revision 1.
  if v_draft.revision is distinct from p_expected_revision or v_draft.id is distinct from p_expected_draft_id then
    raise exception 'stale_version' using errcode = '55006';
  end if;
  perform private.knowledge_validate(v_draft.content);

  update public.knowledge_versions set status = 'archived'
  where tenant_id = p_tenant_id and status = 'published'
  returning id into v_old;
  update public.knowledge_versions
  set status = 'published', published_at = now(), published_by = v_uid
  where id = v_draft.id and tenant_id = p_tenant_id;
  perform private.write_audit(p_tenant_id, v_uid, 'user', 'knowledge.published', 'knowledge_version', v_draft.id,
    jsonb_build_object('version', v_draft.version, 'replaced', v_old));
  return v_draft.version;
end;
$$;
revoke all on function public.knowledge_publish(uuid, integer, uuid) from public, anon;
grant execute on function public.knowledge_publish(uuid, integer, uuid) to authenticated;

-- ---------------------------------------------------------------- Q79
-- Verbatim from 20261215060000_call_tools_fixes.sql except the reopen rule: a finished book_visit whose answer was a refusal
-- (unavailable, needs_info) opens again like an error. A confirmed (ok) or pending answer is still replayed, never run twice;
-- a re-run lands on the same visit through the hold key anyway.
create or replace function public.tool_call_begin_service(
  p_tenant_id uuid, p_conversation_id text, p_tool text, p_request_key text, p_lang text, p_topic text)
returns table (id uuid, existing_result jsonb, is_new boolean)
language plpgsql
security definer
set search_path = ''
as $$
#variable_conflict use_column
declare
  v_id uuid;
begin
  if p_conversation_id is null or char_length(p_conversation_id) not between 1 and 200
     or p_request_key is null or char_length(p_request_key) not between 1 and 200
     or p_tool is null or p_tool not in ('knowledge', 'pricing', 'lead', 'callback', 'emergency', 'check_availability', 'book_visit')
     or p_lang is null or p_lang not in ('en', 'es') then
    raise exception 'invalid_tool_call' using errcode = '22023';
  end if;
  insert into public.tool_calls as t (tenant_id, provider_conversation_id, tool, request_key, lang, topic)
  values (p_tenant_id, p_conversation_id, p_tool, p_request_key, p_lang, left(p_topic, 40))
  on conflict (tenant_id, provider_conversation_id, tool, request_key) do nothing
  returning t.id into v_id;
  if v_id is null then
    update public.tool_calls t
    set status = null, reason = null, result = null, duration_ms = null, completed_at = null
    where t.tenant_id = p_tenant_id and t.provider_conversation_id = p_conversation_id
      and t.tool = p_tool and t.request_key = p_request_key
      and t.completed_at is not null
      and (t.status = 'error'
           or (p_tool = 'check_availability' and t.completed_at < now() - interval '60 seconds')
           or (p_tool = 'book_visit' and t.status in ('unavailable', 'needs_info')))
    returning t.id into v_id;
  end if;
  if v_id is not null then
    return query select v_id, null::jsonb, true;
    return;
  end if;
  return query
    select t.id, t.result, false from public.tool_calls t
    where t.tenant_id = p_tenant_id and t.provider_conversation_id = p_conversation_id
      and t.tool = p_tool and t.request_key = p_request_key;
end;
$$;

-- ---------------------------------------------------------------- Q81
create index audit_log_appointment_confirmed_idx on public.audit_log (tenant_id, resource_id) where action = 'appointment.confirmed';
