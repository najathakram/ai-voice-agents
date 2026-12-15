-- P49 review fixes. (1) Approving a price rule retires any other approved rule for the same tenant, service and start
-- date in the same transaction, so an edited price replaces the old one (evaluatePrice sees one rule, not two).
-- (2) transfer_destination_save switches the tenant's other active destination off in the same transaction instead of
-- raising one_active_destination. Every other check is unchanged. Grants carry over (same signatures).

create or replace function public.pricing_rule_approve(p_tenant_id uuid, p_rule_id uuid)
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
  if v_rule.status = 'approved' then
    return true;
  end if;
  if v_rule.status <> 'draft' then
    raise exception 'not_draft' using errcode = '55000';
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

create or replace function public.transfer_destination_save(p_tenant_id uuid, p_label text, p_phone_e164 text)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid uuid := auth.uid();
  v_label text;
  v_id uuid;
begin
  if v_uid is null then
    raise exception 'not authenticated' using errcode = '42501';
  end if;
  if not private.has_role(p_tenant_id, array['owner']::public.member_role[]) then
    raise exception 'not_allowed' using errcode = '42501';
  end if;
  v_label := private.clean_text(p_label, 80);
  if v_label is null or p_phone_e164 is null or p_phone_e164 !~ '^\+[1-9][0-9]{7,14}$' then
    raise exception 'invalid_destination' using errcode = '22023';
  end if;
  if private.is_our_number(p_phone_e164) then
    raise exception 'number_unavailable' using errcode = '22023';
  end if;
  update public.transfer_destinations set active = false
  where tenant_id = p_tenant_id and active and phone_e164 <> p_phone_e164;
  insert into public.transfer_destinations (tenant_id, label, phone_e164) values (p_tenant_id, v_label, p_phone_e164)
  on conflict (tenant_id, phone_e164) do update set label = excluded.label, active = true
  returning id into v_id;
  perform private.write_audit(p_tenant_id, v_uid, 'user', 'transfer_destination.saved', 'transfer_destination', v_id, '{}'::jsonb);
  return v_id;
end;
$$;
