import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { StripeBilling } from "@/integrations/stripe/billing";
import { createServiceClient } from "@/server/supabase-admin";
import type { BillingNotifier } from "./notifier";
import type { BillingPlan, FirstRealCall, HoldReason, RefundState } from "./types";

/**
 * The D4 setup fee refund steps of the billing job (decision: D4 refund). One forward-only state machine; every move is
 * the SQL function refund_transition (compare-and-set, parent row locked, guards in SQL). This file decides WHEN to ask
 * for a move and does the Stripe work; the amount is never computed from configuration:
 *   eligible  -> proposed     at window end plus settle time, with evidence from the tenant's WHOLE call history. Nothing
 *                             here ends the promise: only a platform admin naming a real call does (billing_confirm_first_call),
 *                             and "Check again" (billing_reopen_refund) undoes it. The job never makes those moves.
 *   proposed  -> approved     automatic only when refund_mode is auto, the seam says "none" and the wait is over;
 *                             "unknown" never approves. Otherwise a platform admin approves (billing_approve_refund)
 *   approved  -> submitted    re-fetch the charge, hold on a refund, a dispute or a too large amount, adopt a refund
 *                             that already carries our row id, else create exactly the recorded setup line plus tax
 *   failed                    alert; no automatic retry (a person moves it back to approved)
 * A call at exactly window_ends_at is outside the window (the window is half open).
 */

export interface RefundPayment {
  paymentIntentId: string | null;
  chargeId: string | null;
  currency: string;
  /** Null = the invoice had no setup line. */
  setupLineCents: number | null;
  setupTaxCents: number;
  amountCapturedCents: number;
  amountRefundedCents: number;
  paidAt: string;
  disputed: boolean;
}

export interface RefundRow {
  id: string;
  tenantId: string;
  state: RefundState;
  windowEndsAt: string;
  proposedAt: string | null;
  /** When a person last decided the row (names the real call, closes it); null after "Check again". */
  decidedAt: string | null;
  /** Recorded from the invoice: setup line after discount plus its tax. */
  amountCents: number;
  /**
   * Where amountCents came from: "setup_line" (the invoice) or "admin" (a platform admin released a held row and set the
   * amount, which is then the amount sent). Never configuration.
   */
  amountSource: "setup_line" | "admin";
  holdReason: HoldReason | null;
  stripeRefundId: string | null;
  updatedAt: string;
  payment: RefundPayment;
}

export interface CallFact {
  id: string;
  startedAt: string;
  durationSeconds: number | null;
}

export interface CallFacts {
  /** Completed calls this business has ever had, before or after payment. */
  completedEver: number;
  /** The oldest completed calls (a bounded sample), oldest first. */
  sample: CallFact[];
}

export interface TransitionArgs {
  id: string;
  from: RefundState;
  to: RefundState;
  evidence?: Record<string, unknown>;
  stripeRefundId?: string | null;
  holdReason?: HoldReason | null;
}

export interface ListOptions {
  /** Only rows that last moved at or after this time, newest first (the announce step: old finished rows never crowd it). */
  updatedSince?: string;
}

export interface RefundStore {
  listRows(states: readonly RefundState[], options?: ListOptions): Promise<RefundRow[]>;
  seam(tenantId: string): Promise<FirstRealCall>;
  callFacts(tenantId: string): Promise<CallFacts>;
  transition(args: TransitionArgs): Promise<boolean>;
}

export const CALL_SAMPLE_SIZE = 200;
/** Succeeded, failed and held rows are announced for this long after they last moved. */
export const ANNOUNCE_DAYS = 7;
/** A closed refund (ended or canceled) is told to the owner this long after the decision, so a slip can be undone first. */
export const CLOSED_NOTICE_DELAY_HOURS = 1;

interface RefundDbRow {
  id: string;
  tenant_id: string;
  state: RefundState;
  window_ends_at: string;
  proposed_at: string | null;
  decided_at: string | null;
  amount_cents: number;
  amount_source: "setup_line" | "admin";
  hold_reason: HoldReason | null;
  stripe_refund_id: string | null;
  updated_at: string;
  payment_id: string;
}

