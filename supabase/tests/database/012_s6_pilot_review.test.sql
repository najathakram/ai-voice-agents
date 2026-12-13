-- S6 B7 (migration 20261213030100_pilot_review.sql): the weekly pilot review for one business.
-- The review is refused below aal2, for members and for a stale totp sign-in; it is audited; it holds counts only (no user
-- id); a usage_signals cell built from fewer than 3 people is suppressed, and a business with under 3 people hides every signal
-- cell, zeros included; call_feedback cells count calls, not people, so they are never hidden (a one-person business shows its
-- real false commitments and correction rate); metrics without a source are listed as not measured.
-- Synthetic data only. One transaction; rolled back.
-- Note: now() is fixed inside a transaction, so every fixture row below is inside the current week of its business.
begin;
create extension if not exists pgtap with schema extensions;
set search_path = public, extensions;

select plan(65);

-- ------------------------------------------------------------ fixtures
-- Admin ee..a1 (row inserted directly, as 010 does). A: owner u1, manager u2, staff u3 and u4 (America/New_York).
-- B: one owner u5 (America/Los_Angeles). C: owner u6, staff u7 and u8 (America/Chicago), for the people rule edge cases.
-- D: owner u6 and staff u7 (America/Denver), a business where nothing is hidden (3 people with a departed one).
-- E: u1 to u6 (America/Chicago), six people; flags from several people, no signals (so every signal cell is hidden).
-- F: owner u7 alone (America/Chicago): one person who flagged calls and failed a save. The flags show their real counts, the
--    signal stays hidden.
insert into auth.users (id, email, aud, role, raw_user_meta_data, email_confirmed_at) values
  ('ee000000-0000-4000-8000-0000000000a1', 'pilot-admin@synthetic.test', 'authenticated', 'authenticated', '{}', now()),
  ('ee000000-0000-4000-8000-0000000000b1', 'pilot-owner-a@synthetic.test', 'authenticated', 'authenticated', '{}', now()),
  ('ee000000-0000-4000-8000-0000000000b2', 'pilot-manager-a@synthetic.test', 'authenticated', 'authenticated', '{}', now()),
  ('ee000000-0000-4000-8000-0000000000b3', 'pilot-staff-a@synthetic.test', 'authenticated', 'authenticated', '{}', now()),
  ('ee000000-0000-4000-8000-0000000000b4', 'pilot-staff2-a@synthetic.test', 'authenticated', 'authenticated', '{}', now()),
  ('ee000000-0000-4000-8000-0000000000b5', 'pilot-owner-b@synthetic.test', 'authenticated', 'authenticated', '{}', now()),
  ('ee000000-0000-4000-8000-0000000000b6', 'pilot-owner-c@synthetic.test', 'authenticated', 'authenticated', '{}', now()),
  ('ee000000-0000-4000-8000-0000000000b7', 'pilot-staff-c@synthetic.test', 'authenticated', 'authenticated', '{}', now()),
  ('ee000000-0000-4000-8000-0000000000b8', 'pilot-staff2-c@synthetic.test', 'authenticated', 'authenticated', '{}', now());
insert into public.platform_admins (user_id) values ('ee000000-0000-4000-8000-0000000000a1');
insert into public.tenants (id, slug, name, timezone, status) values
  ('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa1', 'pilot-alpha', 'Pilot Alpha (synthetic)', 'America/New_York', 'active'),
  ('bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbb2', 'pilot-beta', 'Pilot Beta (synthetic)', 'America/Los_Angeles', 'active'),
  ('cccccccc-cccc-4ccc-8ccc-ccccccccccc3', 'pilot-gamma', 'Pilot Gamma (synthetic)', 'America/Chicago', 'active'),
  ('dddddddd-dddd-4ddd-8ddd-ddddddddddd4', 'pilot-delta', 'Pilot Delta (synthetic)', 'America/Denver', 'active'),
  ('eeeeeeee-eeee-4eee-8eee-eeeeeeeeeee5', 'pilot-echo', 'Pilot Echo (synthetic)', 'America/Chicago', 'active'),
  ('ffffffff-ffff-4fff-8fff-fffffffffff6', 'pilot-foxtrot', 'Pilot Foxtrot (synthetic)', 'America/Chicago', 'active');
insert into public.memberships (tenant_id, user_id, role, active) values
  ('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa1', 'ee000000-0000-4000-8000-0000000000b1', 'owner', true),
  ('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa1', 'ee000000-0000-4000-8000-0000000000b2', 'manager', true),
  ('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa1', 'ee000000-0000-4000-8000-0000000000b3', 'staff', true),
  ('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa1', 'ee000000-0000-4000-8000-0000000000b4', 'staff', true),
  ('bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbb2', 'ee000000-0000-4000-8000-0000000000b5', 'owner', true),
  ('cccccccc-cccc-4ccc-8ccc-ccccccccccc3', 'ee000000-0000-4000-8000-0000000000b6', 'owner', true),
  ('cccccccc-cccc-4ccc-8ccc-ccccccccccc3', 'ee000000-0000-4000-8000-0000000000b7', 'staff', true),
  ('cccccccc-cccc-4ccc-8ccc-ccccccccccc3', 'ee000000-0000-4000-8000-0000000000b8', 'staff', true),
  ('dddddddd-dddd-4ddd-8ddd-ddddddddddd4', 'ee000000-0000-4000-8000-0000000000b6', 'owner', true),
  ('dddddddd-dddd-4ddd-8ddd-ddddddddddd4', 'ee000000-0000-4000-8000-0000000000b7', 'staff', true),
  ('eeeeeeee-eeee-4eee-8eee-eeeeeeeeeee5', 'ee000000-0000-4000-8000-0000000000b1', 'owner', true),
  ('eeeeeeee-eeee-4eee-8eee-eeeeeeeeeee5', 'ee000000-0000-4000-8000-0000000000b2', 'manager', true),
  ('eeeeeeee-eeee-4eee-8eee-eeeeeeeeeee5', 'ee000000-0000-4000-8000-0000000000b3', 'staff', true),
  ('eeeeeeee-eeee-4eee-8eee-eeeeeeeeeee5', 'ee000000-0000-4000-8000-0000000000b4', 'staff', true),
  ('eeeeeeee-eeee-4eee-8eee-eeeeeeeeeee5', 'ee000000-0000-4000-8000-0000000000b5', 'staff', true),
  ('eeeeeeee-eeee-4eee-8eee-eeeeeeeeeee5', 'ee000000-0000-4000-8000-0000000000b6', 'staff', true),
  ('ffffffff-ffff-4fff-8fff-fffffffffff6', 'ee000000-0000-4000-8000-0000000000b7', 'owner', true);

