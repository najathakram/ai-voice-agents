-- Q55/Q56/Q59 + P58 leftovers: deleted calls stay deleted, a dead event with no business alerts the platform admin.
--
-- Q56. contact_delete_records removed a call without a trace, so the phone service's list (the reconcile pass), a replayed
-- webhook, a late analysis, or a tool call for the same conversation made the call, the customer and the transcript again.
-- Now every deleted conversation is remembered in public.deleted_conversations (provider, opaque conversation id, tenant, when:
-- no caller data). This smaller marker was chosen over keeping a blank call row for every deletion because the P55 guarantees
-- (plain calls are gone, counts, recordings) stay as they are and it also covers a conversation that has no call row yet.
--   * apply_call_snapshot (ingest, reconcile rows, analysis, transfer, recordings follow from the call row) returns null and
--     writes nothing for a remembered conversation; process.ts completes such an event without a retry.
--   * A BEFORE INSERT backstop on calls, tool_calls, conversation_intents, leads, appointments and notification_events refuses a
--     row naming a remembered conversation (jobs, visits, intents, alerts and tool records taken during or after the call). The
--     refusal rolls back the whole RPC that tried, so no customer or lead made a step earlier survives it. One exception: an
--     urgent alert (and the urgent intent behind it) for such a conversation is still queued, so a gas smell reported while the
--     owner deletes the customer reaches the business, but without the caller's number or a link to the call.
--   * The delete also takes this business's calls that are not linked to a customer yet and carry one of the customer's numbers
--     (unless another remaining customer has that number), and it keeps a blank row for a finished call the billing job has not
--     booked yet (its duration and times are all that is left), so every call is counted exactly once.
--   * A blank call kept for billing, consent or another record is not a call a member can see: calls_select hides
--     recording_state = 'deleted' (service-role billing and the repair pass still read it, so usage is booked once).
-- Not redefined here: the functions another migration owns (emergency alerts, the leads notify trigger, tool call replay).
--
-- P58 (a): contact_delete_records leaves untouched a withheld-number call that another customer's job points at.
--
-- Q59. Which events can end dead with no business (webhook_inbox.tenant_id is set only when the processor got that far):
-- phonic payload_schema_mismatch, unmapped_agent, project_mismatch, agent_lookup_failed (all before the agent is known);
-- call_not_yet_known and call_lookup_failed (an analysis or transfer event whose call row never came, eight tries); every
-- twilio text row that is refused (the processor never learns its business); unsupported_provider. ops_status_refresh_service
-- counted only rows with a tenant, so these alerted nobody. It now records one billing_attention platform alert per provider, code and day.

-- ---------------------------------------------------------------- the marker
create table public.deleted_conversations (
  provider text not null default 'phonic',
  provider_conversation_id text not null check (char_length(provider_conversation_id) between 1 and 200),
  tenant_id uuid not null references public.tenants (id) on delete cascade,
  deleted_at timestamptz not null default now(),
  primary key (provider, provider_conversation_id)
);
create index deleted_conversations_tenant_idx on public.deleted_conversations (tenant_id);
alter table public.deleted_conversations enable row level security;
revoke all on public.deleted_conversations from anon, authenticated;
-- No policies: only the service role and the definer functions below read or write it.

-- ---------------------------------------------------------------- the backstop
create or replace function private.refuse_deleted_conversation()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_conv text := coalesce(to_jsonb(new) ->> 'provider_conversation_id', to_jsonb(new) ->> 'source_conversation_id');
begin
  if v_conv is null then
    return new;
  end if;
  if tg_op = 'UPDATE' and tg_table_name = 'appointments' then
    if new.source_conversation_id is not distinct from old.source_conversation_id then
      return new;
    end if;
  end if;
  -- The conversation's lock first (the delete holds it until it commits), then the marker: a write that was already running
  -- when the delete began waits here and then sees the marker, instead of landing after the delete.
  perform pg_advisory_xact_lock(hashtextextended('conversation:' || v_conv, 0));
  if exists (select 1 from public.deleted_conversations d where d.tenant_id = new.tenant_id and d.provider_conversation_id = v_conv) then
    -- A safety alert is never held back: an urgent alert (and the urgent intent of the tool) is accepted, with no number and no
    -- link to the call (the reason is a code word).
    if tg_table_name = 'notification_events' then
      if new.kind = 'urgent_call' then
        new.phone_e164 := null;
        new.subject_id := null;
        return new;
      end if;
    elsif tg_table_name = 'conversation_intents' then
      if new.kind = 'urgent' then
        new.call_id := null;
        new.callback_e164 := null;
        new.phone_e164 := null;
        return new;
      end if;
    end if;
    raise exception 'conversation_deleted' using errcode = 'P0005';
  end if;
  return new;