interface PaymentDbRow {
  id: string;
  payment_intent_id: string | null;
  charge_id: string | null;
  currency: string;
  setup_line_cents: number | null;
  setup_tax_cents: number;
  amount_captured_cents: number;
  amount_refunded_cents: number;
  paid_at: string;
  disputed: boolean;
}

export function createRefundStore(client: SupabaseClient = createServiceClient()): RefundStore {
  return {
    async listRows(states, options) {
      let query = client
        .from("setup_fee_refunds")
        .select("id, tenant_id, state, window_ends_at, proposed_at, decided_at, amount_cents, amount_source, hold_reason, stripe_refund_id, updated_at, payment_id")
        .in("state", [...states]);
      query = options?.updatedSince
        ? query.gte("updated_at", options.updatedSince).order("updated_at", { ascending: false })
        : query.order("window_ends_at");
      const { data, error } = await query.limit(200);
      if (error) throw new Error("billing read failed");
      const rows = (data ?? []) as RefundDbRow[];
      if (rows.length === 0) return [];
      const { data: payments, error: pError } = await client
        .from("billing_payments")
        .select(
          "id, payment_intent_id, charge_id, currency, setup_line_cents, setup_tax_cents, amount_captured_cents, amount_refunded_cents, paid_at, disputed",
        )
        .in("id", [...new Set(rows.map((r) => r.payment_id))]);
      if (pError) throw new Error("billing read failed");
      const byId = new Map(((payments ?? []) as PaymentDbRow[]).map((p) => [p.id, p]));
      const out: RefundRow[] = [];
      for (const r of rows) {
        const p = byId.get(r.payment_id);
        if (!p) continue;
        out.push({
          id: r.id,
          tenantId: r.tenant_id,
          state: r.state,
          windowEndsAt: r.window_ends_at,
          proposedAt: r.proposed_at,
          decidedAt: r.decided_at,
          amountCents: r.amount_cents,
          amountSource: r.amount_source === "admin" ? "admin" : "setup_line",
          holdReason: r.hold_reason,
          stripeRefundId: r.stripe_refund_id,
          updatedAt: r.updated_at,
          payment: {
            paymentIntentId: p.payment_intent_id,
            chargeId: p.charge_id,
            currency: p.currency,
            setupLineCents: p.setup_line_cents,
            setupTaxCents: p.setup_tax_cents,
            amountCapturedCents: p.amount_captured_cents,
            amountRefundedCents: p.amount_refunded_cents,
            paidAt: p.paid_at,
            disputed: p.disputed,
          },
        });
      }
      return out;
    },
    async seam(tenantId) {
      const { data, error } = await client.rpc("billing_first_real_call", { p_tenant_id: tenantId });
      if (error) throw new Error("billing read failed");
      const result = (data as { result?: string } | null)?.result;
      return result === "live" || result === "none" ? result : "unknown";
    },
    async callFacts(tenantId) {
      const { count, error } = await client
        .from("calls")
        .select("id", { count: "exact", head: true })
        .eq("tenant_id", tenantId)
        .eq("status", "completed");
      if (error) throw new Error("billing read failed");
      const { data, error: sError } = await client
        .from("calls")
        .select("id, started_at, duration_seconds")
        .eq("tenant_id", tenantId)
        .eq("status", "completed")
        .not("started_at", "is", null)
        .order("started_at")
        .limit(CALL_SAMPLE_SIZE);
      if (sError) throw new Error("billing read failed");
      return {
        completedEver: count ?? 0,
        sample: (data ?? []).map((c) => {
          const row = c as { id: string; started_at: string; duration_seconds: number | null };
          return { id: row.id, startedAt: row.started_at, durationSeconds: row.duration_seconds };
        }),
      };
    },
    async transition(a) {
      const { data, error } = await client.rpc("refund_transition", {
        p_id: a.id,
        p_from: a.from,
        p_to: a.to,
        p_evidence: a.evidence ?? null,
        p_first_real_call_id: null,
        p_stripe_refund_id: a.stripeRefundId ?? null,
        p_hold_reason: a.holdReason ?? null,
      });
      if (error) throw new Error("billing write failed");
      return data === true;
    },
  };
}

