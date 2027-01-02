-- Q190 | Empty a closed business: the database part of "Deleting a closed business" in docs/09-operations.md (ruling Q173,
-- details and case list in factory/briefs/2027-01-02-q190/brief.md). The business stays as an anonymous shell, because audit
-- rows are append-only and billing points at it. Service role only, one business per call, counts unless p_run is true.
-- It cannot be undone.

-- ---------------------------------------------------------------- what happens to each table
-- Every public table with a tenant_id, once. A database test fails when a new table is missing here.
-- ord: removed tables below 50 go before the calls, the others after them.
create function private.tenant_table_groups()
returns table (table_name text, grp text, ord integer)
language sql
immutable
set search_path = ''
as $$
  values
    ('audit_log', 'untouched', 0), ('billing_customers', 'untouched', 0), ('billing_subscriptions', 'untouched', 0),
    ('billing_payments', 'untouched', 0), ('billing_alerts', 'untouched', 0), ('usage_periods', 'untouched', 0),
    ('usage_entries', 'untouched', 0), ('setup_fee_refunds', 'untouched', 0), ('deleted_conversations', 'untouched', 0),
    ('service_held_calls', 'untouched', 0), ('ops_status', 'untouched', 0),
    ('agents', 'blanked', 0), ('calls', 'blanked', 0), ('webhook_inbox', 'blanked', 0), ('receptionist_routing', 'blanked', 0),
    ('text_consents', 'refused', 0), ('text_suppressions', 'refused', 0),
    ('caller_texts', 'removed', 1), ('call_feedback', 'removed', 2), ('tool_calls', 'removed', 3),
    ('conversation_intents', 'removed', 4), ('transcript_turns', 'removed', 5), ('call_recording_outcomes', 'removed', 6),
    ('contact_events', 'removed', 7), ('appointments', 'removed', 8), ('leads', 'removed', 9),
    ('contacts', 'removed', 50), ('notification_deliveries', 'removed', 51), ('notifications', 'removed', 52),
    ('notification_events', 'removed', 53), ('calendar_tokens', 'removed', 54), ('calendar_connections', 'removed', 55),
    ('oauth_states', 'removed', 56), ('staff_appointment_types', 'removed', 57), ('appointment_types', 'removed', 58),
    ('staff', 'removed', 59), ('business_hours', 'removed', 60), ('closed_dates', 'removed', 61),
    ('agent_releases', 'removed', 62), ('knowledge_translations', 'removed', 63), ('knowledge_versions', 'removed', 64),
    ('pricing_rules', 'removed', 65), ('transfer_destinations', 'removed', 66), ('phone_numbers', 'removed', 67),
    ('tool_credentials', 'removed', 68), ('usage_signals', 'removed', 69), ('push_subscriptions', 'removed', 70),
    ('member_text_phones', 'removed', 71), ('notification_prefs', 'removed', 72), ('text_senders', 'removed', 73),
    ('invitations', 'removed', 74), ('receptionist_pauses', 'removed', 75), ('memberships', 'removed', 76);
$$;
revoke all on function private.tenant_table_groups() from public, anon, authenticated;

