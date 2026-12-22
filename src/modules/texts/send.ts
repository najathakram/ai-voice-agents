import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import { z } from "zod";
import { createTwilioSms } from "@/integrations/twilio/sms";
import { isInService } from "@/modules/billing/service-state";
import { getConfig } from "@/server/config";
import { serverEnv } from "@/server/env";
import { createServiceClient } from "@/server/supabase-admin";
import { decideText } from "./gate";
import { buildStatusCallbackUrl } from "./status";
import { renderText } from "./templates";
import type { SmsProvider, TextJob, UrgentReason } from "./types";

/**
 * `sendText` is the only path to Twilio (decision S4). It runs the gate, renders the fixed body, calls the adapter once
 * and reports what happened to SQL. This file is also the only importer of the Twilio adapter
 * (tests/unit/texts-census.test.ts).
 *
 * Honest by construction:
 *  - nothing is sent unless the gate says `send`, which needs consent, a `ready` sender and `transports()` true;
 *  - a timeout, a 5xx or any answer that does not prove nothing was sent is reported `unknown` and NEVER sent again by
 *    the worker (L-020, L-027): the claims never take `sending` or `unknown` rows back;
 *  - the outcome is reported after the call, and a lost report leaves the row `sending`, which SQL turns into
 *    `unknown` when the lease runs out. Nothing here retries a send; SQL schedules the waits for `retryable`.
 *
 * SQL used (B1, supabase/migrations/20261212020100_notifications.sql and 20261212020200_texts.sql, header comments):
 *  - `caller_texts_claim_service(p_limit)` and `caller_text_context_service(p_tenant_id, p_id)` -> jsonb;
 *  - `notification_deliveries_claim_service(p_limit)` and `owner_text_context_service(p_tenant_id, p_delivery_id)`;
 *  - `caller_text_finish_service(p_tenant_id, p_id, p_outcome, p_code, p_sid, p_until)` and
 *    `notification_delivery_finish_service(p_delivery_id, p_outcome, p_code, p_message_id)`, outcome one of
 *    sent | held | skipped | retryable | rejected | not_configured | unknown (owner texts are never `held`).
 */

// ---------------------------------------------------------------- reporting the outcome

export interface TextFinish {
  outcome: "sent" | "held" | "skipped" | "retryable" | "rejected" | "not_configured" | "unknown";
  /** Skip reason for `skipped`, otherwise the provider error code. */
  code?: string | null;
  sid?: string | null;
  until?: Date | null;
}

export interface SendDeps {
  sms: SmsProvider;
  finish: (job: TextJob, f: TextFinish) => Promise<void>;
  now: () => Date;
  /** APP_BASE_URL. Without it Twilio has nowhere to report status, so nothing is sent. */
  appBaseUrl: string | null;
  /** Q104: false for a suspended or lapsed business, which sends no text at all; a state that cannot be read is true. */
  inService: (tenantId: string) => Promise<boolean>;
}

export type SendOutcome = { kind: "sent" | "skipped" | "held" | "retry" | "failed" | "unknown"; reason?: string };

export async function sendText(job: TextJob, deps: SendDeps): Promise<SendOutcome> {
  if (!(await deps.inService(job.tenantId))) {
    await deps.finish(job, { outcome: "skipped", code: "not_allowed" });
    return { kind: "skipped", reason: "not_allowed" };
  }
  const now = deps.now();
  const sid = job.sender.messagingServiceSid;
  const decision = decideText({ now, job, transportReady: deps.sms.transports(sid) && deps.appBaseUrl !== null });

  if (decision.kind === "skip") {
    await deps.finish(job, { outcome: "skipped", code: decision.reason });
    return { kind: "skipped", reason: decision.reason };
  }
  if (decision.kind === "hold") {
    if (decision.reason === "quiet_hours") {
      await deps.finish(job, { outcome: "held", until: decision.until });
    } else if (job.kind === "urgent_call") {
      // An urgent owner text is never held: skip at once so the email fallback fires now (decision S4, F3c).
      await deps.finish(job, { outcome: "skipped", code: "not_set_up" });
      return { kind: "skipped", reason: "not_set_up" };
    } else {
      await deps.finish(job, { outcome: "not_configured" });
    }
    return { kind: "held", reason: decision.reason };
  }

  const body = renderText(job);
  if (!body || !job.toE164 || !sid || !deps.appBaseUrl) {
    await deps.finish(job, { outcome: "skipped", code: "not_allowed" });
    return { kind: "skipped", reason: "not_allowed" };
  }

  const result = await deps.sms.send({
    messagingServiceSid: sid,
    to: job.toE164,
    body,
    statusCallback: buildStatusCallbackUrl(deps.appBaseUrl, job.table, job.id, sid),
  });

  switch (result.kind) {
    case "sent":
      await deps.finish(job, { outcome: "sent", sid: result.sid });
      return { kind: "sent" };
    case "retryable":
      await deps.finish(job, { outcome: "retryable", code: result.code === null ? null : String(result.code) });
      return { kind: "retry" };
    case "rejected":
      if (result.reason === "bad_number") {
        await deps.finish(job, { outcome: "skipped", code: "bad_number" });
        return { kind: "skipped", reason: "bad_number" };
      }
      // 21610 (opted out) and carrier errors go to SQL with their code: it suppresses, or feeds the breaker.
      await deps.finish(job, { outcome: "rejected", code: result.code === null ? null : String(result.code) });
      return { kind: "failed" };
    case "unknown":
      await deps.finish(job, { outcome: "unknown" });
      return { kind: "unknown" };
    case "not_configured":
      await deps.finish(job, { outcome: "not_configured" });
      return { kind: "held", reason: "not_set_up" };
  }
}

