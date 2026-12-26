import "server-only";
import Stripe from "stripe";
import { getConfig } from "@/server/config";
import {
  StripeApiError,
  type CheckoutSessionParams,
  type InvoiceItemParams,
  type PriceInvoiceItemParams,
  type RefundParams,
  type StripeAvailability,
  type StripeBilling,
  type StripeCharge,
  type StripeCheckoutSession,
  type StripeInvoice,
  type StripeInvoiceItem,
  type StripePrice,
  type StripeRefund,
  type StripeSubscription,
} from "./billing";

/**
 * The only file that imports the stripe SDK (stripe@23.3.0, pinned to API 2026-11-18.endive). It maps between the SDK's
 * snake_case objects and the camelCase interface in billing.ts. Without STRIPE_SECRET_KEY it reports "not configured";
 * a live key (secret sk_live_ or restricted rk_live_) outside production, or a test key in production, is refused here. Every create carries an Idempotency-Key.
 */
export const STRIPE_API_VERSION = "2026-11-18.endive" as const;

/** The webhook signature check (HMAC over the raw body, 300 s tolerance by default), kept here with the SDK import. */
export interface ConstructedEvent {
  id: string;
  type: string;
  created: number;
  livemode: boolean;
  data: { object: Record<string, unknown> };
}

export function constructStripeEvent(
  rawBody: string,
  signatureHeader: string,
  secret: string,
  toleranceSeconds?: number,
): ConstructedEvent {
  const event = Stripe.webhooks.constructEvent(rawBody, signatureHeader, secret, toleranceSeconds);
  return {
    id: event.id,
    type: event.type,
    created: event.created,
    livemode: event.livemode,
    data: { object: event.data.object as unknown as Record<string, unknown> },
  };
}

// ---------------------------------------------------------------- pure mappers (exported for unit tests)

/** Subscription-mode Checkout parameters. No `discounts`, promotion codes off: pinned by a unit test. */
export function toCheckoutSessionParams(p: CheckoutSessionParams): Stripe.Checkout.SessionCreateParams {
  return {
    mode: "subscription",
    customer: p.customerId,
    line_items: p.lineItems.map((l) => ({ price: l.priceId, quantity: l.quantity })),
    client_reference_id: p.clientReferenceId,
    metadata: p.metadata,
    success_url: p.successUrl,
    cancel_url: p.cancelUrl,
    allow_promotion_codes: false,
    ...(p.trialPeriodDays || p.subscriptionMetadata
      ? {
          subscription_data: {
            ...(p.trialPeriodDays ? { trial_period_days: p.trialPeriodDays } : {}),
            ...(p.subscriptionMetadata ? { metadata: p.subscriptionMetadata } : {}),
          },
        }
      : {}),
  };
}

export function toRefundCreateParams(p: RefundParams): Stripe.RefundCreateParams {
  return {
    payment_intent: p.paymentIntentId,
    amount: p.amountCents,
    reason: p.reason,
    metadata: p.metadata,
  };
}

export function toInvoiceItemCreateParams(p: InvoiceItemParams): Stripe.InvoiceItemCreateParams {
  return {
    customer: p.customerId,
    subscription: p.subscriptionId,
    amount: p.amountCents,
    currency: p.currency,
    description: p.description,
    metadata: p.metadata,
  };
}

export function toPriceInvoiceItemCreateParams(p: PriceInvoiceItemParams): Stripe.InvoiceItemCreateParams {
  return { customer: p.customerId, subscription: p.subscriptionId, pricing: { price: p.priceId }, metadata: p.metadata };
}

function idOf(value: string | { id: string } | null | undefined): string | null {
  if (!value) return null;
  return typeof value === "string" ? value : value.id;
}

function mapPrice(p: Stripe.Price): StripePrice {
  return {
    id: p.id,
    active: p.active,
    currency: p.currency,
    unitAmountCents: p.unit_amount,
    type: p.type === "recurring" ? "recurring" : "one_time",
    recurringInterval: p.recurring?.interval ?? null,
    recurringIntervalCount: p.recurring?.interval_count ?? null,
  };
}

function mapSession(s: Stripe.Checkout.Session): StripeCheckoutSession {
  const status = s.status === "open" ? "open" : s.status === "complete" ? "complete" : s.status === "expired" ? "expired" : null;
  return { id: s.id, url: s.url, status };
}

