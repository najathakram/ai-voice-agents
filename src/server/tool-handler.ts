import "server-only";
import { after, NextResponse } from "next/server";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { z } from "zod";
import { toE164 } from "@/integrations/phonic/normalize";
import { isInService } from "@/modules/billing/service-state";
import { FIXED_LINES, type FixedLineKey } from "@/modules/receptionist/fixed-lines";
import { DANGER_SENTENCE, HOLDING_GREETING } from "@/modules/receptionist/holding-lines";
import { line } from "@/modules/receptionist/say";
import { resolveLang, sha256Hex } from "@/modules/receptionist/i18n";
import {
  CallInfoSchema,
  SERVICE_RPC,
  TOOL_BUDGET_MS,
  TOOL_STATUSES,
  type Lang,
  type ToolEnvelope,
  type ToolName,
  type ToolReason,
  type ToolStatus,
} from "@/modules/receptionist/types";
import { createServiceClient } from "@/server/supabase-admin";
import { authenticateTool } from "@/server/tool-auth";

/**
 * The one wrapper every /api/tools route goes through: auth, body checks, language, idempotency, time budget.
 * Every answer is HTTP 200 with `{ status, say, data }`; the only other response is an empty 401.
 * Payloads, phone numbers and secrets are never logged.
 */

const MAX_BODY_BYTES = 16_384;
const noStore = { "Cache-Control": "no-store" };

export interface ToolOutcome {
  status: ToolStatus;
  say: string;
  reason?: ToolReason;
  data?: Record<string, unknown>;
}

export interface ToolCtx {
  db: SupabaseClient;
  tenantId: string;
  agentId: string;
  conversationId: string;
  /** Caller id as E.164, or null when withheld or unusable. */
  callerE164: string | null;
  /** The language this call is served in (sticky Spanish already applied). */
  lang: Lang;
  /** The tool call had no usable `lang` and was served English. */
  langMissing: boolean;
  /** Spanish because an earlier call in this conversation asked for it. */
  langSticky: boolean;
  now: Date;
}

export interface ToolDef<S extends z.ZodType> {
  tool: ToolName;
  /** Parameters at the body root (call_info and lang are handled by the wrapper). */
  schema: S;
  topic?: (params: z.output<S>) => string | null;
  /**
   * Safety tools (the emergency line). Given the raw body, this returns the constant line to say. The wrapper
   * uses it for every failure, timeout and pending path, never answers from a stored result, and answers even
   * for a bad `lang` or when the idempotency record cannot be written.
   */
  safetyAnswer?: (body: Record<string, unknown>) => string;
  /**
   * A write that must not be lost or fail in silence (Q88: the caller's refusal). The write must be idempotent, because
   * it runs every time: a bad `lang` or a tool record that cannot be read or written does not stop it, and no stored
   * answer stands in for it. Every signed-in request that does not end `ok` calls this; the conversation is null when
   * none was named. One exception: a business out of service (Q104) gets the holding line, nothing is written and
   * this is not called.
   */
  notSaved?: (f: { db: SupabaseClient; tenantId: string; conversationId: string | null }) => Promise<void>;
  /** What to say, instead of the neutral fallback line, when the budget cuts the answer or a retry finds the call unfinished (Q45: booking_pending). */
  pendingLine?: FixedLineKey;
  /** A tool that is switched off answers `unavailable` with the fallback line before anything is read or recorded (Q45: the booking gate). */
  enabled?: () => boolean;
  run: (ctx: ToolCtx, params: z.output<S>) => Promise<ToolOutcome>;
}

function respond(body: ToolEnvelope): NextResponse {
  return NextResponse.json(body, { status: 200, headers: noStore });
}

function plain(status: ToolStatus, lang: Lang, key: FixedLineKey = "error"): ToolEnvelope {
  return { status, say: line(key, lang), data: null };
}

function envelopeOf(o: ToolOutcome, extra: Record<string, unknown> = {}): ToolEnvelope {
  const data = { ...(o.reason ? { reason: o.reason } : {}), ...(o.data ?? {}), ...extra };
  return { status: o.status, say: o.say, data: Object.keys(data).length > 0 ? data : null };
}

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

function isEnvelope(v: unknown): v is ToolEnvelope {
  return (
    isRecord(v) &&
    typeof v.say === "string" &&
    typeof v.status === "string" &&
    (TOOL_STATUSES as readonly string[]).includes(v.status)
  );
}

