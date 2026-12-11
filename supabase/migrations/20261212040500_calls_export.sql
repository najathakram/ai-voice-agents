-- S6 B5 | Calls CSV export: the one audited write behind the Export button.
-- Decision: factory/briefs/2026-12-11-s6/decision.md section 5 (CSV). Requirements: UC20, UC21 (CSV first).
--
-- The route /api/exports/calls reads the calls through the member's own session (RLS), then calls this function with
-- the number of rows it is about to send. The file is only sent after this returns ok, so no export leaves without an
-- audit row (L-010).
--
-- Rules kept (RULES.md):
--  * owner and manager only; staff, other businesses, unknown ids and suspended businesses all answer {error:'not_found'};
--  * audit metadata holds the outcome enum, the row count and the window enum only, never the search words, names or numbers.
--
-- p_since is optional: null (all time) or '7d' (the Last 7 days window), kept in the audit row so a 7-day export can be told
-- from an all-time one. Three-argument calls keep working.
--
-- Answers:
--   {ok:true}
--   {error:'not_found'}   not an owner or manager of this tenant (or no such tenant, or suspended)
--   {error:'invalid'}     outcome outside the list below, a count outside 0 to 5000, or a window other than 7d

create or replace function public.calls_export_record(p_tenant_id uuid, p_outcome text, p_count integer, p_since text default null)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid uuid := auth.uid();
begin
  if v_uid is null then
    raise exception 'not authenticated' using errcode = '42501';
  end if;
  if p_tenant_id is null
     or not private.has_role(p_tenant_id, array['owner', 'manager']::public.member_role[]) then
    return jsonb_build_object('error', 'not_found');
  end if;
  -- The outcome values are the Calls filter chips (src/modules/calls/outcome-filter.ts): all, needs, done and the
  -- eight call dispositions. 5000 is the most rows one export holds.
  if p_outcome is null
     or p_outcome not in ('all', 'needs', 'done', 'booked', 'booking_pending', 'lead_captured', 'callback_requested',
       'transferred', 'info_only', 'abandoned', 'spam', 'unknown')
     or p_count is null or p_count < 0 or p_count > 5000
     or (p_since is not null and p_since <> '7d') then
    return jsonb_build_object('error', 'invalid');
  end if;

  perform private.write_audit(p_tenant_id, v_uid, 'user', 'calls.exported', 'calls', null,
    jsonb_build_object('outcome', p_outcome, 'count', p_count) || case when p_since is null then '{}'::jsonb else jsonb_build_object('since', p_since) end);
  return jsonb_build_object('ok', true);
end;
$$;
revoke all on function public.calls_export_record(uuid, text, integer, text) from public, anon;
grant execute on function public.calls_export_record(uuid, text, integer, text) to authenticated;
