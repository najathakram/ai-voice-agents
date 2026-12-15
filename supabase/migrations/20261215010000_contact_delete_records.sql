-- P55 delete on request (UC20, SRS-16): an owner removes one customer's records.
-- One audited function: owner of that business only, only that business's rows linked to that customer (and to any
-- customer merged into them), counts only in the audit row. Returns null (the same answer as an unknown id) when the
-- caller is not an owner of the business. Recording files are removed by the server action afterwards, from the keys
-- this function returns; visits already on Google Calendar are not touched here.
--
-- Kept, because other records point at the call and must stay whole: a call that billing usage, a setup-fee refund or a
-- text opt-in/opt-out record refers to stays as an empty entry (no number, summary, recording or customer link; its
-- transcript is gone). The opt-in/opt-out record itself and the usage entries stay (consent evidence, billing ledger).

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

  select coalesce(array_agg(id order by id), '{}') into v_leads
    from public.leads where tenant_id = p_tenant_id and contact_id = any (v_contacts);
  perform 1 from public.leads where tenant_id = p_tenant_id and id = any (v_leads) order by id for update;
  select coalesce(array_agg(id order by id), '{}'), coalesce(array_agg(provider_conversation_id), '{}'),
         coalesce(array_agg(audio_object_key) filter (where audio_object_key is not null), '{}')
    into v_calls, v_convs, v_keys
    from public.calls where tenant_id = p_tenant_id and contact_id = any (v_contacts);
  select coalesce(array_agg(id order by id), '{}') into v_appts
    from public.appointments
    where tenant_id = p_tenant_id
      and (contact_id = any (v_contacts) or lead_id = any (v_leads) or source_call_id = any (v_calls));
  perform 1 from public.appointments where tenant_id = p_tenant_id and id = any (v_appts) order by id for update;

  select count(*) into v_cal from public.appointments
    where tenant_id = p_tenant_id and id = any (v_appts) and synced_version is not null;
  select count(*) into v_turns from public.transcript_turns where tenant_id = p_tenant_id and call_id = any (v_calls);

  delete from public.caller_texts
    where tenant_id = p_tenant_id and (call_id = any (v_calls) or appointment_id = any (v_appts));
  get diagnostics v_texts = row_count;
  delete from public.call_feedback where tenant_id = p_tenant_id and call_id = any (v_calls);
  delete from public.conversation_intents where tenant_id = p_tenant_id and provider_conversation_id = any (v_convs);
  delete from public.tool_calls where tenant_id = p_tenant_id and provider_conversation_id = any (v_convs);
  -- The bell entries about these calls, jobs and visits (their notifications and deliveries go with them).
  delete from public.notification_events
    where tenant_id = p_tenant_id
      and (provider_conversation_id = any (v_convs)
           or (subject_type = 'call' and subject_id = any (v_calls))
           or (subject_type = 'lead' and subject_id = any (v_leads))
           or (subject_type = 'appointment' and subject_id = any (v_appts)));
  delete from public.contact_events where tenant_id = p_tenant_id and contact_id = any (v_contacts);
  get diagnostics v_notes = row_count;
  delete from public.appointments where tenant_id = p_tenant_id and id = any (v_appts);
  get diagnostics v_visits = row_count;
  delete from public.leads where tenant_id = p_tenant_id and id = any (v_leads);
  get diagnostics v_jobs = row_count;

  delete from public.transcript_turns where tenant_id = p_tenant_id and call_id = any (v_calls);
  delete from public.call_recording_outcomes where tenant_id = p_tenant_id and call_id = any (v_calls);
  select coalesce(array_agg(c), '{}') into v_kept from unnest(v_calls) c
    where exists (select 1 from public.usage_entries u where u.tenant_id = p_tenant_id and u.call_id = c)
       or exists (select 1 from public.setup_fee_refunds r where r.tenant_id = p_tenant_id and r.first_real_call_id = c)
       or exists (select 1 from public.text_consents t where t.tenant_id = p_tenant_id and t.call_id = c);
  update public.calls
  set caller_e164 = null, summary = null, transferred_to_e164 = null, audio_object_key = null, recording_state = 'deleted',
      contact_id = null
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