// ---------------------------------------------------------------- production wiring

/** The Twilio adapter from server configuration. */
export async function defaultSmsProvider(): Promise<SmsProvider> {
  const env = await getConfig();
  return createTwilioSms({ accountSid: env.TWILIO_ACCOUNT_SID, authToken: env.TWILIO_AUTH_TOKEN, live: env.TEXTS_LIVE === "on" });
}

export function defaultSendDeps(db: SupabaseClient, sms: SmsProvider): SendDeps {
  return {
    sms,
    now: () => new Date(),
    appBaseUrl: serverEnv().APP_BASE_URL ?? null,
    inService: (tenantId) => isInService(db, tenantId),
    finish: async (job, f) => {
      const code = f.code ?? null;
      const sid = f.sid ?? null;
      const { data, error } =
        job.table === "c"
          ? await db.rpc("caller_text_finish_service", {
              p_tenant_id: job.tenantId,
              p_id: job.id,
              p_outcome: f.outcome,
              p_code: code,
              p_sid: sid,
              p_until: f.until?.toISOString() ?? null,
            })
          : await db.rpc("notification_delivery_finish_service", {
              p_delivery_id: job.id,
              // An owner text is never held; if it ever were, it waits as "not set up" instead.
              p_outcome: f.outcome === "held" ? "not_configured" : f.outcome,
              p_code: code,
              p_message_id: sid,
            });
      if (error || (data as { error?: unknown } | null)?.error) throw new Error("text_finish_failed");
    },
  };
}

// ---------------------------------------------------------------- claimed rows to jobs

const ClaimedRow = z.object({ id: z.string(), tenant_id: z.string(), attempts: z.number().int().nonnegative() });

const Sender = z.enum(["not_set_up", "pending", "ready", "suspended"]);

const CallerContext = z.object({
  kind: z.enum(["caller_confirmation", "caller_moved", "caller_cancelled"]),
  language: z.enum(["en", "es"]),
  to_e164: z.string().nullable(),
  appointment_version: z.number(),
  current_version: z.number(),
  visit_starts_at: z.string(),
  business_name: z.string(),
  timezone: z.string(),
  business_phone_e164: z.string().nullish(),
  consent_granted: z.boolean(),
  first_text: z.boolean(),
  suppressed: z.boolean(),
  sender_state: Sender,
  messaging_service_sid: z.string().nullish(),
});

const OwnerContext = z.object({
  kind: z.enum(["alert", "verify_code"]),
  verify_code: z.string().nullish(),
  phone_e164: z.string().nullish(),
  phone_state: z.enum(["unverified", "verified", "stopped"]).nullish(),
  consent_granted: z.boolean(),
  suppressed: z.boolean(),
  sender_state: Sender,
  messaging_service_sid: z.string().nullish(),
  business_name: z.string(),
  timezone: z.string(),
  event_kind: z.string().nullish(),
  event_reason: z.string().nullish(),
  event_phone_e164: z.string().nullish(),
  event_subject_id: z.string().nullish(),
  event_created_at: z.string().nullish(),
});

const URGENT = new Set<string>(["gas_smell", "carbon_monoxide", "caller_emergency", "booking_waiting"]);

export interface JobOptions {
  appBaseUrl: string | null;
  platformSid: string | null;
}

export async function jobOptions(): Promise<JobOptions> {
  const env = await getConfig();
  return { appBaseUrl: env.APP_BASE_URL ?? null, platformSid: env.TWILIO_PLATFORM_MESSAGING_SERVICE_SID ?? null };
}

/** What the SQL context says about a claimed caller text, as a job. Null when the answer is unusable. */
export function callerJobFrom(row: z.infer<typeof ClaimedRow>, context: unknown): TextJob | null {
  const c = CallerContext.safeParse(context);
  if (!c.success) return null;
  const x = c.data;
  return {
    table: "c",
    id: row.id,
    tenantId: row.tenant_id,
    kind: x.kind,
    attempts: row.attempts,
    toE164: x.to_e164,
    withheld: x.to_e164 === null,
    language: x.language,
    tenantTimezone: x.timezone,
    businessName: x.business_name,
    businessPhoneE164: x.business_phone_e164 ?? null,
    sender: { scope: "tenant", state: x.sender_state, messagingServiceSid: x.messaging_service_sid ?? null },
    suppressed: x.suppressed,
    consentGranted: x.consent_granted,
    firstText: x.first_text,
    memberPhoneState: null,
    visit: { startsAt: x.visit_starts_at, versionAtEnqueue: x.appointment_version, currentVersion: x.current_version },
    vars: { startsAt: x.visit_starts_at, eventAt: null, reason: null, callbackE164: null, link: null, code: null },
  };
}

