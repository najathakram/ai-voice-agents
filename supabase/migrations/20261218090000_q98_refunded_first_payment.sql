-- Q98 (owner ruling 2026-12-18): a first payment refunded IN FULL means the business never paid. The spend gate
-- (private.tenant_may_spend, read by tenant_may_spend_service, texts, invitations and the staff Connect guard) now counts a
-- payment only while some of it is kept: amount_refunded_cents < amount_captured_cents. A partial refund (the setup fee
-- refund, or any refund of less than the charge) changes nothing. Same signature and grants as 20261216220000; only the
-- body changes. The rows stay: refund and reconcile bookkeeping still read "a payment row exists".
create or replace function private.tenant_may_spend(p_tenant uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (select 1 from public.tenants t
                 where t.id = p_tenant
                   and (t.signed_up_by is null
                        or exists (select 1 from public.billing_payments p
                                   where p.tenant_id = t.id and p.amount_refunded_cents < p.amount_captured_cents)));
$$;