end;
$$;
revoke all on function private.refuse_deleted_conversation() from public, anon, authenticated;

create trigger calls_refuse_deleted before insert on public.calls
  for each row execute function private.refuse_deleted_conversation();
create trigger tool_calls_refuse_deleted before insert on public.tool_calls
  for each row execute function private.refuse_deleted_conversation();
create trigger conversation_intents_refuse_deleted before insert on public.conversation_intents
  for each row execute function private.refuse_deleted_conversation();
create trigger leads_refuse_deleted before insert on public.leads
  for each row execute function private.refuse_deleted_conversation();
-- A voice visit gets its conversation by update (the hold function), so the update of that column is watched too.
create trigger appointments_refuse_deleted before insert or update of source_conversation_id on public.appointments
  for each row execute function private.refuse_deleted_conversation();
create trigger notification_events_refuse_deleted before insert on public.notification_events
  for each row execute function private.refuse_deleted_conversation();
-- The later fill-in step of an urgent alert (the number, the call) is stripped the same way.
create trigger notification_events_urgent_fill_deleted before update of phone_e164, subject_id on public.notification_events
  for each row when (new.kind = 'urgent_call') execute function private.refuse_deleted_conversation();

-- ---------------------------------------------------------------- a blank call is not a call
-- Warning: this hides EVERY call whose recording_state is 'deleted'. A later recording purge must use another state (Q58 plans 'expired').
drop policy calls_select on public.calls;
create policy calls_select on public.calls for select to authenticated
  using (recording_state <> 'deleted' and (select private.is_member(tenant_id)));

-- ---------------------------------------------------------------- apply_call_snapshot
-- Same body as 20261212030200 except the first check: a remembered conversation writes nothing and answers null.
create or replace function public.apply_call_snapshot(
  p_tenant_id uuid,
  p_agent_id uuid,
  p_provider_conversation_id text,
  p_call jsonb,
  p_turns jsonb,
  p_full boolean,
  p_event_at timestamptz
) returns uuid
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_call_id uuid;
  v_existing_tenant uuid;