/** True when `startedAt` is inside [paidAt, windowEndsAt): a call at exactly window_ends_at is outside. */
export function inWindow(startedAt: string, paidAt: string, windowEndsAt: string): boolean {
  const t = Date.parse(startedAt);
  return t >= Date.parse(paidAt) && t < Date.parse(windowEndsAt);
}

/**
 * What a person sees when approving: ids and counts only, from the whole call history (not only after payment), so a
 * business that was already live before it paid shows it (red F2).
 */
export function buildEvidence(
  facts: CallFacts,
  window: { paidAt: string; windowEndsAt: string; minRealCallSeconds: number },
): Record<string, unknown> {
  const first = facts.sample[0] ?? null;
  const beforePayment = facts.sample.filter((c) => Date.parse(c.startedAt) < Date.parse(window.paidAt));
  const inside = facts.sample.filter((c) => inWindow(c.startedAt, window.paidAt, window.windowEndsAt));
  const real = inside.filter((c) => (c.durationSeconds ?? 0) >= window.minRealCallSeconds);
  return {
    completed_calls_ever: facts.completedEver,
    first_completed_call_id: first?.id ?? null,
    first_completed_at: first?.startedAt ?? null,
    completed_calls_before_payment: beforePayment.length,
    completed_calls_in_window: inside.length,
    long_calls_in_window: real.length,
    first_call_in_window_id: inside[0]?.id ?? null,
    sample_truncated: facts.completedEver > facts.sample.length,
  };
}

export interface RefundDeps {
  store: RefundStore;
  /** Null when Stripe is not configured: nothing is submitted. */
  stripe: StripeBilling | null;
  plan: BillingPlan;
  notifier: BillingNotifier;
  now: Date;
}

export interface RefundSummary {
  proposed: number;
  autoApproved: number;
  submitted: number;
  adopted: number;
  held: number;
  dryRun: number;
  announced: number;
  errors: number;
  skippedNoStripe: boolean;
}

export function emptyRefundSummary(): RefundSummary {
  return {
    proposed: 0,
    autoApproved: 0,
    submitted: 0,
    adopted: 0,
    held: 0,
    dryRun: 0,
    announced: 0,
    errors: 0,
    skippedNoStripe: false,
  };
}

/** eligible -> proposed once the window and the settle time are over. Never ends the promise by itself (a person names the real call). */
export async function stepEligible(deps: RefundDeps, summary: RefundSummary): Promise<void> {
  const rows = await deps.store.listRows(["eligible"]);
  for (const row of rows) {
    try {
      const ready = Date.parse(row.windowEndsAt) + deps.plan.settleHours * 3_600_000;
      if (deps.now.getTime() < ready) continue;
      const facts = await deps.store.callFacts(row.tenantId);
      const evidence = buildEvidence(facts, {
        paidAt: row.payment.paidAt,
        windowEndsAt: row.windowEndsAt,
        minRealCallSeconds: deps.plan.minRealCallSeconds,
      });
      const moved = await deps.store.transition({ id: row.id, from: "eligible", to: "proposed", evidence });
      if (moved) summary.proposed += 1;
    } catch {
      summary.errors += 1;
    }
  }
}

/** proposed -> approved without a person: only in auto mode, only when the seam says "none", only after the wait. */
export async function stepAutoApprove(deps: RefundDeps, summary: RefundSummary): Promise<void> {
  if (deps.plan.refundMode !== "auto") return;
  const rows = await deps.store.listRows(["proposed"]);
  for (const row of rows) {
    try {
      if (row.proposedAt === null) continue;
      if (deps.now.getTime() < Date.parse(row.proposedAt) + deps.plan.autoApproveAfterHours * 3_600_000) continue;
      const seam = await deps.store.seam(row.tenantId);
      if (seam !== "none") continue; // "unknown" never approves; "live" is a person's call
      if (await deps.store.transition({ id: row.id, from: "proposed", to: "approved" })) summary.autoApproved += 1;
    } catch {
      summary.errors += 1;
    }
  }
}

