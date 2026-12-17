-- Demo business for the staging walk-through (docs/demo-walk.md). SYNTHETIC DATA ONLY: invented names,
-- 555-01xx numbers, example.com emails. Run as the database owner:
--   corepack pnpm exec supabase db query --remote --yes --file supabase/demo/seed-demo.sql
--   (local stack: docker exec -i <db container> psql -U postgres -d postgres -v ON_ERROR_STOP=1 < supabase/demo/seed-demo.sql)
--
-- 1. Edit v_email below to the sign-in email of the user who should own the demo business.
--    Once the demo agent has been connected (status active, a number linked, a tool key in use) the seed REFUSES to run: it
--    would reset the agent to a placeholder and leave Phonic with tools whose key no longer works. To reset anyway, set
--    v_reset_active_agent to true below, and connect again afterwards ("Repair connection" does not undo the reset).
-- 2. Safe to re-run, also after a walk: it keeps the demo business row (fixed id and slug demo-roofing), deletes that
--    business's child rows by tenant_id and creates them again with times relative to now(). It leaves the append-only
--    tables (audit_log, text_consents, knowledge_translations) and billing_* rows alone and disables no trigger.
--    Each run adds one appointment.confirmed audit row per receptionist visit (the Calls strip counts visits by it); old rows stay.
--    No other tenant is touched.
-- Calendar mode is "none" (no calendar_connections row), so no visit waits on Google. No recordings, no Stripe rows.
-- Rows are written straight into the tables the app's RPCs write, honouring every constraint and trigger; the
-- notification email outbox rows the triggers queue are removed at the end so the demo sends no email.
do $demo$
declare
  v_email constant text := 'REPLACE_WITH_OWNER_EMAIL';
  v_reset_active_agent constant boolean := false;
  t constant uuid := 'd3a00000-0000-4000-8000-000000000001';
  tz constant text := 'America/Chicago';
  v_owner uuid;
  v_agent uuid;
  v_kv uuid;
  v_type1 uuid; v_type2 uuid; v_sam uuid; v_riley uuid;
  ct uuid[] := '{}';
  ld uuid[] := '{}';
  cl uuid[] := '{}';
  r jsonb; c uuid; i int; x text; tbl text; pass int; left_over int;
  d0 timestamptz := (date_trunc('day', now() at time zone tz)) at time zone tz;
  today date := (now() at time zone tz)::date;
  st timestamptz;