begin
  -- Lock the conversation, then read the marker (a statement after the lock sees what the delete committed): an event already
  -- running when the delete began waits here and cannot refill the call afterwards.
  perform pg_advisory_xact_lock(hashtextextended('conversation:' || p_provider_conversation_id, 0));
  if exists (select 1 from public.deleted_conversations d
             where d.tenant_id = p_tenant_id and d.provider = 'phonic' and d.provider_conversation_id = p_provider_conversation_id) then
    return null;
  end if;
  select tenant_id into v_existing_tenant from public.calls
  where provider = 'phonic' and provider_conversation_id = p_provider_conversation_id;
  if v_existing_tenant is not null and v_existing_tenant <> p_tenant_id then
    raise exception 'tenant mismatch for conversation' using errcode = 'P0002';
  end if;

  insert into public.calls as c (
    tenant_id, agent_id, provider, provider_conversation_id, caller_e164, caller_withheld,
    dialed_e164, started_at, ended_at, duration_seconds, ended_by, summary, status,
    transferred_to_e164, recording_state, has_full_snapshot, last_event_at, disposition)
  values (
    p_tenant_id, p_agent_id, 'phonic', p_provider_conversation_id,
    p_call ->> 'caller_e164', coalesce((p_call ->> 'caller_withheld')::boolean, false),
    p_call ->> 'dialed_e164', (p_call ->> 'started_at')::timestamptz, (p_call ->> 'ended_at')::timestamptz,
    (p_call ->> 'duration_seconds')::integer, p_call ->> 'ended_by', p_call ->> 'summary',
    coalesce(p_call ->> 'status', 'in_progress'), p_call ->> 'transferred_to_e164',
    coalesce(p_call ->> 'recording_state', 'none'), p_full, p_event_at,
    case when p_call ->> 'transferred_to_e164' is not null then 'transferred' else 'unknown' end)
  on conflict (provider, provider_conversation_id) do update set
    agent_id = coalesce(excluded.agent_id, c.agent_id),
    caller_e164 = coalesce(excluded.caller_e164, c.caller_e164),
    caller_withheld = c.caller_withheld or excluded.caller_withheld,
    dialed_e164 = coalesce(excluded.dialed_e164, c.dialed_e164),
    started_at = coalesce(excluded.started_at, c.started_at),
    ended_at = coalesce(excluded.ended_at, c.ended_at),
    duration_seconds = coalesce(excluded.duration_seconds, c.duration_seconds),
    ended_by = coalesce(excluded.ended_by, c.ended_by),
    summary = coalesce(excluded.summary, c.summary),
    -- completed/failed never regress to in_progress
    status = case when c.status in ('completed', 'failed') and excluded.status = 'in_progress'
                  then c.status else excluded.status end,
    transferred_to_e164 = coalesce(excluded.transferred_to_e164, c.transferred_to_e164),
    disposition = case when c.disposition = 'unknown' and excluded.transferred_to_e164 is not null
                       then 'transferred' else c.disposition end,
    -- recording state only moves none -> pending here; it never goes back to none, and the storage
    -- functions alone write available / failed / deleted / withheld
    recording_state = case when c.recording_state = 'none' then excluded.recording_state
                           else c.recording_state end,
    has_full_snapshot = c.has_full_snapshot or excluded.has_full_snapshot,
    last_event_at = greatest(c.last_event_at, excluded.last_event_at)
  returning id into v_call_id;

  if p_full then
    delete from public.transcript_turns where call_id = v_call_id;
    insert into public.transcript_turns (tenant_id, call_id, seq, speaker, started_at, duration_ms, text)
    select p_tenant_id, v_call_id, (t ->> 'seq')::integer, t ->> 'speaker',
           (t ->> 'started_at')::timestamptz, (t ->> 'duration_ms')::integer, t ->> 'text'
    from jsonb_array_elements(coalesce(p_turns, '[]'::jsonb)) as t
    where coalesce(t ->> 'text', '') <> '';
  end if;

  return v_call_id;
end;
$$;


