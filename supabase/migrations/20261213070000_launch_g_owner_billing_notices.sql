-- Launch blocker Q23 (owner billing notices). Forward only; earlier migrations are not edited.
-- Business owners were never told three billing events because notify_service refused the kinds. They are accepted now,
-- with the rules payment_failed has: owners and managers receive them, the email switch is on by default (it can be turned
-- off in settings), one alert per (business, dedupe key), the same grouping, the same link (Alerts). billing_lapsed is
-- raised as urgent like payment_failed; the two refund notices are not. Nothing else about these functions changes.
-- A notice carries no amount: the words are fixed in the app (src/modules/notifications).

-- ---------------------------------------------------------------- the kinds a row may hold
alter table public.notification_events drop constraint notification_events_kind_check;
alter table public.notification_events add constraint notification_events_kind_check check (kind in ('call_needs_you', 'new_job',
  'visit_booked', 'visit_changed', 'visit_cancelled', 'booking_not_confirmed', 'calendar_disconnected', 'ingest_delayed', 'urgent_call',
  'customer_replied', 'caller_text_not_sent', 'texts_not_reaching_you', 'usage_80', 'usage_100', 'payment_failed',
  'billing_lapsed', 'refund_proposed', 'setup_fee_refunded'));
alter table public.notification_prefs drop constraint notification_prefs_kind_check;
alter table public.notification_prefs add constraint notification_prefs_kind_check check (kind in ('call_needs_you', 'new_job',
  'visit_booked', 'visit_changed', 'visit_cancelled', 'booking_not_confirmed', 'calendar_disconnected', 'ingest_delayed', 'urgent_call',
  'customer_replied', 'caller_text_not_sent', 'texts_not_reaching_you', 'usage_80', 'usage_100', 'payment_failed',
  'billing_lapsed', 'refund_proposed', 'setup_fee_refunded'));

-- ---------------------------------------------------------------- private.notification_kinds
create or replace function private.notification_kinds()
returns text[]
language sql
immutable
set search_path = ''
as $$
  select array['call_needs_you', 'new_job', 'visit_booked', 'visit_changed', 'visit_cancelled', 'booking_not_confirmed',
    'calendar_disconnected', 'ingest_delayed', 'urgent_call', 'customer_replied', 'caller_text_not_sent',
    'texts_not_reaching_you', 'usage_80', 'usage_100', 'payment_failed', 'billing_lapsed', 'refund_proposed',
    'setup_fee_refunded'];
$$;

-- ---------------------------------------------------------------- private.notify_default_email
create or replace function private.notify_default_email(p_kind text, p_role public.member_role)
returns boolean
language sql
immutable
set search_path = ''
as $$
  select p_kind in ('urgent_call', 'usage_100', 'payment_failed', 'billing_lapsed', 'refund_proposed', 'setup_fee_refunded')
    and p_role in ('owner', 'manager');
$$;

-- ---------------------------------------------------------------- public.notify_service
create or replace function public.notify_service(
  p_tenant_id uuid, p_kind text, p_subject_type text, p_subject_id uuid, p_dedupe_key text)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_id uuid;
begin
  if p_kind is null or p_kind not in ('usage_80', 'usage_100', 'payment_failed', 'ingest_delayed', 'billing_lapsed',
       'refund_proposed', 'setup_fee_refunded')
     or p_subject_type is null or p_subject_type not in ('system', 'call', 'lead', 'appointment', 'calendar_connection')
     or p_dedupe_key is null or char_length(p_dedupe_key) not between 1 and 200 then
    return jsonb_build_object('error', 'invalid');
  end if;
  if not exists (select 1 from public.tenants t where t.id = p_tenant_id) then
    return jsonb_build_object('error', 'not_found');
  end if;
  v_id := private.notify(p_tenant_id, p_kind, p_subject_type, p_subject_id, p_kind in ('payment_failed', 'usage_100', 'billing_lapsed'), p_dedupe_key);
  return jsonb_build_object('event_id', v_id, 'created', v_id is not null);
end;
$$;

revoke all on function public.notify_service(uuid, text, text, uuid, text) from public, anon, authenticated;
grant execute on function public.notify_service(uuid, text, text, uuid, text) to service_role;
