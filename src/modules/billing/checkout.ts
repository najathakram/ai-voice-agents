import "server-only";
import { createHash, randomUUID } from "node:crypto";
import type { SupabaseClient } from "@supabase/supabase-js";
import { StripeApiError, type StripeBilling, type StripePrice } from "@/integrations/stripe/billing";
import { getStripeBilling } from "@/integrations/stripe/client";
import { createServiceClient } from "@/server/supabase-admin";
import { getActivePlan, includesSetupLine } from "./plan";
import { isTerminalSubscriptionStatus, type BillingPlan } from "./types";

/**
 * The one choke point that starts a Checkout session or a Portal session (decision: Checkout, Portal). Every rule lives
 * here so a pin test can hold it: refuse while a subscription is live or a session is open; the Prices must equal the plan
 * row in amount and currency; no discounts and no promotion codes; the setup line is sent only when the plan row has a setup
 * fee and the business has not already paid one; what was really sent is recorded before the buyer can pay.
 * The tenant comes from the caller's checked role, never from a request body. No amount is written in this file.
 */

/**
 * Subscription metadata written only by our own Checkout, when it agreed a setup fee: the setup Price it was agreed at.
 * The first payment recognises the setup line by it (Q129), and only a subscription that carries it gets a trial's setup
 * item (Q130).
 */
export const SETUP_PRICE_METADATA = "checkout_setup_price";

export type CheckoutRefusal =
  | "not_configured"
  | "plan_unavailable"
  | "prices_missing"
  | "price_mismatch"
  | "already_subscribed"
  | "session_open"
  | "stripe_error";

export type CheckoutResult =
  | { ok: true; url: string }
  | { ok: false; reason: Exclude<CheckoutRefusal, "session_open"> }
  | { ok: false; reason: "session_open"; resumeUrl: string | null };

export type PortalResult =
  | { ok: true; url: string }
  | { ok: false; reason: "not_configured" | "plan_unavailable" | "no_customer" | "stripe_error" };

/** What checkout needs from our own database. Every method is scoped to one tenant. */
export interface BillingCheckoutStore {
  listSubscriptionStatuses(tenantId: string): Promise<string[]>;
  /** True when the business has paid a first invoice before (a returning business). */
  hasPaymentHistory(tenantId: string): Promise<boolean>;
  getCustomerId(tenantId: string): Promise<string | null>;
  /** Maps the Stripe customer to the tenant (first writer wins) and returns the id that is stored. */
  linkCustomer(tenantId: string, stripeCustomerId: string): Promise<string>;
  /** Records the setup cents this Checkout sends (0 = only the monthly line). */
  recordCheckoutTerms(tenantId: string, setupCents: number): Promise<void>;
}

export interface CheckoutDeps {
  stripe: StripeBilling;
  store: BillingCheckoutStore;
  plan: BillingPlan;
  now: () => number;
}

export interface CheckoutInput {
  tenantId: string;
  tenantName: string;
  successUrl: string;
  cancelUrl: string;
  /** Expire an open session first and start again. */
  restart?: boolean;
}

export function createCheckoutStore(client: SupabaseClient = createServiceClient()): BillingCheckoutStore {
  return {
    async listSubscriptionStatuses(tenantId) {
      const { data, error } = await client.from("billing_subscriptions").select("status").eq("tenant_id", tenantId);
      if (error) throw new Error("billing read failed");
      return (data ?? []).map((r) => String((r as { status: string }).status));
    },
    async hasPaymentHistory(tenantId) {
      // ANY payment row counts, even one refunded in full: the setup fee is charged once per business, because the setup fee refund row is unique per business (Q113 holds the owner question).
      const { data, error } = await client.from("billing_payments").select("id").eq("tenant_id", tenantId).limit(1);
      if (error) throw new Error("billing read failed");
      return (data ?? []).length > 0;
    },
    async getCustomerId(tenantId) {
      const { data, error } = await client
        .from("billing_customers")
        .select("stripe_customer_id")
        .eq("tenant_id", tenantId)
        .maybeSingle();
      if (error) throw new Error("billing read failed");
      return data ? String((data as { stripe_customer_id: string }).stripe_customer_id) : null;
    },
    async linkCustomer(tenantId, stripeCustomerId) {
      const { data, error } = await client.rpc("billing_link_customer", {
        p_tenant_id: tenantId,
        p_stripe_customer_id: stripeCustomerId,
      });
      if (error || typeof data !== "string") throw new Error("billing write failed");
      return data;
    },
    async recordCheckoutTerms(tenantId, setupCents) {
      const { data, error } = await client.rpc("billing_record_checkout_terms", {
        p_tenant_id: tenantId,
        p_setup_cents: setupCents,
      });
      if (error || data !== true) throw new Error("billing write failed");
    },
  };
}