async function hold(deps: RefundDeps, row: RefundRow, reason: HoldReason, summary: RefundSummary): Promise<void> {
  const moved = await deps.store.transition({ id: row.id, from: "approved", to: "held", holdReason: reason });
  if (!moved) return;
  summary.held += 1;
  // No alert here: the announce step runs right after in the same job and tells people once per episode of this hold.
}

/**
 * The dedupe keys of the D4 alerts. The receiver (billing_alerts and S4) keeps a key forever, so a key must name the
 * EPISODE, not only the row: a row that is held, released and held again, or that fails, is retried and fails again, is a new
 * message each time. A repeat of the same episode (the next job run) gives the same key.
 */
export const refundAlertKeys = {
  proposed: (row: { id: string; proposedAt: string | null; updatedAt: string }) => `refund_proposed:${row.id}:${row.proposedAt ?? row.updatedAt}`,
  held: (row: { id: string; holdReason: string | null; updatedAt: string }) => `refund_held:${row.id}:${row.holdReason ?? "none"}:${row.updatedAt}`,
  failed: (row: { id: string; stripeRefundId: string | null; updatedAt: string }) => `refund_failed:${row.id}:${row.stripeRefundId ?? row.updatedAt}`,
  succeeded: (row: { id: string }) => `setup_fee_refunded:${row.id}`,
  /** Names the decision, so a case that is reopened and closed again is told again, and a repeat of one decision is not. */
  closed: (row: { id: string; decidedAt: string | null; updatedAt: string }) => `setup_fee_refund_closed:${row.id}:${row.decidedAt ?? row.updatedAt}`,
};

/** A refund in one of these states is alive: adopting it is right. Anything else (failed, canceled) is over and never adopted. */
const LIVE_REFUND_STATUSES = new Set(["pending", "requires_action", "succeeded"]);
const DEAD_REFUND_STATUSES = new Set(["failed", "canceled"]);

/**
 * The Idempotency-Key of the Nth try is `d4:<row id>:<n>`, n counting the failed or canceled refunds already on Stripe with
 * our row id. The first try is `d4:<row id>:0`; after a failure the key changes, so Stripe does not replay the failed
 * response for 24 hours and a person's retry really makes a new refund.
 */
export function refundIdempotencyKey(rowId: string, deadAttempts: number): string {
  return `d4:${rowId}:${deadAttempts}`;
}

/** approved -> submitted (or held). Never creates a refund before looking for one that already carries our row id. */
export async function stepSubmit(deps: RefundDeps, summary: RefundSummary): Promise<void> {
  const rows = await deps.store.listRows(["approved"]);
  if (rows.length === 0) return;
  if (deps.plan.refundMode === "dry_run") {
    summary.dryRun += rows.length;
    return;
  }
  const stripe = deps.stripe;
  if (!stripe) {
    summary.skippedNoStripe = true;
    return;
  }
  for (const row of rows) {
    try {
      const pay = row.payment;
      // 1. The charge, fresh from Stripe: our copy may be stale.
      const charge = pay.chargeId
        ? await stripe.charges.retrieve(pay.chargeId)
        : pay.paymentIntentId
          ? ((await stripe.charges.listForPaymentIntent(pay.paymentIntentId))[0] ?? null)
          : null;
      const paymentIntentId = pay.paymentIntentId ?? charge?.paymentIntentId ?? null;
      if (!charge || !paymentIntentId) {
        await hold(deps, row, "charge_missing", summary);
        continue;
      }

      // 2. A live refund that already carries our row id is ours (a crash after create): adopt it, create nothing. A failed or
      // canceled one is over: it is counted for the next key and never adopted (a person's retry must make a new refund).
      const ours = (await stripe.refunds.list({ paymentIntentId })).filter((r) => r.metadata.refund_row_id === row.id);
      const existing = ours.find((r) => r.status !== null && LIVE_REFUND_STATUSES.has(r.status));
      const deadAttempts = ours.filter((r) => r.status !== null && DEAD_REFUND_STATUSES.has(r.status)).length;
      if (existing) {
        const moved = await deps.store.transition({ id: row.id, from: "approved", to: "submitted", stripeRefundId: existing.id });
        if (moved) {
          summary.adopted += 1;
          summary.submitted += 1;
        }
        continue;
      }

      // 3. The amount is what the invoice recorded: setup line after discount plus its tax. Never configuration.
      // A row a platform admin released carries the amount the admin set (amount_source "admin"): the invoice checks that held
      // it in the first place are not applied again, the live charge checks below still are.
      let recorded: number;
      if (row.amountSource === "admin") {
        if (row.amountCents <= 0 || charge.currency !== pay.currency) {
          await hold(deps, row, "setup_mismatch", summary);
          continue;
        }
        recorded = row.amountCents;
      } else {
        if (pay.setupLineCents === null) {
          await hold(deps, row, "setup_line_missing", summary);
          continue;
        }
        recorded = pay.setupLineCents + pay.setupTaxCents;
        if (recorded <= 0 || recorded !== row.amountCents || charge.currency !== pay.currency) {
          await hold(deps, row, "setup_mismatch", summary);
          continue;
        }
      }
      if (charge.amountRefundedCents > 0) {
        await hold(deps, row, "already_refunded", summary);
        continue;
      }
      if (charge.disputed || pay.disputed) {
        await hold(deps, row, "disputed", summary);
        continue;
      }
      if (recorded > charge.amountCapturedCents - charge.amountRefundedCents) {
        await hold(deps, row, "amount_too_large", summary);
        continue;
      }

      // 4. One refund, keyed by the row, ids only in the metadata.
      const refund = await stripe.refunds.create(
        {
          paymentIntentId,
          amountCents: recorded,
          reason: "requested_by_customer",
          metadata: { refund_row_id: row.id, tenant_id: row.tenantId },
        },
        { idempotencyKey: refundIdempotencyKey(row.id, deadAttempts) },
      );
      const moved = await deps.store.transition({ id: row.id, from: "approved", to: "submitted", stripeRefundId: refund.id });
      if (moved) summary.submitted += 1;
    } catch {
      // A Stripe error leaves the row approved. The next run looks the refund up before it creates one (L-027).
      summary.errors += 1;
    }
  }
}

