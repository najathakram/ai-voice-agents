/**
 * The narrow Stripe surface billing needs: exactly these operations, camelCase in and out, money as integer cents.
 * Nothing outside src/integrations/stripe/ sees a snake_case Stripe field or the SDK. Every create takes an
 * idempotency key (Stripe's Idempotency-Key header). Operations throw StripeApiError on a Stripe failure; the message
 * never carries Stripe's text (L-407), only a code and status for logs and branching.
 */

export class StripeApiError extends Error {
  constructor(
    public readonly code: string,
    public readonly status?: number,
  ) {
    super(`stripe_${code}`);
    this.name = "StripeApiError";
  }
}

export interface RequestKey {
  idempotencyKey: string;
}

export interface StripeCustomer {
  id: string;
  tenantId: string | null;
}

export interface StripePrice {
  id: string;
  active: boolean;
  currency: string;
  /** Integer cents; null for a price with no fixed amount. */
  unitAmountCents: number | null;
  type: "one_time" | "recurring";
  recurringInterval: string | null;
  recurringIntervalCount: number | null;
}

export interface CheckoutLineItem {
  priceId: string;
  quantity: number;
}

/** Subscription mode only. There is no discounts field and promotion codes are pinned off in the type. */
export interface CheckoutSessionParams {
  customerId: string;
  lineItems: CheckoutLineItem[];
  clientReferenceId: string;
  metadata: Record<string, string>;
  successUrl: string;
  cancelUrl: string;
  allowPromotionCodes: false;
  /** A Stripe subscription trial (`subscription_data.trial_period_days`, 1 or more). Absent: no trial and no `subscription_data`. */
  trialPeriodDays?: number;
  /** Metadata for the Subscription this session creates (`subscription_data.metadata`); the session's own `metadata` is not copied to it. */
  subscriptionMetadata?: Record<string, string>;
}

export interface StripeCheckoutSession {
  id: string;
  url: string | null;
  status: "open" | "complete" | "expired" | null;
}

export interface PortalSessionParams {
  customerId: string;
  returnUrl: string;
  configurationId?: string;
}

export interface StripeSubscription {
  id: string;
  customerId: string;
  status: string;
  pauseCollection: boolean;
  /** Ends when the current period does: Stripe's flag, or a cancel_at not later than that (Q140). */
  cancelAtPeriodEnd: boolean;
  /** Unix seconds. */
  canceledAt: number | null;
  /** Unix seconds, from the subscription items; null when it has none. */
  currentPeriodStart: number | null;
  currentPeriodEnd: number | null;
  /** Unix seconds; null when the subscription has no trial. */
  trialEnd?: number | null;
  metadata?: Record<string, string>;
  priceIds: string[];
  created: number;
}

export interface StripeInvoiceLine {
  id: string;
  priceId: string | null;
  /** The invoice item that generated the line (`parent.invoice_item_details.invoice_item`); null for a subscription line. */
  invoiceItemId?: string | null;
  /** The line's amount as Stripe reports it (`amount`). */
  amountCents: number;
  /** Before discounts and taxes. */
  subtotalCents: number;
  /** Sum of the line's discount amounts. */
  discountCents: number;
  /** Sum of the line's tax amounts. */
  taxCents: number;
}

export interface StripeInvoicePayment {
  paymentIntentId: string | null;
  chargeId: string | null;
  status: string;
}

export interface StripeInvoice {
  id: string;
  customerId: string | null;
  subscriptionId: string | null;
  /** The subscription's metadata as it was when the invoice was made (Stripe's snapshot). */
  subscriptionMetadata?: Record<string, string> | null;
  status: string | null;
  billingReason: string | null;
  currency: string;
  amountPaidCents: number;
  /** Unix seconds. */
  paidAt: number | null;
  lines: StripeInvoiceLine[];
  /** Null unless retrieved with `expandPayments`. */
  payments: StripeInvoicePayment[] | null;
}