async function resolveDeps(partial?: Partial<CheckoutDeps>): Promise<
  | { ok: true; deps: CheckoutDeps }
  | { ok: false; reason: "not_configured" | "plan_unavailable" }
> {
  let stripe = partial?.stripe;
  if (!stripe) {
    const available = await getStripeBilling();
    if (!available.ok) return { ok: false, reason: "not_configured" };
    stripe = available.stripe;
  }
  let plan = partial?.plan;
  if (!plan) {
    try {
      plan = await getActivePlan();
    } catch {
      return { ok: false, reason: "plan_unavailable" };
    }
  }
  return {
    ok: true,
    deps: { stripe, plan, store: partial?.store ?? createCheckoutStore(), now: partial?.now ?? Date.now },
  };
}

function monthlyPriceMatches(price: StripePrice, plan: BillingPlan): boolean {
  return (
    price.active &&
    price.type === "recurring" &&
    price.recurringInterval === "month" &&
    price.recurringIntervalCount === 1 &&
    price.currency === plan.currency &&
    price.unitAmountCents === plan.monthlyCents
  );
}

export function setupPriceMatches(price: StripePrice, plan: BillingPlan): boolean {
  return (
    price.active &&
    price.type === "one_time" &&
    price.currency === plan.currency &&
    price.unitAmountCents === plan.setupCents
  );
}