/** Tells people about rows that need it. Idempotent by dedupe key, so a repeat each run is harmless. */
export async function stepAnnounce(deps: RefundDeps, summary: RefundSummary): Promise<void> {
  const recent = deps.now.getTime() - ANNOUNCE_DAYS * 86_400_000;
  // A proposed row waits for a person however old it is. The finished states are announced for a week after they moved, newest
  // first, so a pile of old finished rows can never push a new proposed row out of the page.
  const proposed = await deps.store.listRows(["proposed"]);
  const finished = await deps.store.listRows(["succeeded", "failed", "held", "ended_live", "canceled"], { updatedSince: new Date(recent).toISOString() });
  const closeAfter = deps.now.getTime() - CLOSED_NOTICE_DELAY_HOURS * 3_600_000;
  for (const row of [...proposed, ...finished]) {
    try {
      const closed = row.state === "ended_live" || row.state === "canceled";
      if (closed && (row.decidedAt === null || Date.parse(row.decidedAt) > closeAfter)) continue;
      const kind =
        row.state === "proposed"
          ? "refund_proposed"
          : row.state === "succeeded"
            ? "setup_fee_refunded"
            : closed
              ? "setup_fee_refund_closed"
              : "refund_failed";
      const dedupeKey =
        row.state === "proposed"
          ? refundAlertKeys.proposed(row)
          : row.state === "succeeded"
            ? refundAlertKeys.succeeded(row)
            : closed
              ? refundAlertKeys.closed(row)
              : row.state === "held"
                ? refundAlertKeys.held(row)
                : refundAlertKeys.failed(row);
      const result = await deps.notifier.notify({ kind, tenantId: row.tenantId, subjectId: row.id, dedupeKey });
      if (result === "sent") summary.announced += 1;
    } catch {
      summary.errors += 1;
    }
  }
}

/** The whole D4 step of the job. A step that throws is counted and does not stop the next one. */
export async function runRefundSteps(deps: RefundDeps): Promise<RefundSummary> {
  const summary = emptyRefundSummary();
  for (const step of [stepEligible, stepAutoApprove, stepSubmit, stepAnnounce]) {
    try {
      await step(deps, summary);
    } catch {
      summary.errors += 1;
    }
  }
  return summary;
}