-- ---------------------------------------------------------------- contact_delete_records
-- Same body as 20261215030000 except: the conversations are remembered, unlinked calls with the customer's numbers go too,
-- finished calls not booked yet stay as blank rows, and P58 (a).
create or replace function public.contact_delete_records(p_tenant_id uuid, p_contact_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid uuid := auth.uid();
  v_contacts uuid[];
  v_again uuid[];
  v_leads uuid[];
  v_calls uuid[];
  v_calls_more uuid[];
  v_lead_calls uuid[];
  v_kept uuid[];
  v_convs text[];
  v_pre text[];
  v_numbers text[];
  v_conv text;
  v_appts uuid[];
  v_keys text[];
  v_turns integer;
  v_texts integer;
  v_notes integer;
  v_visits integer;
  v_jobs integer;
  v_calls_deleted integer;
  v_calls_blank integer;
  v_people integer;
  v_cal integer;
  v_counts jsonb;
begin
  if v_uid is null then
    raise exception 'not authenticated' using errcode = '42501';
  end if;
  if not private.has_role(p_tenant_id, array['owner']::public.member_role[]) then
    return null;
  end if;

  -- The customer and everyone merged into them (any depth), locked in id order (the order contact_merge uses). A merge
  -- that landed while this waited changes the set: refuse and let the owner press the button again.
  with recursive m(id) as (
    select c.id from public.contacts c where c.tenant_id = p_tenant_id and c.id = p_contact_id and c.merged_into_id is null
    union
    select c.id from public.contacts c join m on c.merged_into_id = m.id where c.tenant_id = p_tenant_id)
  select array_agg(id order by id) into v_contacts from m;
  if v_contacts is null then
    return null;
  end if;
  -- Their numbers that no customer who stays has: a call that has one of them and no customer yet (the link step has not run)
  -- is theirs too. A number of a withheld call is never matched (it has none).
  select coalesce(array_agg(distinct c.phone_e164), '{}') into v_numbers from public.contacts c
    where c.tenant_id = p_tenant_id and c.id = any (v_contacts) and c.phone_e164 is not null
      and not exists (select 1 from public.contacts k
                      where k.tenant_id = p_tenant_id and k.phone_e164 = c.phone_e164 and not (k.id = any (v_contacts)));
  -- The conversations this delete may touch, locked first (in sorted order, before any row lock, the order every writer uses:
  -- conversation, then rows). A write for one of them that is already running finishes first and is deleted below; one that
  -- starts later waits for this commit and finds the marker. (Not every writer takes the conversation first: lead_upsert locks
  -- the contact first, and the link step locks contact, job and call. Two such writers can deadlock with this delete; Postgres
  -- ends one of them, the delete tells the owner to press the button again and ingest retries.)
  select coalesce(array_agg(distinct x order by x), '{}') into v_pre from (
    select c.provider_conversation_id x from public.calls c
      where c.tenant_id = p_tenant_id and (c.contact_id = any (v_contacts)
        or (c.contact_id is null and not c.caller_withheld and c.caller_e164 = any (v_numbers))
        or c.id in (select l.source_call_id from public.leads l where l.tenant_id = p_tenant_id and l.contact_id = any (v_contacts)))
    union select l.source_conversation_id from public.leads l where l.tenant_id = p_tenant_id and l.contact_id = any (v_contacts)
    union select a.source_conversation_id from public.appointments a
      where a.tenant_id = p_tenant_id and (a.contact_id = any (v_contacts)
        or a.lead_id in (select l.id from public.leads l where l.tenant_id = p_tenant_id and l.contact_id = any (v_contacts)))
    union select c.provider_conversation_id from public.calls c join public.appointments a
        on a.tenant_id = c.tenant_id and (a.source_call_id = c.id or a.source_conversation_id = c.provider_conversation_id)
      where c.tenant_id = p_tenant_id and (a.contact_id = any (v_contacts)
        or a.lead_id in (select l.id from public.leads l where l.tenant_id = p_tenant_id and l.contact_id = any (v_contacts)))
  ) q where x is not null;
  foreach v_conv in array v_pre loop
    perform pg_advisory_xact_lock(hashtextextended('conversation:' || v_conv, 0));
  end loop;
  perform 1 from public.contacts where tenant_id = p_tenant_id and id = any (v_contacts) order by id for update;
  with recursive m(id) as (
    select c.id from public.contacts c where c.tenant_id = p_tenant_id and c.id = p_contact_id and c.merged_into_id is null
    union
    select c.id from public.contacts c join m on c.merged_into_id = m.id where c.tenant_id = p_tenant_id)
  select array_agg(id order by id) into v_again from m;
  if v_again is distinct from v_contacts then
    raise exception 'changed while deleting' using errcode = '40001';
  end if;

  -- Their jobs, then the calls and conversations that are theirs: the calls linked to them, and calls with no customer
  -- yet (a withheld number that gave a callback) reached through their jobs.
  select coalesce(array_agg(id order by id), '{}'), coalesce(array_agg(source_call_id) filter (where source_call_id is not null), '{}'),
         coalesce(array_agg(source_conversation_id) filter (where source_conversation_id is not null), '{}')
    into v_leads, v_lead_calls, v_convs
    from public.leads where tenant_id = p_tenant_id and contact_id = any (v_contacts);
  perform 1 from public.leads where tenant_id = p_tenant_id and id = any (v_leads) order by id for update;
  select coalesce(array_agg(id order by id), '{}') into v_calls
    from public.calls
    where tenant_id = p_tenant_id
      and (contact_id = any (v_contacts)
           or (contact_id is null and not caller_withheld and caller_e164 = any (v_numbers))
           or (contact_id is null and (id = any (v_lead_calls) or provider_conversation_id = any (v_convs))
               -- not one that another customer's job also points at (two customers' jobs on one withheld-number call)
               and not exists (select 1 from public.leads o
                               where o.tenant_id = p_tenant_id and not (o.contact_id = any (v_contacts))
                                 and (o.source_call_id = calls.id or o.source_conversation_id = calls.provider_conversation_id))));
  -- Their visits: the customer's own, or a visit with no customer that their job or call made. Another customer's visit
  -- is never taken, even when it points at one of these calls (a merge, a booking, then an unmerge).
  select coalesce(array_agg(id order by id), '{}') into v_appts
    from public.appointments
    where tenant_id = p_tenant_id
      and (contact_id = any (v_contacts)
           or (contact_id is null and (lead_id = any (v_leads) or source_call_id = any (v_calls)
                                       or source_conversation_id = any (v_convs))));
  -- Calls and conversations that only a taken visit points at (no customer on the call).
  select coalesce(array_agg(distinct c.id), '{}') into v_calls_more
    from public.calls c join public.appointments a on a.tenant_id = c.tenant_id and a.id = any (v_appts)
    where c.tenant_id = p_tenant_id and c.contact_id is null and not (c.id = any (v_calls))
      and (c.id = a.source_call_id or c.provider_conversation_id = a.source_conversation_id);
  v_calls := v_calls || v_calls_more;
  -- The calls first (a recording being copied), then the visits; then everything a call or visit names.
  perform 1 from public.calls where tenant_id = p_tenant_id and id = any (v_calls) order by id for update;
  perform 1 from public.appointments where tenant_id = p_tenant_id and id = any (v_appts) order by id for update;
  select v_convs || coalesce(array_agg(provider_conversation_id), '{}') into v_convs
    from public.calls where tenant_id = p_tenant_id and id = any (v_calls);
  select v_convs || coalesce(array_agg(source_conversation_id) filter (where source_conversation_id is not null), '{}') into v_convs
    from public.appointments where tenant_id = p_tenant_id and id = any (v_appts);
  -- A conversation named by a job or visit is theirs only when it has no call, or its call is one of theirs: a call of
  -- another customer that a visit points at (after a merge, a booking and an unmerge) keeps its conversation records.
  select coalesce(array_agg(x), '{}') into v_convs from unnest(v_convs) x
    where not exists (select 1 from public.calls c
                      where c.tenant_id = p_tenant_id and c.provider_conversation_id = x and not (c.id = any (v_calls)));
  -- The conversations are remembered as deleted (an opaque id, no caller data): a late webhook, the phone service's list, an
  -- analysis or a tool call for one of them is then refused, whether or not a blank call row stays behind.
  -- One a customer's visit or call reached only by a later step (not in the first list): locked now, before anything is removed.
  for v_conv in select x from unnest(v_convs) x where not (x = any (v_pre)) order by x loop
    perform pg_advisory_xact_lock(hashtextextended('conversation:' || v_conv, 0));
  end loop;
  insert into public.deleted_conversations (tenant_id, provider_conversation_id)
    select p_tenant_id, x from unnest(v_convs) x where x is not null
    on conflict do nothing;
  -- A recording copy still queued for one of these calls is finished now (ids only in it): it would only find no call, and a
  -- queue row of a deleted call must never wait in front of the copies of other businesses. One running now ends itself, and
  -- a file it lands is discarded because the call row is gone or blank.
  update public.webhook_inbox
  set state = 'processed', processed_at = now(), locked_until = null, claim_token = null
  where provider = 'phonic' and lane = 'job' and event_type = 'recording.copy' and state in ('pending', 'failed')
    and payload ->> 'tenant_id' = p_tenant_id::text
    and dedupe_key in (select 'recording.copy:' || x from unnest(v_convs) x);
  -- Files to remove: the stored one, or the fixed key of a copy still pending or failed (it may land later).
  select coalesce(array_agg(k order by k), '{}') into v_keys from (
    select coalesce(audio_object_key, case when recording_state in ('pending', 'failed')
                                           then tenant_id::text || '/' || id::text || '/audio.wav' end) as k
    from public.calls where tenant_id = p_tenant_id and id = any (v_calls)) q
    where k is not null;

  select count(*) into v_cal from public.appointments
    where tenant_id = p_tenant_id and id = any (v_appts) and synced_version is not null;
  select count(*) into v_turns from public.transcript_turns where tenant_id = p_tenant_id and call_id = any (v_calls);

  delete from public.caller_texts where tenant_id = p_tenant_id and appointment_id = any (v_appts);
  get diagnostics v_texts = row_count;
  delete from public.call_feedback where tenant_id = p_tenant_id and call_id = any (v_calls);
  delete from public.conversation_intents where tenant_id = p_tenant_id and provider_conversation_id = any (v_convs);
  delete from public.tool_calls where tenant_id = p_tenant_id and provider_conversation_id = any (v_convs);
  -- The bell entries about these calls, jobs and visits (their notifications and deliveries go with them), and the
  -- "customer replied" ones, which are known only by the number.
  delete from public.notification_events
    where tenant_id = p_tenant_id
      and (provider_conversation_id = any (v_convs)
           or (subject_type = 'call' and subject_id = any (v_calls))
           or (subject_type = 'lead' and subject_id = any (v_leads))
           or (subject_type = 'appointment' and subject_id = any (v_appts))
           or (kind = 'customer_replied' and phone_e164 in (
                 select c.phone_e164 from public.contacts c where c.tenant_id = p_tenant_id and c.id = any (v_contacts))
               -- unless a customer who stays has that number now
               and not exists (select 1 from public.contacts k
                               where k.tenant_id = p_tenant_id and k.phone_e164 = notification_events.phone_e164
                                 and not (k.id = any (v_contacts)))));
  delete from public.contact_events where tenant_id = p_tenant_id and contact_id = any (v_contacts);
  get diagnostics v_notes = row_count;
  -- Another customer's visit or note that names one of these jobs keeps its place and loses only that link.
  update public.appointments set lead_id = null
    where tenant_id = p_tenant_id and lead_id = any (v_leads) and not (id = any (v_appts));
  update public.contact_events set lead_id = null
    where tenant_id = p_tenant_id and lead_id = any (v_leads) and not (contact_id = any (v_contacts));
  delete from public.appointments where tenant_id = p_tenant_id and id = any (v_appts);
  get diagnostics v_visits = row_count;
  delete from public.leads where tenant_id = p_tenant_id and id = any (v_leads);
  get diagnostics v_jobs = row_count;

  delete from public.transcript_turns where tenant_id = p_tenant_id and call_id = any (v_calls);
  delete from public.call_recording_outcomes where tenant_id = p_tenant_id and call_id = any (v_calls);
  -- A call that something else still points at stays as an empty entry: billing usage, a setup-fee refund, a text
  -- opt-in record, a job, visit or text of another customer, or a finished call not booked yet (its duration, times and status
  -- are kept, nothing of the caller).
  select coalesce(array_agg(c), '{}') into v_kept from unnest(v_calls) c
    where exists (select 1 from public.usage_entries u where u.tenant_id = p_tenant_id and u.call_id = c)
       or exists (select 1 from public.setup_fee_refunds r where r.tenant_id = p_tenant_id and r.first_real_call_id = c)
       or exists (select 1 from public.text_consents t where t.tenant_id = p_tenant_id and t.call_id = c)
       or exists (select 1 from public.leads l where l.tenant_id = p_tenant_id and l.source_call_id = c)
       or exists (select 1 from public.appointments a where a.tenant_id = p_tenant_id and a.source_call_id = c)
       or exists (select 1 from public.caller_texts x where x.tenant_id = p_tenant_id and x.call_id = c)
       -- a finished call the billing job may not have booked yet: it still needs its duration and times
       or exists (select 1 from public.calls f join public.billing_subscriptions s on s.tenant_id = f.tenant_id
                  where f.id = c and f.tenant_id = p_tenant_id and f.status = 'completed' and f.duration_seconds is not null
                    and f.started_at is not null and s.usage_start_at is not null and f.started_at >= s.usage_start_at
                    and s.status not in ('incomplete', 'incomplete_expired'));
  -- Out of the needs-you queue and past the repair pass that would fill it again from the phone service.
  update public.calls
  set caller_e164 = null, summary = null, transferred_to_e164 = null, audio_object_key = null, recording_state = 'deleted',
      contact_id = null, follow_up_status = 'done', follow_up_need = null, has_full_snapshot = true
  where tenant_id = p_tenant_id and id = any (v_kept);
  v_calls_blank := coalesce(array_length(v_kept, 1), 0);
  delete from public.calls where tenant_id = p_tenant_id and id = any (v_calls) and not (id = any (v_kept));
  get diagnostics v_calls_deleted = row_count;

  delete from public.contacts where tenant_id = p_tenant_id and id = any (v_contacts);
  get diagnostics v_people = row_count;

  v_counts := jsonb_build_object(
    'customers', v_people, 'calls', v_calls_deleted, 'calls_kept_blank', v_calls_blank, 'transcript_turns', v_turns,
    'texts', v_texts, 'jobs', v_jobs, 'visits', v_visits, 'notes', v_notes, 'calendar_events_left', v_cal);
  perform private.write_audit(p_tenant_id, v_uid, 'user', 'contact.records_deleted', 'contact', p_contact_id, v_counts);
  return v_counts || jsonb_build_object('recording_keys', to_jsonb(v_keys));