function stableJson(v: unknown): string {
  if (Array.isArray(v)) return `[${v.map(stableJson).join(",")}]`;
  if (isRecord(v)) {
    return `{${Object.keys(v)
      .filter((k) => v[k] !== undefined)
      .sort()
      .map((k) => `${JSON.stringify(k)}:${stableJson(v[k])}`)
      .join(",")}}`;
  }
  return JSON.stringify(v) ?? "null";
}

/** Digits to E.164 (US default). Anything that does not look like a phone number is dropped. */
export function spokenToE164(raw: string | undefined): string | null {
  if (!raw) return null;
  const digits = raw.replace(/[^\d]/g, "");
  if (raw.trim().startsWith("+")) return /^[1-9]\d{6,14}$/.test(digits) ? `+${digits}` : null;
  if (digits.length === 10) return `+1${digits}`;
  if (digits.length === 11 && digits.startsWith("1")) return `+${digits}`;
  return null;
}

async function readJson(request: Request): Promise<Record<string, unknown> | null> {
  const declared = Number(request.headers.get("content-length") ?? "0");
  if (declared > MAX_BODY_BYTES) return null;
  const text = await request.text();
  if (text.length > MAX_BODY_BYTES) return null;
  try {
    const parsed: unknown = JSON.parse(text);
    return isRecord(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

interface BeginRow {
  id: string;
  existing_result: unknown;
  created?: boolean;
  is_new?: boolean;
}

/** Runs follow-up work after the response is sent; outside a request scope (tests) it runs inline. */
export async function later(fn: () => Promise<void>): Promise<void> {
  try {
    after(fn);
  } catch {
    await fn();
  }
}

export function toolRoute<S extends z.ZodType>(def: ToolDef<S>): (request: Request) => Promise<Response> {
  return async function POST(request: Request): Promise<Response> {
    const started = Date.now();
    const safe = def.safetyAnswer;
    // An unfinished or cut-off call is not a failure: the write usually lands, so the caller never hears the error line for it.
    const pendingKey: FixedLineKey = def.pendingLine ?? "fallback";
    // What the budget timer answers with: filled in as the request is understood.
    const seen: { lang: Lang; body: Record<string, unknown> } = { lang: "en", body: {} };
    const safeEnvelope = (): ToolEnvelope => ({ status: "ok", say: safe!(seen.body), data: null });
    const failure = (status: ToolStatus = "error", key: FixedLineKey = "error"): ToolEnvelope =>
      safe ? safeEnvelope() : plain(status, seen.lang, key);

    // The body is read first, before authentication, so a safety fallback always knows the kind.
    const bodyRead = readJson(request).catch(() => null);
    void bodyRead.then((b) => {
      if (b) seen.body = b;
    });

    const pipeline = async (): Promise<Response> => {
      const body = await bodyRead;
      let auth;
      try {
        auth = await authenticateTool(request.headers);
      } catch {
        if (def.notSaved) console.error(`tool_not_saved ${def.tool} auth_unavailable`);
        return respond(failure());
      }
      if (!auth) return new Response(null, { status: 401, headers: noStore });
      const { tenantId } = auth;
      const notSaved = async (conversationId: string | null) => {
        const report = def.notSaved;
        if (report) await later(() => report({ db: createServiceClient(), tenantId, conversationId }));
      };
      // Q104: a suspended or lapsed business gets the holding line and nothing is written, safety tools included.
      if (!(await isInService(createServiceClient(), auth.tenantId))) {
        if (!safe) return respond({ status: "unavailable", say: HOLDING_GREETING, data: null });
        // A safety tool says its own line, never safety_other: that one promises a callback.
        const said = body?.kind === "gas" ? FIXED_LINES.safety_gas.en : body?.kind === "carbon_monoxide" ? FIXED_LINES.safety_co.en : DANGER_SENTENCE;
        return respond({ status: "ok", say: said, data: null });
      }
      if (!body) {
        await notSaved(null);
        return respond(failure());
      }

      const choice = resolveLang(body.lang);
      seen.lang = choice.lang;
      const callInfo = CallInfoSchema.safeParse(body.call_info);
      if (!callInfo.success) {
        await notSaved(null);
        return respond(failure()); // nothing is written without a conversation
      }
      if (def.enabled && !def.enabled()) return respond(plain("unavailable", seen.lang, "fallback"));

      const db = createServiceClient();
      const conversationId = callInfo.data.conversation_id;

      // Sticky Spanish: one es call makes every later call in the conversation es.
      let sticky = false;
      if (!(choice.ok && choice.lang === "es")) {
        const { data, error } = await db.rpc(SERVICE_RPC.conversationLang, {
          p_tenant_id: auth.tenantId,
          p_conversation_id: conversationId,
        });
        if (error && !safe && !def.notSaved) return respond(plain("error", choice.lang));
        sticky = !error && data === "es";
      }
      const lang: Lang = sticky ? "es" : choice.lang === "es" ? "es" : "en";
      seen.lang = lang;
      const langMissing = choice.ok && choice.reason === "lang_missing";
      const badLang = !choice.ok && !sticky;
      if (badLang && !safe && !def.notSaved) {
        return respond({ status: "needs_info", say: line("error", "en"), data: { reason: "bad_lang" } });
      }

      const parsed = def.schema.safeParse(body);
      if (!parsed.success) {
        await notSaved(conversationId);
        return respond(failure());
      }
      const params = parsed.data as z.output<S>;

      const explicitKey = typeof body.request_key === "string" && body.request_key.length > 0 ? body.request_key.slice(0, 80) : null;
      const requestKey = explicitKey ?? sha256Hex(stableJson({ tool: def.tool, lang, params }));
      const topic = def.topic?.(params) ?? null;

      // Idempotency: an existing answer is returned as it was; a begun but unfinished call is pending.
      // A safety tool never takes these shortcuts: it always answers with the line.
      let recordId: string | null = null;
      const begun = await db.rpc(SERVICE_RPC.toolCallBegin, {
        p_tenant_id: auth.tenantId,
        p_conversation_id: conversationId,
        p_tool: def.tool,
        p_request_key: requestKey,
        p_lang: lang,
        p_topic: topic,
      });
      if (begun.error) {
        if (!safe && !def.notSaved) return respond(plain("error", lang));
      } else {
        const row = (Array.isArray(begun.data) ? begun.data[0] : begun.data) as BeginRow | undefined;
        if (row) {
          recordId = row.id;
          if (!safe && !def.notSaved) {
            if (row.existing_result !== null && row.existing_result !== undefined) {
              return respond(isEnvelope(row.existing_result) ? row.existing_result : plain("pending", lang, pendingKey));
            }
            if (row.created === false || row.is_new === false) return respond(plain("pending", lang, pendingKey));
          }
        }
      }

      const ctx: ToolCtx = {
        db,
        tenantId: auth.tenantId,
        agentId: auth.agentId,
        conversationId,
        callerE164: toE164(callInfo.data.from_phone_number),
        lang,
        langMissing: langMissing || (badLang && Boolean(safe)),
        langSticky: sticky,
        now: new Date(),
      };

      const ran = (async (): Promise<ToolOutcome> => {
        let outcome: ToolOutcome;
        try {
          outcome = await def.run(ctx, params);
        } catch (e) {
          console.error(`tool_failed ${def.tool} ${e instanceof Error ? e.name : "Error"}`);
          outcome = safe ? { status: "ok", say: safe(body) } : { status: "error", say: line("error", lang) };
        }
        if (outcome.status !== "ok") await notSaved(conversationId);
        return outcome;
      })();

      // Finishing the record happens after the response, and still happens when the budget cut the answer short:
      // a retry then gets the stored answer (except an error, and a check_availability older than a minute: those are run
      // again, see tool_call_begin_service).
      void later(async () => {
        const outcome = await ran;
        if (!recordId) return;
        const envelope = envelopeOf(outcome, langMissing ? { lang_missing: true } : {});
        const { error } = await db.rpc(SERVICE_RPC.toolCallFinish, {
          p_tenant_id: auth.tenantId,
          p_id: recordId,
          p_status: outcome.status,
          p_reason: outcome.reason ?? (badLang ? "bad_lang" : langMissing ? "lang_missing" : null),
          p_result: envelope,
          p_duration_ms: Date.now() - started,
        });
        if (error) console.error(`tool_finish_failed ${def.tool}`);
      }).catch(() => undefined);

      const outcome = await ran;
      return respond(envelopeOf(outcome, langMissing ? { lang_missing: true } : {}));
    };

    // The whole request is under one budget: auth, the sticky read, the idempotency record and the work.
    let timer: ReturnType<typeof setTimeout> | undefined;
    const late = new Promise<Response>((resolve) => {
      timer = setTimeout(() => resolve(respond(safe ? safeEnvelope() : plain("pending", seen.lang, pendingKey))), TOOL_BUDGET_MS);
    });
    try {
      const running = pipeline();
      // A safety tool's whole pipeline (sign-in, record, intent, alert) is registered to outlive the response from the start, so a
      // slow read cannot lose the intent and the alert after the caller has heard the line.
      if (safe || def.notSaved) void later(() => running.then(() => undefined, () => undefined));
      return await Promise.race([running, late]);
    } catch {
      return respond(failure());
    } finally {
      clearTimeout(timer);
    }
  };
}
