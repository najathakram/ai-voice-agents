-- P55 delete on request (UC20, SRS-16): an owner removes one customer's records.
-- One audited function: owner of that business only, only that business's rows linked to that customer (and to any
-- customer merged into them), counts only in the audit row. Returns null (the same answer as an unknown id) when the
-- caller is not an owner of the business. Recording files are removed by the server action afterwards, from the keys
-- this function returns; visits already on Google Calendar are not touched here.
--
-- Taken: the customer's own calls and visits, plus a call or visit with no customer that their job or call reaches (a
-- withheld number that gave a callback). Another customer's visit or job is never taken; a visit that names a deleted job
-- loses only that link.
-- Kept, because other records point at the call and must stay whole: a call that billing usage, a setup-fee refund, a
-- text opt-in/opt-out record, or another customer's job, visit or text refers to stays as an empty entry (no number,
-- summary, recording or customer link; transcript gone; handled, and marked complete so the repair pass leaves it). The
-- opt-in/opt-out record itself and the usage entries stay (consent evidence, billing ledger).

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
           or (contact_id is null and (id = any (v_lead_calls) or provider_conversation_id = any (v_convs))));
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
  -- opt-in record, or a job, visit or text of another customer.
  select coalesce(array_agg(c), '{}') into v_kept from unnest(v_calls) c
    where exists (select 1 from public.usage_entries u where u.tenant_id = p_tenant_id and u.call_id = c)
       or exists (select 1 from public.setup_fee_refunds r where r.tenant_id = p_tenant_id and r.first_real_call_id = c)
       or exists (select 1 from public.text_consents t where t.tenant_id = p_tenant_id and t.call_id = c)
       or exists (select 1 from public.leads l where l.tenant_id = p_tenant_id and l.source_call_id = c)
       or exists (select 1 from public.appointments a where a.tenant_id = p_tenant_id and a.source_call_id = c)
       or exists (select 1 from public.caller_texts x where x.tenant_id = p_tenant_id and x.call_id = c);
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