-- The Monday of the current week in a zone (what the function calls v_current).
create function pg_temp.cur_monday(p_tz text) returns date language sql as $f$
  select ((now() at time zone p_tz)::date - (extract(isodow from (now() at time zone p_tz)::date)::int - 1))
$f$;

-- Alpha calls (current week, ids c1..c6 end in ..c1 to ..c6). received 6, answered 4:
--   c1 info_only 120 s; c2 lead_captured 90 s (has a job); c3 callback_requested; c4 spam; c5 failed after 5 s;
--   c8 starts exactly at Monday 00:00 New York (inside the week).
-- c6 is 30 days old and c7 starts one second before Monday 00:00 (the previous week).
insert into public.calls (id, tenant_id, provider_conversation_id, status, disposition, duration_seconds, started_at) values
  ('cc000000-0000-4000-8000-0000000000c1', 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa1', 'conv_pilot-1', 'completed', 'info_only', 120, now()),
  ('cc000000-0000-4000-8000-0000000000c2', 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa1', 'conv_pilot-2', 'completed', 'lead_captured', 90, now()),
  ('cc000000-0000-4000-8000-0000000000c3', 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa1', 'conv_pilot-3', 'completed', 'callback_requested', 60, now()),
  ('cc000000-0000-4000-8000-0000000000c4', 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa1', 'conv_pilot-4', 'completed', 'spam', 30, now()),
  ('cc000000-0000-4000-8000-0000000000c5', 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa1', 'conv_pilot-5', 'failed', 'unknown', 5, now()),
  ('cc000000-0000-4000-8000-0000000000c6', 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa1', 'conv_pilot-6', 'completed', 'info_only', 60, now() - interval '30 days');
insert into public.calls (id, tenant_id, provider_conversation_id, status, disposition, duration_seconds, started_at) values
  ('cc000000-0000-4000-8000-0000000000c7', 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa1', 'conv_pilot-7', 'completed', 'info_only', 60,
    (pg_temp.cur_monday('America/New_York')::timestamp at time zone 'America/New_York') - interval '1 second'),
  ('cc000000-0000-4000-8000-0000000000c8', 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa1', 'conv_pilot-8', 'completed', 'info_only', 60,
    (pg_temp.cur_monday('America/New_York')::timestamp at time zone 'America/New_York'));
-- One customer with a phone number and one job from c2 with the work and an address.
insert into public.contacts (id, tenant_id, name, phone_e164) values
  ('dd000000-0000-4000-8000-0000000000d1', 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa1', 'Synthetic Caller', '+15550100');
insert into public.leads (id, tenant_id, contact_id, source_call_id, stage, scope, site_address) values
  ('dd000000-0000-4000-8000-0000000000e1', 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa1', 'dd000000-0000-4000-8000-0000000000d1',
   'cc000000-0000-4000-8000-0000000000c2', 'new', 'Roof repair', '1 Synthetic Street');
-- Flags: wrong_price on c1 by three people; wrong_information on c2 by one; other on c3 by one (the same person).
insert into public.call_feedback (tenant_id, call_id, user_id, reason) values
  ('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa1', 'cc000000-0000-4000-8000-0000000000c1', 'ee000000-0000-4000-8000-0000000000b1', 'wrong_price'),
  ('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa1', 'cc000000-0000-4000-8000-0000000000c1', 'ee000000-0000-4000-8000-0000000000b2', 'wrong_price'),
  ('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa1', 'cc000000-0000-4000-8000-0000000000c1', 'ee000000-0000-4000-8000-0000000000b3', 'wrong_price'),
  ('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa1', 'cc000000-0000-4000-8000-0000000000c2', 'ee000000-0000-4000-8000-0000000000b1', 'wrong_information'),
  ('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa1', 'cc000000-0000-4000-8000-0000000000c3', 'ee000000-0000-4000-8000-0000000000b1', 'other');
-- Signals: undo_used by three people (visible); save_failed 4 times by ONE person (suppressed). Alpha has 4 people.
insert into public.usage_signals (tenant_id, user_id, signal, area, action) values
  ('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa1', 'ee000000-0000-4000-8000-0000000000b2', 'undo_used', 'calls', 'call.undo'),
  ('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa1', 'ee000000-0000-4000-8000-0000000000b3', 'undo_used', 'calls', 'call.undo'),
  ('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa1', 'ee000000-0000-4000-8000-0000000000b4', 'undo_used', 'customers', 'customer.undo'),
  ('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa1', 'ee000000-0000-4000-8000-0000000000b1', 'save_failed', 'calls', 'call.follow_up'),
  ('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa1', 'ee000000-0000-4000-8000-0000000000b1', 'save_failed', 'calls', 'call.follow_up'),
  ('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa1', 'ee000000-0000-4000-8000-0000000000b1', 'save_failed', 'customers', 'customer.change'),
  ('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa1', 'ee000000-0000-4000-8000-0000000000b1', 'save_failed', 'customers', 'customer.change');
-- Beta: a business with ONE person whose four failed saves must never show as a number.
insert into public.usage_signals (tenant_id, user_id, signal, area, action) values
  ('bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbb2', 'ee000000-0000-4000-8000-0000000000b5', 'save_failed', 'calls', 'call.follow_up'),
  ('bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbb2', 'ee000000-0000-4000-8000-0000000000b5', 'save_failed', 'calls', 'call.follow_up'),
  ('bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbb2', 'ee000000-0000-4000-8000-0000000000b5', 'save_failed', 'customers', 'customer.change'),
  ('bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbb2', 'ee000000-0000-4000-8000-0000000000b5', 'save_failed', 'customers', 'customer.change');

-- Gamma: the edge cases of the people rule. A flag or signal whose person has left the business has user_id null (the foreign
-- key sets it null); it counts as one more person, never as none. A withdrawn flag is not counted at all.
--   g1 wrong_price, g2 wrong_information and g3 booking_problem are flagged by 3, 2 and 2 people: all shown (call counts)
--   g3 also has a flag by u8 that is withdrawn (reason other): not counted, so other is a plain 0
--   undo_used: u6, u7 and a departed person -> 3: shown;  undo_refused: u6 and a departed person -> 2: suppressed
insert into public.calls (id, tenant_id, provider_conversation_id, status, disposition, duration_seconds, started_at) values
  ('cc000000-0000-4000-8000-0000000000c9', 'cccccccc-cccc-4ccc-8ccc-ccccccccccc3', 'conv_pilot-g1', 'completed', 'info_only', 60, now()),
  ('cc000000-0000-4000-8000-0000000000ca', 'cccccccc-cccc-4ccc-8ccc-ccccccccccc3', 'conv_pilot-g2', 'completed', 'info_only', 60, now()),
  ('cc000000-0000-4000-8000-0000000000cb', 'cccccccc-cccc-4ccc-8ccc-ccccccccccc3', 'conv_pilot-g3', 'completed', 'info_only', 60, now());
insert into public.call_feedback (tenant_id, call_id, user_id, reason, withdrawn_at) values
  ('cccccccc-cccc-4ccc-8ccc-ccccccccccc3', 'cc000000-0000-4000-8000-0000000000c9', 'ee000000-0000-4000-8000-0000000000b6', 'wrong_price', null),
  ('cccccccc-cccc-4ccc-8ccc-ccccccccccc3', 'cc000000-0000-4000-8000-0000000000c9', 'ee000000-0000-4000-8000-0000000000b7', 'wrong_price', null),
  ('cccccccc-cccc-4ccc-8ccc-ccccccccccc3', 'cc000000-0000-4000-8000-0000000000c9', null, 'wrong_price', null),
  ('cccccccc-cccc-4ccc-8ccc-ccccccccccc3', 'cc000000-0000-4000-8000-0000000000ca', 'ee000000-0000-4000-8000-0000000000b6', 'wrong_information', null),
  ('cccccccc-cccc-4ccc-8ccc-ccccccccccc3', 'cc000000-0000-4000-8000-0000000000ca', null, 'wrong_information', null),
  ('cccccccc-cccc-4ccc-8ccc-ccccccccccc3', 'cc000000-0000-4000-8000-0000000000cb', 'ee000000-0000-4000-8000-0000000000b6', 'booking_problem', null),
  ('cccccccc-cccc-4ccc-8ccc-ccccccccccc3', 'cc000000-0000-4000-8000-0000000000cb', 'ee000000-0000-4000-8000-0000000000b7', 'booking_problem', null),
  ('cccccccc-cccc-4ccc-8ccc-ccccccccccc3', 'cc000000-0000-4000-8000-0000000000cb', 'ee000000-0000-4000-8000-0000000000b8', 'other', now());
insert into public.usage_signals (tenant_id, user_id, signal, area, action) values
  ('cccccccc-cccc-4ccc-8ccc-ccccccccccc3', 'ee000000-0000-4000-8000-0000000000b6', 'undo_used', 'calls', 'call.undo'),
  ('cccccccc-cccc-4ccc-8ccc-ccccccccccc3', 'ee000000-0000-4000-8000-0000000000b7', 'undo_used', 'calls', 'call.undo'),
  ('cccccccc-cccc-4ccc-8ccc-ccccccccccc3', null, 'undo_used', 'customers', 'customer.undo'),
  ('cccccccc-cccc-4ccc-8ccc-ccccccccccc3', 'ee000000-0000-4000-8000-0000000000b6', 'undo_refused', 'calls', 'call.undo'),
  ('cccccccc-cccc-4ccc-8ccc-ccccccccccc3', null, 'undo_refused', 'customers', 'customer.undo');

-- Delta: every flag and signal is from 3 people (u6, u7 and a departed person), so nothing is hidden and a cell nobody
-- raised is a plain 0. d1 wrong_price (3 people); d2 other (3 people: the calls flagged with a non-commitment reason only).
insert into public.calls (id, tenant_id, provider_conversation_id, status, disposition, duration_seconds, started_at) values
  ('cc000000-0000-4000-8000-0000000000d1', 'dddddddd-dddd-4ddd-8ddd-ddddddddddd4', 'conv_pilot-d1', 'completed', 'info_only', 60, now()),
  ('cc000000-0000-4000-8000-0000000000d2', 'dddddddd-dddd-4ddd-8ddd-ddddddddddd4', 'conv_pilot-d2', 'completed', 'info_only', 60, now());
insert into public.call_feedback (tenant_id, call_id, user_id, reason) values
  ('dddddddd-dddd-4ddd-8ddd-ddddddddddd4', 'cc000000-0000-4000-8000-0000000000d1', 'ee000000-0000-4000-8000-0000000000b6', 'wrong_price'),
  ('dddddddd-dddd-4ddd-8ddd-ddddddddddd4', 'cc000000-0000-4000-8000-0000000000d1', 'ee000000-0000-4000-8000-0000000000b7', 'wrong_price'),
  ('dddddddd-dddd-4ddd-8ddd-ddddddddddd4', 'cc000000-0000-4000-8000-0000000000d1', null, 'wrong_price'),
  ('dddddddd-dddd-4ddd-8ddd-ddddddddddd4', 'cc000000-0000-4000-8000-0000000000d2', 'ee000000-0000-4000-8000-0000000000b6', 'other'),
  ('dddddddd-dddd-4ddd-8ddd-ddddddddddd4', 'cc000000-0000-4000-8000-0000000000d2', 'ee000000-0000-4000-8000-0000000000b7', 'other'),
  ('dddddddd-dddd-4ddd-8ddd-ddddddddddd4', 'cc000000-0000-4000-8000-0000000000d2', null, 'other');
insert into public.usage_signals (tenant_id, user_id, signal, area, action) values
  ('dddddddd-dddd-4ddd-8ddd-ddddddddddd4', 'ee000000-0000-4000-8000-0000000000b6', 'undo_used', 'calls', 'call.undo'),
  ('dddddddd-dddd-4ddd-8ddd-ddddddddddd4', 'ee000000-0000-4000-8000-0000000000b7', 'undo_used', 'calls', 'call.undo'),
  ('dddddddd-dddd-4ddd-8ddd-ddddddddddd4', null, 'undo_used', 'customers', 'customer.undo');

-- Echo: call e1 is flagged wrong_price by u1, u2, u3 and other by u4, u5, u6; call e2 is flagged other by u4 alone. No signals,
-- so every signal cell is hidden, but no flag cell is: the flags count calls, never people.
insert into public.calls (id, tenant_id, provider_conversation_id, status, disposition, duration_seconds, started_at) values
  ('cc000000-0000-4000-8000-0000000000e1', 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeee5', 'conv_pilot-e1', 'completed', 'info_only', 60, now()),
  ('cc000000-0000-4000-8000-0000000000e2', 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeee5', 'conv_pilot-e2', 'completed', 'info_only', 60, now());
insert into public.call_feedback (tenant_id, call_id, user_id, reason) values
  ('eeeeeeee-eeee-4eee-8eee-eeeeeeeeeee5', 'cc000000-0000-4000-8000-0000000000e1', 'ee000000-0000-4000-8000-0000000000b1', 'wrong_price'),
  ('eeeeeeee-eeee-4eee-8eee-eeeeeeeeeee5', 'cc000000-0000-4000-8000-0000000000e1', 'ee000000-0000-4000-8000-0000000000b2', 'wrong_price'),
  ('eeeeeeee-eeee-4eee-8eee-eeeeeeeeeee5', 'cc000000-0000-4000-8000-0000000000e1', 'ee000000-0000-4000-8000-0000000000b3', 'wrong_price'),
  ('eeeeeeee-eeee-4eee-8eee-eeeeeeeeeee5', 'cc000000-0000-4000-8000-0000000000e1', 'ee000000-0000-4000-8000-0000000000b4', 'other'),
  ('eeeeeeee-eeee-4eee-8eee-eeeeeeeeeee5', 'cc000000-0000-4000-8000-0000000000e1', 'ee000000-0000-4000-8000-0000000000b5', 'other'),
  ('eeeeeeee-eeee-4eee-8eee-eeeeeeeeeee5', 'cc000000-0000-4000-8000-0000000000e1', 'ee000000-0000-4000-8000-0000000000b6', 'other'),
  ('eeeeeeee-eeee-4eee-8eee-eeeeeeeeeee5', 'cc000000-0000-4000-8000-0000000000e2', 'ee000000-0000-4000-8000-0000000000b4', 'other');

-- Foxtrot: ONE person (u7) flags call f1 as wrong_price and call f2 as other; f3 is not flagged; one failed save.
insert into public.calls (id, tenant_id, provider_conversation_id, status, disposition, duration_seconds, started_at) values
  ('cc000000-0000-4000-8000-0000000000f1', 'ffffffff-ffff-4fff-8fff-fffffffffff6', 'conv_pilot-f1', 'completed', 'info_only', 60, now()),
  ('cc000000-0000-4000-8000-0000000000f2', 'ffffffff-ffff-4fff-8fff-fffffffffff6', 'conv_pilot-f2', 'completed', 'info_only', 60, now()),
  ('cc000000-0000-4000-8000-0000000000f3', 'ffffffff-ffff-4fff-8fff-fffffffffff6', 'conv_pilot-f3', 'completed', 'info_only', 60, now());
insert into public.call_feedback (tenant_id, call_id, user_id, reason) values
  ('ffffffff-ffff-4fff-8fff-fffffffffff6', 'cc000000-0000-4000-8000-0000000000f1', 'ee000000-0000-4000-8000-0000000000b7', 'wrong_price'),
  ('ffffffff-ffff-4fff-8fff-fffffffffff6', 'cc000000-0000-4000-8000-0000000000f2', 'ee000000-0000-4000-8000-0000000000b7', 'other');
insert into public.usage_signals (tenant_id, user_id, signal, area, action) values
  ('ffffffff-ffff-4fff-8fff-fffffffffff6', 'ee000000-0000-4000-8000-0000000000b7', 'save_failed', 'calls', 'call.follow_up');

-- Alpha: two calls were marked done last week (an hour before Monday) and set back this
-- week, so this week has two set-backs and no call marked done. The old cell counted them against calls marked done this
-- week and read "2 of 0".
insert into public.audit_log (tenant_id, actor_kind, action, resource_type, resource_id, metadata, created_at) values
  ('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa1', 'user', 'call.follow_up_status_set', 'call', 'cc000000-0000-4000-8000-0000000000c1',
   '{"from": "needs_action", "to": "done"}', (pg_temp.cur_monday('America/New_York')::timestamp at time zone 'America/New_York') - interval '1 hour'),
  ('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa1', 'user', 'call.follow_up_status_set', 'call', 'cc000000-0000-4000-8000-0000000000c2',
   '{"from": "needs_action", "to": "done"}', (pg_temp.cur_monday('America/New_York')::timestamp at time zone 'America/New_York') - interval '1 hour'),
  ('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa1', 'user', 'call.follow_up_status_set', 'call', 'cc000000-0000-4000-8000-0000000000c1',
   '{"from": "done", "to": "needs_action"}', now()),
  ('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa1', 'user', 'call.follow_up_status_set', 'call', 'cc000000-0000-4000-8000-0000000000c2',
   '{"from": "done", "to": "needs_action"}', now());

create function pg_temp.claims(p_uid text, p_email text, p_aal text, p_method text, p_age_hours numeric) returns text language sql as $f$
  select json_strip_nulls(json_build_object('sub', p_uid, 'role', 'authenticated', 'email', p_email, 'iat', extract(epoch from now())::bigint, 'aal', p_aal,
    'amr', case when p_age_hours is null then null
                else json_build_array(json_build_object('method', p_method,
                       'timestamp', extract(epoch from now() - p_age_hours * interval '1 hour')::bigint)) end))::text
$f$;
create function pg_temp.viewed_n(p_tenant uuid) returns integer language sql security definer set search_path = '' as $f$
  select count(*)::int from public.audit_log where action = 'platform.pilot_viewed' and tenant_id = p_tenant;
$f$;
-- The stored answers. Created BEFORE pg_temp.cell: a LANGUAGE sql body is analysed when the function is created
-- (check_function_bodies is on in CI), so the table it reads has to exist first.
create temp table answers (k text primary key, v jsonb);
grant all on answers to authenticated;
-- One metric cell of a stored answer, and its parts as text ('null' when the JSON value is null or the cell is missing).
create function pg_temp.cell(p_ans text, p_key text) returns jsonb language sql as $f$
  select e from answers a, jsonb_array_elements(a.v -> 'metrics') e where a.k = p_ans and e ->> 'key' = p_key
$f$;
create function pg_temp.val(p_ans text, p_key text) returns text language sql as $f$
  select coalesce((pg_temp.cell(p_ans, p_key) -> 'value')::text, 'missing') || ' of ' || coalesce((pg_temp.cell(p_ans, p_key) -> 'n')::text, 'missing')
$f$;
grant execute on function pg_temp.cur_monday(text), pg_temp.claims(text, text, text, text, numeric), pg_temp.viewed_n(uuid),
  pg_temp.cell(text, text), pg_temp.val(text, text) to public;

-- ------------------------------------------------------------ structure and grants
select has_function('public', 'platform_pilot_review', array['uuid', 'date'], 'the pilot review function exists');
select is(has_function_privilege('anon', 'public.platform_pilot_review(uuid, date)', 'execute'), false, 'anon cannot run it');
select is(has_function_privilege('authenticated', 'public.platform_pilot_review(uuid, date)', 'execute'), true,
  'a signed-in user can reach it (the body refuses anyone who is not an active admin)');
select is((select count(*)::int from pg_proc p where p.pronamespace = 'public'::regnamespace and p.proname = 'platform_pilot_review'
           and p.prosecdef and p.proconfig = array['search_path=""']), 1, 'it is SECURITY DEFINER with an empty search_path');
select is(has_function_privilege('authenticated', 'private.pilot_metric(text, text, text, text, text, text, bigint, bigint, boolean)', 'execute'), false,
  'the cell helper is not reachable by a signed-in user');

-- ------------------------------------------------------------ [X] refused below aal2, for members, for a stale totp
set local role authenticated;
select set_config('request.jwt.claims', pg_temp.claims('ee000000-0000-4000-8000-0000000000b1', 'pilot-owner-a@synthetic.test', 'aal2', 'totp', 0), true);
insert into answers select 'm1', public.platform_pilot_review('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa1', pg_temp.cur_monday('America/New_York'));
select set_config('request.jwt.claims', pg_temp.claims('ee000000-0000-4000-8000-0000000000a1', 'pilot-admin@synthetic.test', 'aal1', 'password', 0), true);
insert into answers select 'm2', public.platform_pilot_review('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa1', pg_temp.cur_monday('America/New_York'));
select set_config('request.jwt.claims', pg_temp.claims('ee000000-0000-4000-8000-0000000000a1', 'pilot-admin@synthetic.test', 'aal2', 'totp', 30), true);
insert into answers select 'm3', public.platform_pilot_review('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa1', pg_temp.cur_monday('America/New_York'));
select set_config('request.jwt.claims', pg_temp.claims('ee000000-0000-4000-8000-0000000000a1', 'pilot-admin@synthetic.test', 'aal2', 'password', 0), true);
insert into answers select 'm4', public.platform_pilot_review('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa1', pg_temp.cur_monday('America/New_York'));
select is((select v::text from answers where k = 'm1'), '{"error": "not_found"}', '[X] a member and owner of the business, even at aal2, gets not_found');
select is((select v::text from answers where k = 'm2'), '{"error": "not_found"}', '[X] an admin at aal1 gets not_found');
select is((select v::text from answers where k = 'm3'), '{"error": "not_found"}', '[X] an admin at aal2 with a 30 hour old totp gets not_found');
select is((select v::text from answers where k = 'm4'), '{"error": "not_found"}', 'an admin whose only amr entry is a password gets not_found');
select is(pg_temp.viewed_n('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa1'), 0, 'the refusals wrote no audit row');

-- ------------------------------------------------------------ unknown ids and bad weeks (fresh aal2 admin)
select set_config('request.jwt.claims', pg_temp.claims('ee000000-0000-4000-8000-0000000000a1', 'pilot-admin@synthetic.test', 'aal2', 'totp', 0), true);
insert into answers select 'u1', public.platform_pilot_review('99999999-9999-4999-8999-999999999999', null);
insert into answers select 'u2', public.platform_pilot_review(null, null);
select is((select v ->> 'error' from answers where k = 'u1') || '|' || (select v ->> 'error' from answers where k = 'u2'), 'not_found|not_found',
  'an unknown business and a null business are both not_found');
insert into answers select 'w1', public.platform_pilot_review('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa1', pg_temp.cur_monday('America/New_York') + 1);
insert into answers select 'w2', public.platform_pilot_review('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa1', pg_temp.cur_monday('America/New_York') + 7);
insert into answers select 'w3', public.platform_pilot_review('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa1', date '2025-12-29');
select is((select v ->> 'error' from answers where k = 'w1'), 'invalid', 'a week that does not start on a Monday is invalid');
select is((select v ->> 'error' from answers where k = 'w2'), 'invalid', 'a week in the future is invalid');
select is((select v ->> 'error' from answers where k = 'w3'), 'invalid', 'a week before 2026 is invalid');
select is(pg_temp.viewed_n('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa1'), 0, 'and none of them wrote an audit row');

-- ------------------------------------------------------------ the review of Alpha, current week
insert into answers select 'a1', public.platform_pilot_review('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa1', pg_temp.cur_monday('America/New_York'));
select is((select v ->> 'ok' from answers where k = 'a1'), 'true', 'a fresh aal2 admin gets the review');
select is((select v #>> '{tenant,name}' || '|' || (v #>> '{tenant,timezone}') from answers where k = 'a1'), 'Pilot Alpha (synthetic)|America/New_York', 'it names the business and its zone');
select is((select (v #>> '{week,start}')::date = pg_temp.cur_monday('America/New_York') and (v #>> '{week,end}')::date = pg_temp.cur_monday('America/New_York') + 6
                  and (v #>> '{week,current_start}')::date = pg_temp.cur_monday('America/New_York')
           from answers where k = 'a1'), true, 'the week runs Monday to Sunday and reports the current Monday');
select is(pg_temp.val('a1', 'calls_answered'), '4 of 6',
  'the week boundary is the business''s own midnight: 6 calls recorded (the 30 day old call and the one a second before Monday are out), 4 answered (spam and failed are not)');
select is(pg_temp.val('a1', 'verified_outcomes'), '2 of 4', 'verified outcomes: the job and the callback, not the info call');
select is(pg_temp.val('a1', 'abandoned_fast'), '1 of 6', 'one call under 10 seconds');
select is(pg_temp.val('a1', 'jobs_from_calls'), '1 of null', 'one job from a call (a plain count has no n)');
select is(pg_temp.val('a1', 'jobs_complete'), '1 of 1', 'the job has work, an address and a phone number');
select is(pg_temp.val('a1', 'callbacks_recorded'), '1 of null', 'one callback recorded');
select is(pg_temp.cell('a1', 'calls_answered') ->> 'definition' <> '' and pg_temp.cell('a1', 'calls_answered') ->> 'shape' = 'ratio'
          and pg_temp.cell('a1', 'jobs_overdue_next_step') ->> 'window' = 'now', true, 'every cell has a definition, a shape and a window');
select is((select count(*)::int from answers a, jsonb_array_elements(a.v -> 'metrics') e where a.k = 'a1' and coalesce(e ->> 'definition', '') = ''), 0,
  'no metric is missing its definition');

-- Calls set back from done is a plain count of the week's set-backs, whichever week the call was marked done in.
select is(pg_temp.val('a1', 'reopened_after_done') || '|' || (pg_temp.cell('a1', 'reopened_after_done') ->> 'shape'), '2 of null|count',
  'two calls marked done last week and set back this week read "2", a plain count with no denominator');
select is(pg_temp.val('a1', 'marked_done'), '0 of null', 'and nothing was marked done this week, so the set-backs have no calls to be counted against');

-- Flags count calls, never people. Alpha: wrong_price on c1 (3 people), wrong_information on c2 (u1), other on c3 (u1).
select is(pg_temp.val('a1', 'feedback_wrong_information') || '|' || (pg_temp.cell('a1', 'feedback_wrong_information') ->> 'suppressed'),
  '1 of null|false', 'one person flagged wrong information: the call count is shown');
select is(pg_temp.val('a1', 'feedback_wrong_price') || '|' || (pg_temp.cell('a1', 'feedback_wrong_price') ->> 'suppressed'), '1 of null|false',
  'three people flagged one call as a wrong price: one call');
select is((select count(*)::int from answers a, jsonb_array_elements(a.v -> 'metrics') e
           where a.k = 'a1' and e ->> 'key' like 'feedback\_%' and (e ->> 'suppressed')::boolean), 0, 'no reason cell is hidden');
select is((pg_temp.cell('a1', 'false_commitments') ->> 'suppressed') || '|' || pg_temp.val('a1', 'false_commitments'), 'false|2 of null',
  'false commitments: the two calls flagged with a commitment reason (c1 and c2)');
select is(pg_temp.val('a1', 'correction_rate'), '3 of 6', 'the correction rate (3 calls flagged of 6 recorded) is shown');
select is(pg_temp.val('a1', 'signal_undo_used'), '3 of null', 'undo used by three people: shown');
select is((pg_temp.cell('a1', 'signal_save_failed') ->> 'suppressed') || '|' || pg_temp.val('a1', 'signal_save_failed'), 'true|null of null',
  'save_failed 4 times by one person: suppressed');
select is((pg_temp.cell('a1', 'signal_undo_refused') ->> 'suppressed') || '|' || pg_temp.val('a1', 'signal_undo_refused'), 'false|0 of null',
  'a signal nobody raised is a plain 0, not a suppressed cell');

-- no person in the result
select is((select v::text ~ 'user_id' or v::text ~ 'ee000000-0000-4000-8000-0000000000b' or v::text ~ '@synthetic' from answers where k = 'a1'), false,
  'no user id, no user uuid and no email anywhere in the result');

-- metrics without a source
select is((select jsonb_array_length(v -> 'not_measured') from answers where k = 'a1'), 16, 'sixteen metrics are listed as not measured');
select is((select e ->> 'needs' from answers a, jsonb_array_elements(a.v -> 'not_measured') e where a.k = 'a1' and e ->> 'key' = 'knowledge_answered'), 'S3',
  'answers from approved facts are listed with "needs S3"');
select is((select count(*)::int from answers a, jsonb_array_elements(a.v -> 'not_measured') n, jsonb_array_elements(a.v -> 'metrics') m
           where a.k = 'a1' and n ->> 'key' = m ->> 'key'), 0, 'nothing is both measured and not measured');

-- the audit row
select is(pg_temp.viewed_n('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa1'), 1, 'one successful review wrote one audit row against that business');
select is((select actor_kind || '|' || metadata::text from public.audit_log where action = 'platform.pilot_viewed' order by id desc limit 1),
  'platform_admin|' || jsonb_build_object('week_start', pg_temp.cur_monday('America/New_York'))::text,
  'recorded as the platform admin with the week only (no values, no names)');

-- ------------------------------------------------------------ the default week is the last complete week
insert into answers select 'a0', public.platform_pilot_review('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa1', null);
select is((select (v #>> '{week,start}')::date = pg_temp.cur_monday('America/New_York') - 7 from answers where k = 'a0'), true,
  'a null week means the last complete week');
select is(pg_temp.val('a0', 'calls_answered'), '1 of 1', 'it holds the call from one second before Monday, and nothing from this week');

-- ------------------------------------------------------------ [X] another business sees none of Alpha's numbers
select set_config('request.jwt.claims', pg_temp.claims('ee000000-0000-4000-8000-0000000000a1', 'pilot-admin@synthetic.test', 'aal2', 'totp', 0), true);
insert into answers select 'b1', public.platform_pilot_review('bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbb2', pg_temp.cur_monday('America/Los_Angeles'));
select is((select v #>> '{tenant,name}' from answers where k = 'b1'), 'Pilot Beta (synthetic)', 'Beta''s own review answers');
select is(pg_temp.val('b1', 'calls_answered') || '|' || pg_temp.val('b1', 'jobs_from_calls') || '|' || pg_temp.val('b1', 'feedback_wrong_price'),
  '0 of 0|0 of null|0 of null', '[X] Beta shows none of Alpha''s calls, jobs or flags (its own flag count is a plain 0)');
select is((pg_temp.cell('b1', 'signal_save_failed') ->> 'suppressed') || '|' || pg_temp.val('b1', 'signal_save_failed'), 'true|null of null',
  '[X] cells from fewer than 3 people are suppressed: save_failed 4 for a business with one person');
-- Zeros: Beta has one person (u5), so a plain 0 would say which signals that person did NOT raise. Every cell of this kind hides.
select is((pg_temp.cell('b1', 'signal_undo_used') ->> 'suppressed') || '|' || pg_temp.val('b1', 'signal_undo_used'), 'true|null of null',
  'a business with one person hides undo_used even though nobody raised it (no plain zero)');
select is((select count(*)::int from answers a, jsonb_array_elements(a.v -> 'metrics') e
           where a.k = 'b1' and e ->> 'key' ~ '^signal_' and (e ->> 'suppressed')::boolean), 3,
  'a business with fewer than 3 people hides all three signal cells, zeros included');
select is(pg_temp.viewed_n('bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbb2'), 1, 'Beta''s review is recorded against Beta');
select is(pg_temp.viewed_n('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa1'), 2, 'and Alpha has exactly its own two reviews');

-- ------------------------------------------------------------ people rule edge cases (Gamma)
insert into answers select 'g1', public.platform_pilot_review('cccccccc-cccc-4ccc-8ccc-ccccccccccc3', pg_temp.cur_monday('America/Chicago'));
select is(pg_temp.val('g1', 'feedback_wrong_price') || '|' || pg_temp.val('g1', 'feedback_wrong_information') || '|' || pg_temp.val('g1', 'feedback_booking_problem'),
  '1 of null|1 of null|1 of null', 'reasons flagged by 3, 2 and 2 people (one of them departed) show their call counts');
select is(pg_temp.val('g1', 'feedback_other') || '|' || (pg_temp.cell('g1', 'feedback_other') ->> 'suppressed'), '0 of null|false',
  'a withdrawn flag is not counted');
select is(pg_temp.val('g1', 'signal_undo_used') || '|' || (pg_temp.cell('g1', 'signal_undo_used') ->> 'suppressed'), '3 of null|false',
  'a signal from two people and one who has left is shown');
select is((pg_temp.cell('g1', 'signal_undo_refused') ->> 'suppressed') || '|' || pg_temp.val('g1', 'signal_undo_refused'), 'true|null of null',
  'a signal from one person and one who has left is suppressed');

-- ------------------------------------------------------------ Delta: 3 people (one has left), nothing hidden, zeros stay plain
insert into answers select 'd1', public.platform_pilot_review('dddddddd-dddd-4ddd-8ddd-ddddddddddd4', pg_temp.cur_monday('America/Denver'));
select is(pg_temp.val('d1', 'feedback_wrong_price') || '|' || (pg_temp.cell('d1', 'feedback_wrong_price') ->> 'suppressed'), '1 of null|false',
  'two people and one who has left the business are 3 people: the cell is shown');
select is(pg_temp.val('d1', 'feedback_other') || '|' || pg_temp.val('d1', 'false_commitments') || '|' || pg_temp.val('d1', 'correction_rate'),
  '1 of null|1 of null|2 of 2', 'when no reason is hidden the totals and the parts are all shown');
select is(pg_temp.val('d1', 'feedback_promised_something') || '|' || (pg_temp.cell('d1', 'feedback_promised_something') ->> 'suppressed'), '0 of null|false',
  'a business with 3 people shows a reason nobody raised as a plain 0');
select is(pg_temp.val('d1', 'signal_save_failed') || '|' || (pg_temp.cell('d1', 'signal_save_failed') ->> 'suppressed'), '0 of null|false',
  'a business with 3 people shows a signal nobody raised as a plain 0');
select is(pg_temp.val('d1', 'signal_undo_used') || '|' || (pg_temp.cell('d1', 'signal_undo_used') ->> 'suppressed'), '3 of null|false',
  'and a signal from 3 people is shown');
select is((select count(*)::int from answers a, jsonb_array_elements(a.v -> 'metrics') e
           where a.k = 'd1' and (e ->> 'key' ~ '^(feedback_|signal_)' or e ->> 'key' in ('false_commitments', 'correction_rate'))
             and (e ->> 'suppressed')::boolean), 0, 'no flag or signal cell of Delta is hidden');

-- ------------------------------------------------------------ Echo: a hidden false_commitments hides every reason cell with it
insert into answers select 'e1', public.platform_pilot_review('eeeeeeee-eeee-4eee-8eee-eeeeeeeeeee5', pg_temp.cur_monday('America/Chicago'));
select is(pg_temp.val('e1', 'false_commitments') || '|'
          || (select count(*)::int from answers a, jsonb_array_elements(a.v -> 'metrics') e
              where a.k = 'e1' and e ->> 'key' ~ '^(feedback_|false_commitments|correction_rate)' and (e ->> 'suppressed')::boolean) || '|'
          || pg_temp.val('e1', 'correction_rate'),
  '1 of null|0|2 of 2', 'no flag cell is hidden: one call with a commitment reason, 2 of 2 calls flagged');

-- ------------------------------------------------------------ Foxtrot: one person, real flag counts, signal still hidden
insert into answers select 'f1', public.platform_pilot_review('ffffffff-ffff-4fff-8fff-fffffffffff6', pg_temp.cur_monday('America/Chicago'));
select is(pg_temp.val('f1', 'false_commitments') || '|' || pg_temp.val('f1', 'correction_rate') || '|' || pg_temp.val('f1', 'feedback_wrong_price')
          || '|' || pg_temp.val('f1', 'feedback_other') || '|' || pg_temp.val('f1', 'feedback_promised_something'),
  '1 of null|2 of 3|1 of null|1 of null|0 of null',
  'a business with one person shows its real flag counts: 1 call with a commitment reason, 2 of 3 calls flagged, plain 0 for a reason nobody raised');
select is((select count(*)::int from answers a, jsonb_array_elements(a.v -> 'metrics') e
           where a.k = 'f1' and e ->> 'key' ~ '^(feedback_|false_commitments|correction_rate)' and (e ->> 'suppressed')::boolean), 0,
  'none of its flag cells is hidden');
select is((pg_temp.cell('f1', 'signal_save_failed') ->> 'suppressed') || '|' || pg_temp.val('f1', 'signal_save_failed'), 'true|null of null',
  'but its one failed save is still hidden: that count is about one person');

reset role;
select * from finish();
rollback;