end;
$$;

revoke all on function public.contact_delete_records(uuid, uuid) from public, anon;
grant execute on function public.contact_delete_records(uuid, uuid) to authenticated;

-- ---------------------------------------------------------------- ops refresh
-- Same body as 20261212030300 plus the platform alert for a dead row with no business.
create or replace function public.ops_status_refresh_service()
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_oldest integer;
  v_p95 integer;
  v_samples integer;
  v_bad boolean;
  v_tenant uuid;
  v_dead uuid[];
  v_delayed_tenants integer;
begin
  -- Oldest lane event row that is due now and still waiting (pending or failed with its retry time passed).
  select floor(extract(epoch from now() - min(next_attempt_at)))::integer into v_oldest
  from public.webhook_inbox
  where lane = 'event' and state in ('pending', 'failed') and next_attempt_at <= now();

  select count(*)::integer,
         round(percentile_cont(0.95) within group (order by extract(epoch from processed_at - received_at)))::integer
    into v_samples, v_p95
  from public.webhook_inbox
  where lane = 'event' and state = 'processed' and processed_at >= now() - interval '30 minutes';

  v_bad := coalesce(v_oldest, 0) > 300 or (v_samples >= 5 and coalesce(v_p95, 0) > 180);
  perform private.ops_apply_evaluation('global', null, v_bad, v_oldest, v_p95, v_samples);

  -- Tenants with a dead lane event row in the last 24 hours (a requeued row is pending again, so it drops out).
  select coalesce(array_agg(distinct tenant_id), '{}') into v_dead
  from public.webhook_inbox
  where lane = 'event' and state = 'dead' and tenant_id is not null and received_at >= now() - interval '24 hours';

  -- A dead row that never got a business (an unmapped agent, a payload that does not parse, a conversation the call row never
  -- followed, a text for a number nobody owns) delays no tenant, so the platform admin is told instead, through
  -- the platform alert the billing jobs already email (kind billing_attention). One alert per provider, code and day (the dedupe
  -- key), not per row, so stray posts to the webhook cannot flood the mail and delay the real Stripe alerts. Stripe rows have
  -- their own alert (stripe_inbox_dead). A code word only: never the payload (it is scrubbed when dead).
  insert into public.billing_alerts (kind, tenant_id, dedupe_key, result)
  select distinct 'billing_attention', null::uuid,
         'inbox_dead:' || w.provider || ':' || x.code || ':' || to_char(w.received_at at time zone 'UTC', 'YYYY-MM-DD'), x.code
  from public.webhook_inbox w
  cross join lateral (select case when w.last_error ~ '^[a-z0-9_]{1,60}$' then w.last_error else 'dead' end as code) x
  where w.lane = 'event' and w.state = 'dead' and w.tenant_id is null and w.provider <> 'stripe'
    and w.received_at >= now() - interval '24 hours'
  on conflict (dedupe_key) do nothing;

  foreach v_tenant in array v_dead loop
    perform private.ops_apply_evaluation('tenant:' || v_tenant::text, v_tenant, true, null, null, null);
  end loop;
  -- Tenants already on the snapshot that have no dead row now: a good evaluation.
  for v_tenant in
    select s.tenant_id from public.ops_status s
    where s.tenant_id is not null and not (s.tenant_id = any (v_dead))
  loop
    perform private.ops_apply_evaluation('tenant:' || v_tenant::text, v_tenant, false, null, null, null);
  end loop;

  select count(*)::integer into v_delayed_tenants from public.ops_status where tenant_id is not null and delayed;
  return jsonb_build_object(
    'global_delayed', coalesce((select delayed from public.ops_status where scope = 'global'), false),
    'bad', v_bad,
    'delayed_tenants', v_delayed_tenants);
end;
$$;


revoke all on function public.apply_call_snapshot(uuid, uuid, text, jsonb, jsonb, boolean, timestamptz) from public, anon, authenticated;
grant execute on function public.apply_call_snapshot(uuid, uuid, text, jsonb, jsonb, boolean, timestamptz) to service_role;
revoke all on function public.contact_delete_records(uuid, uuid) from public, anon;
grant execute on function public.contact_delete_records(uuid, uuid) to authenticated;
revoke all on function public.ops_status_refresh_service() from public, anon, authenticated;
grant execute on function public.ops_status_refresh_service() to service_role;