export async function createCheckoutSession(
  input: CheckoutInput,
  partial?: Partial<CheckoutDeps>,
): Promise<CheckoutResult> {
  const resolved = await resolveDeps(partial);
  if (!resolved.ok) return { ok: false, reason: resolved.reason };
  const { stripe, store, plan, now } = resolved.deps;

  try {
    // 1. Our own records first: no live or half-finished subscription.
    const statuses = await store.listSubscriptionStatuses(input.tenantId);
    if (statuses.some((s) => !isTerminalSubscriptionStatus(s))) return { ok: false, reason: "already_subscribed" };

    // 2. Lines from the plan row. A plan with setup 0 sends only the monthly line and never looks up a setup Price.
    const returning = await store.hasPaymentHistory(input.tenantId);
    const withSetup = includesSetupLine(plan, { returningTenant: returning });
    if (!plan.monthlyPriceId || (withSetup && !plan.setupPriceId)) return { ok: false, reason: "prices_missing" };

    // 3. Stripe's Prices must equal the plan row, or the buyer would see a different amount from the one we promise.
    const monthly = await stripe.prices.retrieve(plan.monthlyPriceId);
    if (!monthlyPriceMatches(monthly, plan)) return { ok: false, reason: "price_mismatch" };
    if (withSetup && plan.setupPriceId) {
      const setup = await stripe.prices.retrieve(plan.setupPriceId);
      if (!setupPriceMatches(setup, plan)) return { ok: false, reason: "price_mismatch" };
    }

    // 4. Customer: get or create, keyed so a repeat can only ever find the same one; the mapping is stored by the database.
    let customerId = await store.getCustomerId(input.tenantId);
    if (!customerId) {
      const created = await stripe.customers.create(
        { tenantId: input.tenantId, name: input.tenantName },
        { idempotencyKey: `customer:${input.tenantId}` },
      );
      customerId = await store.linkCustomer(input.tenantId, created.id);
    }

    // Stripe knows about a paid subscription before our webhook mirror does (the job may not have run yet), so ask it
    // too, in both branches: a customer that already holds a live or half-finished subscription never gets a second Checkout.
    const stripeSubscriptions = await stripe.subscriptions.list({ customerId });
    if (stripeSubscriptions.some((s) => !isTerminalSubscriptionStatus(s.status))) {
      return { ok: false, reason: "already_subscribed" };
    }
    const open = await stripe.checkoutSessions.listOpen(customerId);
    if (open.length > 0) {
      if (!input.restart) return { ok: false, reason: "session_open", resumeUrl: open[0]?.url ?? null };
      for (const session of open) await stripe.checkoutSessions.expire(session.id);
    }

    // 5. Record what this Checkout really sends BEFORE the buyer can pay: the first payment is routed from it.
    const sentSetupCents = withSetup ? plan.setupCents : 0;
    await store.recordCheckoutTerms(input.tenantId, sentSetupCents);

    // A trial only for a business that has never had a subscription row or a payment (Q99). Stripe puts one-time Prices on the
    // first invoice, which a trial makes $0, so the setup line is left out here and rides on the trial-end invoice as an item
    // (events.ts ensureSetupItem). The terms above still say what is owed, so that invoice is routed as a first payment.
    const trialDays = plan.trialDays > 0 && statuses.length === 0 && !returning ? plan.trialDays : 0;
    const lineItems = [{ priceId: plan.monthlyPriceId, quantity: 1 }];
    if (withSetup && plan.setupPriceId && trialDays === 0) lineItems.push({ priceId: plan.setupPriceId, quantity: 1 });
    const params = {
      customerId,
      lineItems,
      clientReferenceId: input.tenantId,
      metadata: { tenant_id: input.tenantId, plan_code: plan.code },
      successUrl: input.successUrl,
      cancelUrl: input.cancelUrl,
      allowPromotionCodes: false as const,
      ...(withSetup && plan.setupPriceId ? { subscriptionMetadata: { [SETUP_PRICE_METADATA]: plan.setupPriceId } } : {}),
      ...(trialDays > 0 ? { trialPeriodDays: trialDays } : {}),
    };
    const idempotencyKey = input.restart
      ? `checkout:${input.tenantId}:restart:${randomUUID()}`
      : `checkout:${input.tenantId}:${createHash("sha256").update(JSON.stringify(params)).digest("hex").slice(0, 32)}:${Math.floor(now() / 600_000)}`;
    const session = await stripe.checkoutSessions.create(params, { idempotencyKey });
    if (!session.url) return { ok: false, reason: "stripe_error" };
    return { ok: true, url: session.url };
  } catch (error) {
    if (error instanceof StripeApiError) return { ok: false, reason: "stripe_error" };
    throw error;
  }
}

export async function createPortalSession(
  input: { tenantId: string; returnUrl: string },
  partial?: Partial<CheckoutDeps>,
): Promise<PortalResult> {
  const resolved = await resolveDeps(partial);
  if (!resolved.ok) return { ok: false, reason: resolved.reason };
  const { stripe, store, plan } = resolved.deps;

  try {
    // The customer comes from OUR mapping for this tenant; Stripe's copy must agree about whose it is.
    // One portal configuration only (no immediate cancel, no plan switch, no pause): without its id we refuse rather than
    // fall back to the account default, which may allow more.
    if (!plan.portalConfigurationId) return { ok: false, reason: "not_configured" };
    const customerId = await store.getCustomerId(input.tenantId);
    if (!customerId) return { ok: false, reason: "no_customer" };
    const customer = await stripe.customers.retrieve(customerId);
    if (!customer || (customer.tenantId !== null && customer.tenantId !== input.tenantId)) {
      return { ok: false, reason: "no_customer" };
    }
    const session = await stripe.billingPortalSessions.create(
      {
        customerId,
        returnUrl: input.returnUrl,
        configurationId: plan.portalConfigurationId,
      },
      { idempotencyKey: `portal:${input.tenantId}:${randomUUID()}` },
    );
    return { ok: true, url: session.url };
  } catch (error) {
    if (error instanceof StripeApiError) return { ok: false, reason: "stripe_error" };
    throw error;
  }
}