begin
  select u.id into v_owner from auth.users u where lower(u.email) = lower(v_email);
  if v_owner is null then
    raise exception 'seed-demo: no auth user with email %. Edit v_email at the top of this file.', v_email;
  end if;
  if exists (select 1 from public.tenants where slug = 'demo-roofing' and id <> t) then
    raise exception 'seed-demo: slug demo-roofing belongs to another business; refusing to touch it';
  end if;

  if not v_reset_active_agent and exists (select 1 from public.agents where tenant_id = t and status = 'active') then
    raise exception 'seed-demo: the demo agent is connected (active). Resetting it would break its tools. Set v_reset_active_agent to true at the top of this file only if you mean to.';
  end if;

  -- Clear the business's rows, children before parents: repeat passes until every foreign key lets go (at most 10).
  for pass in 1..10 loop
    left_over := 0;
    for tbl in
      select c.table_name from information_schema.columns c
      join information_schema.tables tb on tb.table_schema = c.table_schema and tb.table_name = c.table_name and tb.table_type = 'BASE TABLE'
      where c.table_schema = 'public' and c.column_name = 'tenant_id' and c.table_name <> 'tenants'
        and c.table_name not in ('audit_log', 'text_consents', 'knowledge_translations')
        and c.table_name not like 'billing\_%'
    loop
      begin
        execute format('delete from public.%I where tenant_id = $1', tbl) using t;
      exception when foreign_key_violation then
        left_over := left_over + 1;
      end;
    end loop;
    exit when left_over = 0;
    if pass = 10 then
      raise exception 'seed-demo: rows of the demo business are still referenced (for example by a text consent on a demo call); cannot reset it';
    end if;
  end loop;

  insert into public.tenants (id, slug, name, status, timezone, voicemail_number)
  values (t, 'demo-roofing', 'Demo Roofing Co. (synthetic)', 'active', tz, '+15125550188')
  on conflict (id) do update set name = excluded.name, status = excluded.status, timezone = excluded.timezone,
    voicemail_number = excluded.voicemail_number;
  insert into public.memberships (tenant_id, user_id, role, active) values (t, v_owner, 'owner', true);
  insert into public.agents (tenant_id, provider_agent_id, provider_project_id, name, status)
  values (t, 'agent_demo_roofing_staging', 'proj_demo_roofing_staging', 'demo-roofing-receptionist', 'draft')
  returning id into v_agent;
  insert into public.phone_numbers (tenant_id, public_number, forwarding_did, carrier, note)
  values (t, '+15125550100', null, 'Demo carrier', 'Synthetic demo line');
  insert into public.transfer_destinations (tenant_id, label, phone_e164, active)
  values (t, 'Owner cell (demo)', '+15125550190', true);

  -- Hours (Mon-Fri 8-17, Sat 9-13; weekday 0 = Sunday) and one closed day.
  insert into public.business_hours (tenant_id, weekday, opens, closes)
  select t, w, '08:00', '17:00' from generate_series(1, 5) w;
  insert into public.business_hours values (t, 6, '09:00', '13:00');
  insert into public.closed_dates (tenant_id, day, reason) values (t, today + 20, 'Staff training day');

  -- Receptionist facts: one published version (the shape KnowledgeContentSchema accepts).
  insert into public.knowledge_versions (tenant_id, version, status, content, created_by, updated_by, published_by, published_at)
  values (t, 1, 'published', $j${
    "companyName": "Demo Roofing Co.",
    "greeting": "Thanks for calling Demo Roofing. This is the virtual receptionist. How can I help?",
    "recordingNotice": "This call may be recorded to help us serve you.",
    "about": "Family-run roofing company. Repairs, inspections, replacements and storm damage for homes and small businesses.",
    "services": [
      {"id": "roof-inspection", "name": "Roof inspection", "description": "A 60-minute on-site look at shingles, flashing and gutters, with a written summary.", "offered": true},
      {"id": "leak-repair", "name": "Leak repair", "description": "Find and fix active leaks, including flashing and vent boots.", "offered": true},
      {"id": "shingle-replacement", "name": "Shingle replacement", "description": "Spot repairs and full roof replacement with architectural shingles.", "offered": true},
      {"id": "gutter-cleaning", "name": "Gutter cleaning", "description": "Clear and flush gutters and downspouts.", "offered": true},
      {"id": "commercial-flat-roofs", "name": "Commercial flat roofs", "description": "We do not take flat or commercial roofs at this time.", "offered": false}
    ],
    "serviceArea": {"summary": "Austin and the surrounding suburbs within about 30 miles.", "zips": ["78701", "78702", "78704", "78745", "78750"]},
    "faqs": [
      {"id": "free-estimate", "question": "Do you charge for estimates?", "answer": "Repair estimates are free. A full roof inspection with a written report is a flat fee, which we credit toward any job over $2,000."},
      {"id": "how-soon", "question": "How soon can someone come out?", "answer": "Most inspections are booked within three business days. Active leaks get the next available slot."},
      {"id": "insurance", "question": "Do you work with insurance claims?", "answer": "Yes. We document damage with photos and give you a written report you can send to your adjuster."},
      {"id": "warranty", "question": "What warranty do you give?", "answer": "Repairs carry a 2-year workmanship warranty. Replacements carry 10 years on workmanship plus the shingle maker's warranty."},
      {"id": "payment", "question": "How can I pay?", "answer": "Check, card or bank transfer. Larger jobs need a 30 percent deposit."},
      {"id": "weekends", "question": "Are you open on weekends?", "answer": "Saturday mornings, 9 to 1. Closed Sundays except for emergencies."}
    ],
    "policies": [
      {"id": "cancellation", "topic": "Cancellations", "text": "Please give 24 hours notice to move a visit. No charge."},
      {"id": "weather", "topic": "Weather", "text": "We reschedule roof visits for rain, high wind or lightning and will call you the same morning."},
      {"id": "pets", "topic": "Pets", "text": "Please keep dogs inside while the crew is on site."}
    ],
    "emergency": {"script": "If water is coming through the ceiling, move valuables away and I will flag your call as urgent for the owner.", "escalateTo": "transfer"},
    "neverSay": ["guarantee", "free roof"]
  }$j$::jsonb, v_owner, v_owner, v_owner, now() - interval '12 days')
  returning id into v_kv;

  -- Approved price rules (cents). The receptionist may quote only these.
  insert into public.pricing_rules (tenant_id, service_key, label, unit, min_cents, max_cents, min_quantity, max_quantity, assumptions, valid_from, status, created_by, approved_by, approved_at)
  values
    (t, 'roof-inspection', 'Roof inspection with written report', 'visit', 15000, 15000, null, null, 'Single-story home, standard access.', today - 30, 'approved', v_owner, v_owner, now() - interval '12 days'),
    (t, 'leak-repair', 'Leak repair', 'job', 25000, 65000, null, null, 'Depends on the cause and roof pitch. Final price after the visit.', today - 30, 'approved', v_owner, v_owner, now() - interval '12 days'),
    (t, 'shingle-replacement', 'Shingle replacement', 'sq_ft', 550, 900, 1, 4000, 'Architectural shingles, one layer to remove.', today - 30, 'approved', v_owner, v_owner, now() - interval '12 days'),
    (t, 'gutter-cleaning', 'Gutter cleaning', 'job', 12000, 22000, null, null, 'Single-story home.', today - 30, 'approved', v_owner, v_owner, now() - interval '12 days');

  -- Customers (8).
  for r in select value from jsonb_array_elements($j$[
    ["Maya Testwell", "+15125550101", "maya.testwell@example.com", "100 Example Ave"],
    ["Jordan Sampleton", "+15125550102", "jordan.sampleton@example.com", "22 Sample Oak Ln"],
    ["Priya Demoson", "+15125550103", "priya.demoson@example.com", "310 Fixture Rd"],
    ["Luis Fakerman", "+15125550104", null, "47 Mockingbird Ct"],
    ["Casey Placeholder", "+15125550105", "casey.placeholder@example.com", "8 Synthetic Way"],
    ["Tom Testerson", "+15125550106", null, "915 Dummy Dr"],
    ["Alicia Mockwood", "+15125550107", "alicia.mockwood@example.com", "63 Pretend Pl"],
    ["Ben Syntheton", "+15125550108", null, "5 Notreal St"]
  ]$j$::jsonb) loop
    insert into public.contacts (tenant_id, name, phone_e164, email, address, last_activity_at)
    values (t, r->>0, r->>1, r->>2, r->>3, now())
    returning id into c;
    ct := ct || c;
  end loop;

  -- Calls: k, ago (minutes), dur (s), who (customer 1-8, 0 = unknown), disp, st, fu, need, urg, lang, sum, turns (C = caller, A = assistant).
  for r in select value from jsonb_array_elements(replace(replace($j$[
    {"k":"01","ago":40,"dur":142,"who":2,"disp":"callback_requested","st":"completed","fu":"none","sum":"Jordan asked for a call back about shingle colors and a rough price for a 1,800 sq ft roof. Prefers afternoons.","t":["A|Thanks for calling Demo Roofing. This is the virtual receptionist. How can I help?","C|Hi, I'm thinking about new shingles and want to talk to someone about colors.","A|Happy to pass that on. Can I get your name and the best number to reach you?","C|Jordan Sampleton, same number I'm calling from.","A|Thanks Jordan. About how big is the roof?","C|Around eighteen hundred square feet. Afternoons are best for a call.","A|Got it. I will ask the owner to call you this afternoon. Anything else?","C|No, that's it. Thanks."]},
    {"k":"02","ago":200,"dur":236,"who":1,"disp":"lead_captured","st":"completed","fu":"none","urg":"urgent","sum":"Maya has an active leak near the chimney after last night's storm. Wants an inspection as soon as possible. Existing customer.","t":["A|Thanks for calling Demo Roofing. This is the virtual receptionist. How can I help?","C|Water is coming in near my chimney, it started during the storm.","A|I am sorry to hear that. Is water coming through the ceiling right now?","C|A slow drip into a bucket. I moved the furniture.","A|Good. I will mark this as urgent for the owner. Can I confirm the address is 100 Example Avenue?","C|Yes, that's right.","A|Thank you, Maya. Someone will call you back shortly to set up an inspection.","C|Please do. Thank you."]},
    {"k":"03","ago":300,"dur":188,"who":5,"disp":"booking_pending","st":"completed","fu":"none","need":"booking_pending","sum":"Casey wants a gutter and soffit check this week. The booking was not confirmed on the call, so the owner needs to confirm a time.","t":["A|Thanks for calling Demo Roofing. This is the virtual receptionist. How can I help?","C|I'd like someone to look at my gutters and soffits this week.","A|I can take your details and ask the team to confirm a time. What days work?","C|Wednesday or Thursday, mornings.","A|Thanks, Casey. I have noted Wednesday or Thursday morning. We will confirm by phone, it is not booked yet.","C|Okay, that works."]},
    {"k":"04","ago":1500,"dur":211,"who":3,"disp":"booked","st":"completed","fu":"none","sum":"Priya booked a roof inspection for a full replacement estimate, about 2,200 sq ft. Confirmed for {V1} at 10:00.","t":["A|Thanks for calling Demo Roofing. This is the virtual receptionist. How can I help?","C|I need an estimate for replacing my whole roof.","A|We can send someone to inspect it. A roof inspection with a written report is a flat 150 dollars. Would you like to book one?","C|Yes please. What is your first opening?","A|I have {V1} at 10 in the morning. Shall I book that for you?","C|Yes.","A|You are booked for {V1} at 10 AM. We will text you a reminder.","C|Great, thank you."]},
    {"k":"05","ago":1700,"dur":74,"who":6,"disp":"info_only","st":"completed","fu":"none","sum":"Tom asked how much a gutter cleaning costs. Told the approved range of 120 to 220 dollars. No booking.","t":["A|Thanks for calling Demo Roofing. This is the virtual receptionist. How can I help?","C|How much do you charge to clean gutters?","A|Gutter cleaning runs between 120 and 220 dollars for a single-story home. The final price depends on the house.","C|Okay, thanks. I'll think about it."]},
    {"k":"06","ago":2900,"dur":96,"who":7,"disp":"transferred","st":"completed","fu":"needs_action","need":"transfer_check","sum":"Alicia asked to speak to the owner about a warranty claim. Transferred to the owner's cell. Check that it connected.","t":["A|Thanks for calling Demo Roofing. This is the virtual receptionist. How can I help?","C|I need to talk to someone about a warranty on work you did last year.","A|I can connect you to the owner. One moment while I transfer you.","C|Thank you."]},
    {"k":"07","ago":4400,"dur":19,"who":0,"disp":"spam","st":"completed","fu":"none","withheld":true,"sum":"Automated sales call. No action needed.","t":["A|Thanks for calling Demo Roofing. This is the virtual receptionist. How can I help?","C|This is an important message about your vehicle warranty.","A|I am not able to help with that. Goodbye."]},
    {"k":"08","ago":5800,"dur":11,"who":8,"disp":"abandoned","st":"completed","fu":"done","sum":"Caller hung up before saying why. Owner already called back.","t":["A|Thanks for calling Demo Roofing. This is the virtual receptionist. How can I help?","C|Hello? ... never mind."]},
    {"k":"09","ago":7300,"dur":254,"who":4,"disp":"booked","st":"completed","fu":"none","lang":"es","sum":"Luis (Spanish) booked an inspection for a damaged ridge vent. Visit completed; a quote was sent.","t":["A|Gracias por llamar a Demo Roofing. Soy la recepcionista virtual. En que puedo ayudarle?","C|Tengo una ventilacion de cumbrera danada despues de la tormenta.","A|Con gusto. Puedo reservar una inspeccion. Tengo disponibilidad el {V4} a las 2 de la tarde.","C|Si, esa fecha esta bien.","A|Listo, queda reservado el {V4} a las 2 PM. Le enviaremos un recordatorio.","C|Muchas gracias."]},
    {"k":"10","ago":8600,"dur":176,"who":6,"disp":"lead_captured","st":"completed","fu":"done","sum":"Tom wanted 12 damaged shingles replaced. Quoted and accepted; job won.","t":["A|Thanks for calling Demo Roofing. This is the virtual receptionist. How can I help?","C|A tree branch took out about a dozen shingles on my garage.","A|I can have the owner call you with a price. What is the address?","C|915 Dummy Drive.","A|Thanks Tom. The owner will call you back.","C|Sounds good."]},
    {"k":"11","ago":11500,"dur":68,"who":3,"disp":"info_only","st":"completed","fu":"none","sum":"Priya asked whether estimates are free and how soon someone can come. Answered from the published facts.","t":["A|Thanks for calling Demo Roofing. This is the virtual receptionist. How can I help?","C|Are your estimates free, and how fast can you come out?","A|Repair estimates are free. A full roof inspection with a written report is a flat fee. Most inspections are booked within three business days.","C|Thanks, I'll call back when I'm ready."]},
    {"k":"12","ago":13000,"dur":6,"who":2,"disp":"unknown","st":"failed","fu":"done","sum":"The call dropped before the caller could say why. Owner reviewed it.","t":["A|Thanks for calling Demo Roofing. This is the virtual receptionist. How can I help?"]}
  ]$j$, '{V1}', to_char(today + 1, 'FMDay, FMMonth FMDD')), '{V4}', to_char(today - 4, 'FMDD/FMMM'))::jsonb) loop
    st := now() - ((r->>'ago')::int * interval '1 minute');
    i := (r->>'who')::int;
    insert into public.calls (tenant_id, agent_id, provider_conversation_id, caller_e164, caller_withheld, dialed_e164,
      started_at, ended_at, duration_seconds, ended_by, summary, status, disposition, follow_up_status,
      transferred_to_e164, consent_state, recording_state, has_full_snapshot, last_event_at, contact_id, urgency,
      language, follow_up_need)
    values (t, v_agent, 'demo-roofing-' || (r->>'k'), case when i > 0 then '+1512555010' || i else '+15125550177' end,
      coalesce((r->>'withheld')::boolean, false), '+15125550100',
      st, st + ((r->>'dur')::int * interval '1 second'), (r->>'dur')::int,
      case when r->>'st' = 'failed' then 'error' when r->>'disp' = 'transferred' then 'transfer' else 'caller' end,
      r->>'sum', r->>'st', r->>'disp', r->>'fu',
      case when r->>'disp' = 'transferred' then '+15125550190' end,
      'unknown', 'none', true, st + ((r->>'dur')::int * interval '1 second'),
      case when i > 0 then ct[i] end, coalesce(r->>'urg', 'normal'), coalesce(r->>'lang', 'en'),
      case when r->>'disp' = 'booking_pending' then 'booking_pending' when r->>'disp' = 'transferred' then 'transfer_check' end)
    returning id into c;
    cl := cl || c;
    for x, i in select tt, ord::int from jsonb_array_elements_text(r->'t') with ordinality as a(tt, ord) loop
      insert into public.transcript_turns (tenant_id, call_id, seq, speaker, started_at, duration_ms, text)
      values (t, c, i - 1, case split_part(x, '|', 1) when 'C' then 'caller' else 'assistant' end,
        st + ((i - 1) * interval '12 seconds'), 2000 + length(x) * 45,
        substr(x, 3));
    end loop;
  end loop;

  -- Staff and visit types.
  insert into public.staff (tenant_id, user_id, name, role_label, color) values (t, v_owner, 'Sam Demoowner', 'Owner', 'blue') returning id into v_sam;
  insert into public.staff (tenant_id, name, role_label, color) values (t, 'Riley Fieldtech', 'Technician', 'green') returning id into v_riley;
  insert into public.appointment_types (tenant_id, name, duration_minutes, buffer_after_minutes)
  values (t, 'Roof inspection', 60, 15) returning id into v_type1;
  insert into public.appointment_types (tenant_id, name, duration_minutes, buffer_after_minutes)
  values (t, 'Repair estimate', 45, 15) returning id into v_type2;
  insert into public.staff_appointment_types (tenant_id, staff_id, appointment_type_id)
  values (t, v_sam, v_type1), (t, v_sam, v_type2), (t, v_riley, v_type1), (t, v_riley, v_type2);

  -- Jobs (leads). Overdue and due-today next steps show on Customers.
  for r in select value from jsonb_array_elements($j$[
    {"who":1,"call":2,"stage":"new","scope":"Active leak around the chimney flashing after last night's storm.","tl":"As soon as possible","step":"Call back and book an inspection","due":0},
    {"who":2,"call":0,"stage":"contacted","scope":"New architectural shingles for about 1,800 sq ft. Wants color samples.","tl":"This month","step":"Send shingle price range and samples","due":-1},
    {"who":3,"call":4,"stage":"visit_booked","scope":"Full roof replacement estimate, about 2,200 sq ft.","tl":"Next 6 weeks","step":"Inspection visit","due":1},
    {"who":4,"call":9,"stage":"quoted","scope":"Repair damaged ridge vent after the storm.","tl":"Two weeks","budget":"Quoted $900 to $1,400","step":"Follow up on the quote","due":2},
    {"who":6,"call":10,"stage":"won","scope":"Replace 12 shingles on the garage roof.","tl":"Done","step":null,"due":null}
  ]$j$::jsonb) loop
    insert into public.leads (tenant_id, contact_id, source_call_id, stage, scope, site_address, timeline, budget_note, next_step, next_step_due, closed_at, assigned_user_id)
    values (t, ct[(r->>'who')::int], case when (r->>'call')::int > 0 then cl[(r->>'call')::int] end, r->>'stage', r->>'scope',
      (select address from public.contacts where id = ct[(r->>'who')::int]), r->>'tl', r->>'budget', r->>'step',
      case when r->>'due' is not null then today + (r->>'due')::int end,
      case when r->>'stage' = 'won' then now() - interval '5 days' end, v_owner)
    returning id into c;
    ld := ld || c;
  end loop;

  -- Visits: past ones done, upcoming ones confirmed (nothing waits on a calendar).
  insert into public.appointments (tenant_id, staff_id, appointment_type_id, contact_id, lead_id, source_call_id, starts_at, ends_at, block_start, block_end,
                                   status, finished_at, site_address, notes, created_by_kind, created_by_user_id, cancel_reason)
  select t, a.staff, a.typ, ct[a.who], case when a.lead > 0 then ld[a.lead] end, case when a.call > 0 then cl[a.call] end,
         s, s + a.mins * interval '1 minute', s, s + (a.mins + 15) * interval '1 minute',
         a.status, case when a.status in ('completed', 'no_show') then s + a.mins * interval '1 minute' end,
         (select address from public.contacts where id = ct[a.who]), a.note,
         case when a.call > 0 then 'receptionist' else 'user' end, case when a.call = 0 then v_owner end, a.reason
  from (values
    (v_riley, v_type1, 3, 3, 4, 'confirmed', 60, d0 + interval '1 day 10 hours', 'Full replacement estimate. Dog in the yard.', null),
    (v_sam,   v_type2, 6, 0, 0, 'confirmed', 45, d0 + interval '2 days 14 hours', 'Gutter cleaning estimate (booked by the owner after his price call).', null),
    (v_riley, v_type1, 1, 0, 0, 'confirmed', 60, d0 + interval '3 days 9 hours', 'Follow-up look at the chimney flashing.', null),
    (v_riley, v_type1, 4, 4, 9, 'completed', 60, d0 - interval '4 days' + interval '14 hours', 'Ridge vent photos taken. Quote sent.', null),
    (v_sam,   v_type2, 8, 0, 0, 'no_show',   45, d0 - interval '6 days' + interval '11 hours', 'Nobody home at the visit.', null),
    (v_sam,   v_type1, 7, 0, 0, 'cancelled', 60, d0 - interval '2 days' + interval '9 hours', null, 'Customer moved the visit')
  ) as a(staff, typ, who, lead, call, status, mins, s, note, reason);

  -- The Calls "Last 7 days" strip counts a receptionist visit only with the audit row that says it was confirmed (public.visits_booked),
  -- so write that row for each receptionist visit that is confirmed or completed now. Rows of earlier runs stay (the audit log is append-only).
  perform private.write_audit(t, null, 'service', 'appointment.confirmed', 'appointment', a.id, jsonb_build_object('from', 'demo_seed'))
  from public.appointments a
  where a.tenant_id = t and a.created_by_kind = 'receptionist' and a.status in ('confirmed', 'completed');

  -- Notes on customers.
  insert into public.contact_events (tenant_id, contact_id, lead_id, kind, body, actor_user_id, created_at)
  values
    (t, ct[1], ld[1], 'note', 'Prefers a phone call after 9 AM. Two-story, steep pitch.', v_owner, now() - interval '3 hours'),
    (t, ct[2], ld[2], 'note', 'Asked about charcoal and slate colors. Samples are in the truck.', v_owner, now() - interval '1 day'),
    (t, ct[3], ld[3], 'note', 'Gate code is on the job sheet. Dog in the yard.', v_owner, now() - interval '20 hours'),
    (t, ct[4], ld[4], 'note', 'Quote depends on the insurance adjuster. Speaks Spanish.', v_owner, now() - interval '3 days'),
    (t, ct[6], ld[5], 'note', 'Paid in full by check. Happy with the work.', v_owner, now() - interval '5 days');

  -- Give each alert the time of the call or job behind it, so the Alerts list is not one stamp.
  update public.notification_events e set created_at = x.at, last_seen_at = x.at
  from (select ev.id, coalesce(c.ended_at, lc.ended_at, ev.created_at) as at from public.notification_events ev
        left join public.calls c on ev.subject_type = 'call' and c.id = ev.subject_id
        left join public.leads l on ev.subject_type = 'lead' and l.id = ev.subject_id
        left join public.calls lc on lc.id = l.source_call_id
        where ev.tenant_id = t) x
  where e.id = x.id;
  update public.notifications n set created_at = e.created_at, updated_at = e.created_at
  from public.notification_events e where e.id = n.event_id and n.tenant_id = t;

  -- The demo must not send email: drop the outbox rows the triggers queued. The in-app alerts (bell) stay.
  delete from public.notification_deliveries where tenant_id = t;

  raise notice 'seed-demo: demo-roofing ready for % (customers %, calls %, jobs %)', v_email, cardinality(ct), cardinality(cl), cardinality(ld);
end
$demo$;