/** An owner text delivery as a job. Null when the alert is not one that may be texted or the answer is unusable. */
export function ownerJobFrom(row: z.infer<typeof ClaimedRow>, context: unknown, opts: JobOptions): TextJob | null {
  const c = OwnerContext.safeParse(context);
  if (!c.success) return null;
  const x = c.data;
  const kind = x.kind === "verify_code" ? "verify_code" : x.event_kind === "urgent_call" ? "urgent_call" : null;
  if (!kind) return null;
  const base = opts.appBaseUrl?.replace(/\/+$/, "") ?? null;
  const link = base ? (x.event_subject_id ? `${base}/calls/${x.event_subject_id}` : `${base}/`) : null;
  const reason = x.event_reason && URGENT.has(x.event_reason) ? (x.event_reason as UrgentReason) : null;
  return {
    table: "d",
    id: row.id,
    tenantId: row.tenant_id,
    kind,
    attempts: row.attempts,
    toE164: x.phone_e164 ?? null,
    withheld: !x.phone_e164,
    language: "en",
    tenantTimezone: x.timezone,
    businessName: x.business_name,
    businessPhoneE164: null,
    sender: { scope: "platform", state: x.sender_state, messagingServiceSid: x.messaging_service_sid ?? opts.platformSid },
    suppressed: x.suppressed,
    consentGranted: x.consent_granted,
    firstText: false,
    memberPhoneState: x.phone_state ?? null,
    visit: null,
    vars: { startsAt: null, eventAt: x.event_created_at ?? null, reason, callbackE164: x.event_phone_e164 ?? null, link, code: x.verify_code ?? null },
  };
}

export const ClaimedTextRowSchema = ClaimedRow;
export type ClaimedTextRow = z.infer<typeof ClaimedRow>;

/** Sends one claimed owner text delivery (a `sms` row from the deliveries claim). A row it cannot describe is skipped. */
export async function sendOwnerDelivery(db: SupabaseClient, row: ClaimedTextRow, deps: SendDeps, opts: JobOptions): Promise<SendOutcome> {
  const { data, error } = await db.rpc("owner_text_context_service", { p_tenant_id: row.tenant_id, p_delivery_id: row.id });
  if (error) throw new Error("owner_context_failed");
  const job = ownerJobFrom(row, data, opts);
  if (!job) {
    const stub: TextJob = { table: "d", id: row.id, tenantId: row.tenant_id } as TextJob;
    await deps.finish(stub, { outcome: "skipped", code: "not_allowed" });
    return { kind: "skipped", reason: "not_allowed" };
  }
  return sendText(job, deps);
}

export interface TextsBatchResult {
  claimed: number;
  sent: number;
  skipped: number;
  held: number;
  retry: number;
  failed: number;
  unknown: number;
  errors: number;
}

export function emptyBatch(claimed: number): TextsBatchResult {
  return { claimed, sent: 0, skipped: 0, held: 0, retry: 0, failed: 0, unknown: 0, errors: 0 };
}

/** Claims caller texts (oldest first, one per visit) and sends them one after the other. Bounded; safe to run concurrently. */
export async function processCallerTexts(
  options: { limit?: number } = {},
  db: SupabaseClient = createServiceClient(),
  deps?: SendDeps,
): Promise<TextsBatchResult> {
  deps ??= defaultSendDeps(db, await defaultSmsProvider());
  const { data, error } = await db.rpc("caller_texts_claim_service", { p_limit: options.limit ?? 10 });
  if (error) throw new Error("caller_texts_claim_failed");
  const rows = z.array(ClaimedRow.passthrough()).safeParse(data ?? []);
  if (!rows.success) throw new Error("caller_texts_claim_shape");
  const out = emptyBatch(rows.data.length);
  for (const row of rows.data) {
    try {
      const { data: context, error: contextError } = await db.rpc("caller_text_context_service", { p_tenant_id: row.tenant_id, p_id: row.id });
      if (contextError) throw new Error("caller_context_failed");
      const job = callerJobFrom(row, context);
      if (!job) {
        await deps.finish({ table: "c", id: row.id, tenantId: row.tenant_id } as TextJob, { outcome: "skipped", code: "not_allowed" });
        out.skipped += 1;
        continue;
      }
      out[(await sendText(job, deps)).kind] += 1;
    } catch {
      // A lost report leaves the row `sending`; SQL turns an expired lease into `unknown`. Nothing sends again from here.
      out.errors += 1;
    }
  }
  return out;
}
