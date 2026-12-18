-- Q80: a business's public phone number is set by platform staff only. The member function phone_number_save let any owner or
-- manager of any business claim a number first (the unique index then told the real business "taken"). Nothing in the app calls
-- it: the business never types this number, the connect step sets OUR line. So the member function is removed and a
-- service-role-only twin takes its place. No app code calls the twin yet: a staff action added later must check the platform admin first.
-- Reading stays as it was: phone_numbers_select shows a member only their own business's rows.
drop function public.phone_number_save(uuid, text, text, text);

create function public.phone_number_save_service(p_tenant_id uuid, p_public_number text, p_carrier text, p_note text, p_actor uuid)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_id uuid;
begin
  if p_public_number is null or p_public_number !~ '^\+[1-9][0-9]{6,14}$' then
    raise exception 'invalid_number' using errcode = '22023';
  end if;
  -- One of our forwarding numbers is never a customer's public number (any tenant's).
  if exists (select 1 from public.phone_numbers p where p.forwarding_did = p_public_number) then
    raise exception 'number_unavailable' using errcode = '22023';
  end if;
  begin
    insert into public.phone_numbers (tenant_id, public_number, carrier, note)
    values (p_tenant_id, p_public_number, private.clean_text(p_carrier, 80), private.clean_text(p_note, 300))
    on conflict (tenant_id, public_number) do update set carrier = excluded.carrier, note = excluded.note
    returning id into v_id;
  exception when unique_violation then
    raise exception 'number_unavailable' using errcode = '22023';
  end;
  perform private.write_audit(p_tenant_id, p_actor, case when p_actor is null then 'service' else 'platform_admin' end,
    'phone_number.saved', 'phone_number', v_id, '{}'::jsonb);
  return v_id;
end;
$$;

revoke all on function public.phone_number_save_service(uuid, text, text, text, uuid) from public, anon, authenticated;
grant execute on function public.phone_number_save_service(uuid, text, text, text, uuid) to service_role;