-- ---------------------------------------------------------------- the unfinished queue rows of one business
-- A finished or dead row has no payload left (inbox_complete, inbox_fail). Stripe rows hold ids only and billing needs them; a
-- forget job holds ids only and must still delete a refused call at the phone service.
create function private.tenant_open_inbox(p_tenant_id uuid)
returns table (id bigint, conversation_id text)
language sql
stable
set search_path = ''
as $$
  select w.id, nullif(split_part(w.dedupe_key, ':', 2), '')
  from public.webhook_inbox w
  where w.state in ('pending', 'failed', 'processing')
    and w.provider = 'phonic'
    and w.payload ->> 'forget' is distinct from 'true'
    and (w.tenant_id = p_tenant_id
         or w.payload ->> 'tenant_id' = p_tenant_id::text
         or exists (select 1 from public.agents a where a.tenant_id = p_tenant_id
                    and a.provider_agent_id = w.payload #>> '{data,conversation,agent,id}')
         or exists (select 1 from public.calls c where c.tenant_id = p_tenant_id
                    and c.provider_conversation_id = split_part(w.dedupe_key, ':', 2))
         or exists (select 1 from public.tool_calls t where t.tenant_id = p_tenant_id
                    and t.provider_conversation_id = split_part(w.dedupe_key, ':', 2))
         or exists (select 1 from public.deleted_conversations d where d.tenant_id = p_tenant_id
                    and d.provider_conversation_id = split_part(w.dedupe_key, ':', 2)));
$$;
revoke all on function private.tenant_open_inbox(uuid) from public, anon, authenticated;

-- ---------------------------------------------------------------- the function
create function public.tenant_empty_service(p_tenant_id uuid, p_run boolean default false, p_disputes_closed boolean default false)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_status public.tenant_status;
  v_refused text[] := '{}';
  v_locked text[] := '{}';
  v_conv text;
  v_kept uuid[];
  v_users uuid[];
  v_tables jsonb := '{}'::jsonb;
  v_shell integer;
  v_deleted integer;
  v_blanked integer;
  v_inbox integer;
  v_total bigint;
  v_n bigint;
  v_result jsonb;
  r record;
begin
  if p_run then
    -- The conversations something may be writing right now, in sorted order, before any row lock (the order of every writer).
    for v_conv in
      select q.x from (
        select i.conversation_id as x from private.tenant_open_inbox(p_tenant_id) i
        union
        select c.provider_conversation_id from public.calls c
        where c.tenant_id = p_tenant_id and c.updated_at > now() - interval '1 day') q
      where q.x is not null order by q.x
    loop
      perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('conversation:' || v_conv, 0));
      v_locked := v_locked || v_conv;
    end loop;
    perform private.billing_lock(p_tenant_id);
    -- A new row of this business waits for this lock (its foreign key) until the end. What was already on its way can still land
    -- after the commit: the count that staff run afterwards finds it.
    perform 1 from public.tenants t where t.id = p_tenant_id for update;
    if exists (select 1 from private.tenant_open_inbox(p_tenant_id) i
               where i.conversation_id is not null and not (i.conversation_id = any (v_locked))) then
      raise exception 'changed while emptying, run again' using errcode = '40001';
    end if;
  end if;

  select t.status into v_status from public.tenants t where t.id = p_tenant_id;
  if not found then
    raise exception 'not_found' using errcode = 'P0002';
  end if;

  -- Reasons to change nothing.
  if v_status <> 'suspended' then
    v_refused := v_refused || 'not_suspended'::text;
  end if;
  if exists (select 1 from public.billing_subscriptions s
             where s.tenant_id = p_tenant_id and s.status not in ('canceled', 'incomplete_expired')) then
    v_refused := v_refused || 'subscription_live'::text;
  end if;
  if exists (select 1 from public.setup_fee_refunds f
             where f.tenant_id = p_tenant_id and f.state not in ('ended_live', 'succeeded', 'canceled', 'not_offered')) then
    v_refused := v_refused || 'refund_open'::text;
  end if;
  -- billing_payments has the first payment only: a dispute on a later charge leaves no trace but its alert.
  if p_disputes_closed is not true
     and (exists (select 1 from public.billing_payments p where p.tenant_id = p_tenant_id and p.disputed)
          or exists (select 1 from public.billing_alerts a
                     where a.tenant_id = p_tenant_id and a.dedupe_key like 'alert:dispute\_opened:%')) then
    v_refused := v_refused || 'dispute'::text;
  end if;
  if exists (select 1 from public.text_consents c where c.tenant_id = p_tenant_id)
     or exists (select 1 from public.text_suppressions s where s.tenant_id = p_tenant_id)
     -- a text that is still waiting in the queue may be a stop
     or exists (select 1 from public.webhook_inbox w join public.text_senders s
                  on s.tenant_id = p_tenant_id and s.messaging_service_sid = w.payload ->> 'messaging_service_sid'
                where w.provider = 'twilio' and w.state in ('pending', 'failed', 'processing')) then
    v_refused := v_refused || 'text_proof'::text;
  end if;
  if exists (select 1 from public.member_text_phones m where m.tenant_id = p_tenant_id
             and (exists (select 1 from public.text_consents c where c.tenant_id is null and c.phone_e164 = m.phone_e164)
                  or exists (select 1 from public.text_suppressions s where s.tenant_id is null and s.phone_e164 = m.phone_e164)))
     or exists (select 1 from public.text_consents c join public.memberships m on m.user_id = c.user_id
                where c.tenant_id is null and m.tenant_id = p_tenant_id) then
    v_refused := v_refused || 'member_text_proof'::text;
  end if;

  -- What there is to do.
  for r in select g.table_name from private.tenant_table_groups() g where g.grp = 'removed' order by g.ord loop
    execute format('select count(*) from public.%I where tenant_id = $1', r.table_name) into v_n using p_tenant_id;
    if v_n > 0 then
      v_tables := v_tables || jsonb_build_object(r.table_name, v_n);
    end if;
  end loop;
  select coalesce(array_agg(m.user_id order by m.user_id), '{}') into v_users
    from public.memberships m where m.tenant_id = p_tenant_id;
  -- Calls that stay as an empty entry, as in contact_delete_records: usage or a refund points at it, or it is a finished call
  -- the billing job may not have booked yet.
  select coalesce(array_agg(c.id), '{}') into v_kept
    from public.calls c
    where c.tenant_id = p_tenant_id
      and (exists (select 1 from public.usage_entries u where u.tenant_id = p_tenant_id and u.call_id = c.id)
           or exists (select 1 from public.setup_fee_refunds f where f.tenant_id = p_tenant_id and f.first_real_call_id = c.id)
           or (c.status = 'completed' and c.duration_seconds is not null and c.started_at is not null
               and exists (select 1 from public.billing_subscriptions s
                           where s.tenant_id = p_tenant_id and s.usage_start_at is not null and c.started_at >= s.usage_start_at
                             and s.status not in ('incomplete', 'incomplete_expired'))));
  select count(*) filter (where not (c.id = any (v_kept))),
         count(*) filter (where c.id = any (v_kept)
           and (c.recording_state <> 'deleted' or c.caller_withheld or c.urgency <> 'normal'
                or num_nonnulls(c.caller_e164, c.dialed_e164, c.transferred_to_e164, c.summary, c.audio_object_key, c.contact_id,
                                c.follow_up_need) > 0))
    into v_deleted, v_blanked
    from public.calls c where c.tenant_id = p_tenant_id;
  select count(*) into v_inbox from private.tenant_open_inbox(p_tenant_id);
  -- The shell: the business, its agents, the forward number the routing job saw.
  select (select count(*) from public.tenants t where t.id = p_tenant_id
            and (t.name <> 'Closed business' or t.voicemail_number is not null
                 or t.slug <> 'closed-' || replace(t.id::text, '-', '')))
       + (select count(*) from public.agents a where a.tenant_id = p_tenant_id
            and (a.name <> 'Closed business' or a.publishing_release_id is not null))
       + (select count(*) from public.receptionist_routing o where o.tenant_id = p_tenant_id and o.observed_forward_to is not null)
    into v_shell;
  select coalesce(sum(value::bigint), 0) + v_deleted + v_blanked + v_inbox + v_shell into v_total
    from jsonb_each_text(v_tables);

  v_result := jsonb_build_object(
    'ran', p_run is true and cardinality(v_refused) = 0, 'refused', to_jsonb(v_refused), 'total', v_total, 'tables', v_tables,
    'calls_deleted', v_deleted, 'calls_blanked', v_blanked, 'inbox_cleared', v_inbox, 'user_ids', to_jsonb(v_users));
  if p_run is not true or cardinality(v_refused) > 0 or v_total = 0 then
    return v_result;
  end if;

  -- Every conversation is remembered first, so a late event, a replay or a tool call cannot bring one back.
  insert into public.deleted_conversations (tenant_id, provider_conversation_id)
    select distinct p_tenant_id, q.x from (
      select c.provider_conversation_id as x from public.calls c where c.tenant_id = p_tenant_id
      union all select t.provider_conversation_id from public.tool_calls t where t.tenant_id = p_tenant_id
      union all select i.provider_conversation_id from public.conversation_intents i where i.tenant_id = p_tenant_id
      union all select l.source_conversation_id from public.leads l where l.tenant_id = p_tenant_id
      union all select a.source_conversation_id from public.appointments a where a.tenant_id = p_tenant_id
      union all select e.provider_conversation_id from public.notification_events e where e.tenant_id = p_tenant_id
      union all select o.conversation_id from private.tenant_open_inbox(p_tenant_id) o) q
    where q.x is not null
    on conflict do nothing;
  update public.webhook_inbox w
  set state = 'processed', processed_at = now(), locked_until = null, claim_token = null, last_error = null,
      payload = jsonb_build_object('event_type', w.event_type, 'scrubbed', true)
  where w.id in (select i.id from private.tenant_open_inbox(p_tenant_id) i);

  for r in select g.table_name from private.tenant_table_groups() g where g.grp = 'removed' and g.ord < 50 order by g.ord loop
    execute format('delete from public.%I where tenant_id = $1', r.table_name) using p_tenant_id;
  end loop;
  update public.calls c
  set caller_e164 = null, caller_withheld = false, dialed_e164 = null, transferred_to_e164 = null, summary = null,
      audio_object_key = null, recording_state = 'deleted', contact_id = null, follow_up_status = 'done', follow_up_need = null,
      urgency = 'normal', has_full_snapshot = true
  where c.tenant_id = p_tenant_id and c.id = any (v_kept);
  delete from public.calls c where c.tenant_id = p_tenant_id and not (c.id = any (v_kept));
  for r in select g.table_name from private.tenant_table_groups() g where g.grp = 'removed' and g.ord >= 50 order by g.ord loop
    execute format('delete from public.%I where tenant_id = $1', r.table_name) using p_tenant_id;
  end loop;

  update public.receptionist_routing set observed_forward_to = null where tenant_id = p_tenant_id;
  update public.agents set name = 'Closed business', publishing_release_id = null where tenant_id = p_tenant_id;
  -- signed_up_by stays (Q101), and so does the suspended status: the holding line depends on it.
  update public.tenants set name = 'Closed business', slug = 'closed-' || replace(id::text, '-', ''), voicemail_number = null
    where id = p_tenant_id;

  perform private.write_audit(p_tenant_id, null, 'service', 'tenant.emptied', 'tenant', p_tenant_id,
    (v_result - 'user_ids' - 'refused' - 'ran') || jsonb_build_object('disputes_closed', p_disputes_closed is true));
  return v_result;
end;
$$;
revoke all on function public.tenant_empty_service(uuid, boolean, boolean) from public, anon, authenticated;
grant execute on function public.tenant_empty_service(uuid, boolean, boolean) to service_role;