export interface InvoiceItemParams {
  customerId: string;
  subscriptionId: string;
  amountCents: number;
  currency: string;
  description: string;
  metadata: Record<string, string>;
}

/** An item priced by a Stripe Price (the trial's setup line): the amount and currency are the Price's own. */
export interface PriceInvoiceItemParams {
  customerId: string;
  subscriptionId: string;
  priceId: string;
  metadata: Record<string, string>;
}

export interface StripeInvoiceItem {
  id: string;
  customerId: string;
  amountCents: number;
  currency: string;
  invoiceId: string | null;
  metadata: Record<string, string>;
  /** Only on a create: Stripe answered a repeated key with its first response (24 hours), so the item may be deleted since. */
  replayed?: boolean;
}

export interface RefundParams {
  paymentIntentId: string;
  amountCents: number;
  reason: "requested_by_customer";
  metadata: Record<string, string>;
}

export interface StripeRefund {
  id: string;
  status: string | null;
  amountCents: number;
  currency: string;
  chargeId: string | null;
  paymentIntentId: string | null;
  metadata: Record<string, string>;
  failureReason: string | null;
}

export interface StripeCharge {
  id: string;
  amountCents: number;
  amountCapturedCents: number;
  amountRefundedCents: number;
  currency: string;
  disputed: boolean;
  paymentIntentId: string | null;
  customerId: string | null;
}

export interface StripeBilling {
  customers: {
    create(params: { tenantId: string; name: string }, key: RequestKey): Promise<StripeCustomer>;
    /** Null when the customer does not exist or was deleted. */
    retrieve(id: string): Promise<StripeCustomer | null>;
  };
  prices: {
    retrieve(id: string): Promise<StripePrice>;
  };
  checkoutSessions: {
    create(params: CheckoutSessionParams, key: RequestKey): Promise<StripeCheckoutSession>;
    listOpen(customerId: string): Promise<StripeCheckoutSession[]>;
    expire(id: string): Promise<void>;
  };
  billingPortalSessions: {
    create(params: PortalSessionParams, key: RequestKey): Promise<{ url: string }>;
  };
  subscriptions: {
    retrieve(id: string): Promise<StripeSubscription>;
    list(params: { customerId: string }): Promise<StripeSubscription[]>;
  };
  invoices: {
    retrieve(id: string, opts?: { expandPayments?: boolean }): Promise<StripeInvoice>;
    list(params: { customerId: string; subscriptionId?: string }): Promise<StripeInvoice[]>;
    /** Voids an invoice. Stripe allows it for an open or uncollectible invoice only; callers check the status first. */
    void(id: string): Promise<void>;
  };
  invoiceItems: {
    create(params: InvoiceItemParams, key: RequestKey): Promise<StripeInvoiceItem>;
    createForPrice(params: PriceInvoiceItemParams, key: RequestKey): Promise<StripeInvoiceItem>;
    /** Every page of the customer's items. Metadata is not a Stripe filter: callers filter the result themselves. */
    list(params: { customerId: string; pending?: boolean }): Promise<StripeInvoiceItem[]>;
    delete(id: string): Promise<void>;
  };
  refunds: {
    create(params: RefundParams, key: RequestKey): Promise<StripeRefund>;
    /** Refunds on a PaymentIntent. Metadata is not a Stripe filter: callers filter the result themselves. */
    list(params: { paymentIntentId: string }): Promise<StripeRefund[]>;
  };
  charges: {
    retrieve(id: string): Promise<StripeCharge>;
    /** Charges on a PaymentIntent (an invoice payment may name only the PaymentIntent). */
    listForPaymentIntent(paymentIntentId: string): Promise<StripeCharge[]>;
    /** Whether Stripe has any dispute on the charge, whatever its status: an inquiry (`warning_*`) and a closed one count. */
    hasDispute(chargeId: string): Promise<boolean>;
  };
}

/** What a caller gets when it asks for the Stripe adapter. Without a key, billing says "not connected". */
export type StripeAvailability = { ok: true; stripe: StripeBilling } | { ok: false; reason: "not_configured" };
