-- Q132 (migration 20261222000000): billing_record_first_payment holds a setup line of another amount than the Checkout
-- recorded, in the same call that records the payment. The amount compared is the line before discount. Synthetic data only.
begin;
create extension if not exists pgtap with schema extensions;
set search_path = public, extensions;

select plan(13);

insert into public.tenants (id, slug, name, status)
select ('a1320000-0000-4000-8000-00000000000' || i)::uuid, 'q132-' || i, 'Q132 ' || i || ' (synthetic)', 'active'
from generate_series(1, 9) i;

-- A business with a subscription; p_terms = what the Checkout recorded (null = never recorded).
create function pg_temp.pay(p_i int, p_terms integer, p_line integer, p_subtotal integer, p_tax integer default 0)
returns text
language plpgsql
as $fn$
declare v_t uuid := ('a1320000-0000-4000-8000-00000000000' || p_i)::uuid; v_n text := 'q132' || p_i; r jsonb;
begin
  perform public.billing_link_customer(v_t, 'cus_' || v_n);
  if p_terms is not null then perform public.billing_record_checkout_terms(v_t, p_terms); end if;
  perform public.billing_apply_subscription('cus_' || v_n, 'sub_' || v_n, 'standard', 'active', false, false, now() - interval '1 day', now() + interval '29 days', null, now());
  r := public.billing_record_first_payment('cus_' || v_n, 'sub_' || v_n, 'in_' || v_n, 'pi_' || v_n, 'ch_' || v_n, 'usd', p_line, p_tax, 90500, 0, now(), p_subtotal);
  return (select concat_ws('/', d.state, d.hold_reason, d.amount_cents) from public.setup_fee_refunds d where d.tenant_id = v_t)
    || ' ' || concat_ws('/', r->>'d4_state', r->>'d4_hold_reason');
end;
$fn$;

select is((select array_agg(has_function_privilege(r, 'public.billing_record_first_payment(text, text, text, text, text, text, integer, integer, integer, integer, timestamptz, integer)', 'execute') order by r)
           from unnest(array['anon', 'authenticated', 'service_role']) r), array[false, false, true],
  'only the service role can run it');
select is((select count(*)::int from pg_proc where proname = 'billing_record_first_payment' and pronamespace = 'public'::regnamespace), 1,
  'the function without the subtotal argument is gone');

select is(pg_temp.pay(1, 59900, 59900, 59900, 700), 'eligible/60600 eligible', 'the recorded amount: eligible for line plus tax');
select is(pg_temp.pay(2, 59900, 60000, 60000, 700), 'held/setup_mismatch/60700 held/setup_mismatch', 'another amount: held from the start, with what was billed');
select is(pg_temp.pay(3, 59900, 49900, 59900), 'eligible/49900 eligible', 'a discount does not make the agreed amount wrong');
select is(pg_temp.pay(4, 59900, 49900, null), 'held/setup_mismatch/49900 held/setup_mismatch', 'no subtotal given: the line is compared, which holds');
select is(pg_temp.pay(5, 59900, null, null), 'held/setup_line_missing/0 held/setup_line_missing', 'no setup line');
select is(pg_temp.pay(6, 59900, 0, 59900), 'held/setup_line_missing/0 held/setup_line_missing', 'a setup line of 0 counts as none');
select is(pg_temp.pay(7, 0, 59900, 59900), 'held/setup_mismatch/0 held/setup_mismatch', 'recorded 0 and a setup line');
select is(pg_temp.pay(8, null, 60000, 60000), 'eligible/60000 eligible', 'nothing recorded: the invoice is trusted');
select is(pg_temp.pay(9, 0, null, null), 'not_offered/0 not_offered', 'recorded 0 and no setup line');

select is((public.billing_record_first_payment('cus_q1321', 'sub_q1321', 'in_q132z', null, null, 'usd', null, 0, 0, 0, now(), null))->>'reason',
  'zero_amount', 'a payment of 0 is refused');
select throws_ok($$select public.billing_record_first_payment('cus_q1321', 'sub_q1321', 'in_q132y', null, null, 'usd', 1, 0, 1, 0, now(), -1)$$,
  '22023', 'invalid payment', 'a negative subtotal is refused');

select * from finish();
rollback;