function mapSubscription(s: Stripe.Subscription): StripeSubscription {
  const items = s.items?.data ?? [];
  const starts = items.map((i) => i.current_period_start);
  const ends = items.map((i) => i.current_period_end);
  const periodEnd = ends.length > 0 ? Math.max(...ends) : null;
  return {
    id: s.id,
    customerId: idOf(s.customer) ?? "",
    status: s.status,
    pauseCollection: s.pause_collection != null,
    // Q140: in flexible billing mode a portal cancel sets cancel_at and leaves the flag false. A later date renews first.
    cancelAtPeriodEnd: s.cancel_at_period_end || (s.cancel_at != null && periodEnd !== null && s.cancel_at <= periodEnd),
    canceledAt: s.canceled_at,
    currentPeriodStart: starts.length > 0 ? Math.min(...starts) : null,
    currentPeriodEnd: periodEnd,
    trialEnd: s.trial_end,
    metadata: s.metadata ?? {},
    priceIds: items.map((i) => i.price.id),
    created: s.created,
  };
}

function mapInvoice(i: Stripe.Invoice): StripeInvoice {
  const sub = i.parent?.subscription_details?.subscription;
  return {
    id: i.id as string,
    customerId: idOf(i.customer),
    subscriptionId: idOf(sub),
    subscriptionMetadata: i.parent?.subscription_details?.metadata ?? null,
    status: i.status,
    billingReason: i.billing_reason,
    currency: i.currency,
    amountPaidCents: i.amount_paid,
    paidAt: i.status_transitions?.paid_at ?? null,
    lines: (i.lines?.data ?? []).map((l) => ({
      id: l.id,
      priceId: idOf(l.pricing?.price_details?.price),
      invoiceItemId: idOf(l.parent?.invoice_item_details?.invoice_item),
      amountCents: l.amount,
      subtotalCents: l.subtotal,
      discountCents: (l.discount_amounts ?? []).reduce((sum, d) => sum + d.amount, 0),
      taxCents: (l.taxes ?? []).reduce((sum, t) => sum + t.amount, 0),
    })),
    payments: i.payments
      ? i.payments.data.map((p) => ({
          paymentIntentId: idOf(p.payment.payment_intent),
          chargeId: idOf(p.payment.charge),
          status: p.status,
        }))
      : null,
  };
}

function mapInvoiceItem(i: Stripe.InvoiceItem): StripeInvoiceItem {
  return {
    id: i.id,
    customerId: idOf(i.customer) ?? "",
    amountCents: i.amount,
    currency: i.currency,
    invoiceId: idOf(i.invoice),
    metadata: i.metadata ?? {},
  };
}

function mapRefund(r: Stripe.Refund): StripeRefund {
  return {
    id: r.id,
    status: r.status,
    amountCents: r.amount,
    currency: r.currency,
    chargeId: idOf(r.charge),
    paymentIntentId: idOf(r.payment_intent),
    metadata: r.metadata ?? {},
    failureReason: r.failure_reason ?? null,
  };
}

function mapCharge(c: Stripe.Charge): StripeCharge {
  return {
    id: c.id,
    amountCents: c.amount,
    amountCapturedCents: c.amount_captured,
    amountRefundedCents: c.amount_refunded,
    currency: c.currency,
    disputed: c.disputed,
    paymentIntentId: idOf(c.payment_intent),
    customerId: idOf(c.customer),
  };
}

// ---------------------------------------------------------------- adapter

async function call<T>(run: () => Promise<T>): Promise<T> {
  try {
    return await run();
  } catch (error) {
    if (error instanceof Stripe.errors.StripeError) {
      throw new StripeApiError(error.code ?? error.type ?? "unknown", error.statusCode);
    }
    throw new StripeApiError("unknown");
  }
}

const LIST_LIMIT = 100;

/** `httpClient` is a test seam: the contract tests answer every call with the official fixtures instead of the network. */
export function createStripeBilling(secretKey: string, httpClient?: NonNullable<ConstructorParameters<typeof Stripe>[1]>["httpClient"]): StripeBilling {
  const stripe = new Stripe(secretKey, { apiVersion: STRIPE_API_VERSION, maxNetworkRetries: 2, timeout: 20_000, ...(httpClient ? { httpClient } : {}) });
  return {
    customers: {
      create: (params, key) =>
        call(async () => {
          const c = await stripe.customers.create(
            { name: params.name, metadata: { tenant_id: params.tenantId } },
            { idempotencyKey: key.idempotencyKey },
          );
          return { id: c.id, tenantId: c.metadata?.tenant_id ?? null };
        }),
      retrieve: (id) =>
        call(async () => {
          try {
            const c = await stripe.customers.retrieve(id);
            if (c.deleted) return null;
            return { id: c.id, tenantId: c.metadata?.tenant_id ?? null };
          } catch (error) {
            if (error instanceof Stripe.errors.StripeError && error.statusCode === 404) return null;
            throw error;
          }
        }),
    },
    prices: {
      retrieve: (id) => call(async () => mapPrice(await stripe.prices.retrieve(id))),
    },
    checkoutSessions: {
      create: (params, key) =>
        call(async () =>
          mapSession(
            await stripe.checkout.sessions.create(toCheckoutSessionParams(params), {
              idempotencyKey: key.idempotencyKey,
            }),
          ),
        ),
      listOpen: (customerId) =>
        call(async () => {
          const list = await stripe.checkout.sessions.list({ customer: customerId, status: "open", limit: LIST_LIMIT });
          return list.data.map(mapSession);
        }),
      expire: (id) =>
        call(async () => {
          await stripe.checkout.sessions.expire(id);
        }),
    },
    billingPortalSessions: {
      create: (params, key) =>
        call(async () => {
          const s = await stripe.billingPortal.sessions.create(
            {
              customer: params.customerId,
              return_url: params.returnUrl,
              ...(params.configurationId ? { configuration: params.configurationId } : {}),
            },
            { idempotencyKey: key.idempotencyKey },
          );
          return { url: s.url };
        }),
    },
    subscriptions: {
      retrieve: (id) => call(async () => mapSubscription(await stripe.subscriptions.retrieve(id))),
      list: ({ customerId }) =>
        call(async () => {
          const list = await stripe.subscriptions.list({ customer: customerId, status: "all", limit: LIST_LIMIT });
          return list.data.map(mapSubscription);
        }),
    },
    invoices: {
      retrieve: (id, opts) =>
        call(async () =>
          mapInvoice(await stripe.invoices.retrieve(id, opts?.expandPayments ? { expand: ["payments"] } : {})),
        ),
      list: ({ customerId, subscriptionId }) =>
        call(async () => {
          // Every page: the first payment is the oldest invoice, which is on the last page.
          const all = await stripe.invoices
            .list({ customer: customerId, ...(subscriptionId ? { subscription: subscriptionId } : {}), limit: LIST_LIMIT })
            .autoPagingToArray({ limit: 10_000 });
          return all.map(mapInvoice);
        }),
      void: (id) =>
        call(async () => {
          await stripe.invoices.voidInvoice(id);
        }),
    },
    invoiceItems: {
      create: (params, key) =>
        call(async () =>
          mapInvoiceItem(
            await stripe.invoiceItems.create(toInvoiceItemCreateParams(params), { idempotencyKey: key.idempotencyKey }),
          ),
        ),
      createForPrice: (params, key) =>
        call(async () => {
          const made = await stripe.invoiceItems.create(toPriceInvoiceItemCreateParams(params), { idempotencyKey: key.idempotencyKey });
          return { ...mapInvoiceItem(made), ...(made.lastResponse.headers["idempotent-replayed"] === "true" ? { replayed: true } : {}) };
        }),
      list: ({ customerId, pending }) =>
        call(async () => {
          const all = await stripe.invoiceItems
            .list({ customer: customerId, ...(pending === undefined ? {} : { pending }), limit: LIST_LIMIT })
            .autoPagingToArray({ limit: 10_000 });
          return all.map(mapInvoiceItem);
        }),
      delete: (id) =>
        call(async () => {
          await stripe.invoiceItems.del(id);
        }),
    },
    refunds: {
      create: (params, key) =>
        call(async () =>
          mapRefund(await stripe.refunds.create(toRefundCreateParams(params), { idempotencyKey: key.idempotencyKey })),
        ),
      list: ({ paymentIntentId }) =>
        call(async () => {
          const list = await stripe.refunds.list({ payment_intent: paymentIntentId, limit: LIST_LIMIT });
          return list.data.map(mapRefund);
        }),
    },
    charges: {
      retrieve: (id) => call(async () => mapCharge(await stripe.charges.retrieve(id))),
      listForPaymentIntent: (paymentIntentId) =>
        call(async () => {
          const list = await stripe.charges.list({ payment_intent: paymentIntentId, limit: LIST_LIMIT });
          return list.data.map(mapCharge);
        }),
      hasDispute: (chargeId) => call(async () => (await stripe.disputes.list({ charge: chargeId, limit: 1 })).data.length > 0),
    },
  };
}

/**
 * Production takes live keys only: sk_live_ (secret) or rk_live_ (restricted), so test customers never sit on real
 * businesses. Everywhere else takes test keys only, so staging and local runs can never charge a real card. Anything else
 * is treated as not configured.
 */
export function isUsableStripeKey(key: string, appEnv: string): boolean {
  if (appEnv === "production") return /^(sk|rk)_live_/.test(key);
  return /^(sk|rk)_test_/.test(key);
}

/** The adapter, or "not configured" when STRIPE_SECRET_KEY is unset or not allowed in this environment. */
export async function getStripeBilling(): Promise<StripeAvailability> {
  const env = await getConfig();
  const key = env.STRIPE_SECRET_KEY;
  if (!key || !isUsableStripeKey(key, env.APP_ENV)) return { ok: false, reason: "not_configured" };
  return { ok: true, stripe: createStripeBilling(key) };
}
