import { z } from "zod";
import { bookingApproved } from "@/modules/receptionist/compile";
import { fillLine, line, slotSay } from "@/modules/receptionist/say";
import { SERVICE_RPC } from "@/modules/receptionist/types";
import { voiceDepsFor } from "@/modules/scheduling/voice-deps";
import { bookOffered } from "@/modules/scheduling/voice";
import { CONSENT_SCRIPT_VERSION, consentQuestion } from "@/modules/texts/consent-script";
import { spokenToE164, toolRoute, type ToolCtx, type ToolOutcome } from "@/server/tool-handler";

const text = (max: number) => z.string().trim().max(max).optional();

const Params = z.object({
  start: text(40),
  caller_name: text(120),
  callback_number: text(40),
  site_address: text(240),
  notes: text(300),
  // The model's claim that the caller said yes. Only JSON true counts: a string, a number or a missing value is not a yes (ADR U6).
  caller_confirmed: z.unknown().optional(), // zod 4: a bare z.unknown() makes a missing key an error
});

/** Q54: a slow read costs the question, never the booking answer. */
const CONSENT_READ_MS = 1_500;
/** Q54: how long the booked line still waits for the question once the booking has answered. */
const CONSENT_WAIT_MS = 200;

/** Q172: Phonic stops waiting at 5 s on its own clock, so after a slower booking the question might never be heard. */
const CONSENT_MAX_ELAPSED_MS = 3_000;

/** The text message question to add to a booked line, or null. It never throws. */
async function consentAsk(ctx: ToolCtx): Promise<string | null> {
  if (ctx.lang !== "en" || !ctx.callerE164) return null;
  try {
    const signal = AbortSignal.timeout(CONSENT_READ_MS);
    const [allowed, tenant] = await Promise.all([
      ctx.db.rpc(SERVICE_RPC.textPromiseAllowed, { p_tenant_id: ctx.tenantId, p_phone_e164: ctx.callerE164 }).abortSignal(signal),
      ctx.db.from("tenants").select("name").eq("id", ctx.tenantId).abortSignal(signal).maybeSingle(),
    ]);
    const business = (tenant.data as { name?: string } | null)?.name;
    return allowed.data === true && business ? consentQuestion("en", business, ctx.callerE164.slice(-4)) : null;
  } catch {
    return null;
  }
}

async function run(ctx: ToolCtx, p: z.output<typeof Params>): Promise<ToolOutcome> {
  if (p.caller_confirmed !== true) return { status: "needs_info", reason: "confirm_first", say: line("confirm_first", ctx.lang) };
  if (!p.caller_name) return { status: "needs_info", reason: "need_name", say: line("need_name", ctx.lang) };
  // The caller id decides whose job this is; a spoken number is only a callback (and the fallback when the caller id is withheld), as in the lead tool.
  const callback = spokenToE164(p.callback_number);
  if (!ctx.callerE164 && !callback) return { status: "needs_info", reason: "need_number", say: line("need_number", ctx.lang) };

  const asking = consentAsk(ctx); // started before the booking, so a quick read adds no time
  const booking = await bookOffered(await voiceDepsFor(ctx.db), {
    tenantId: ctx.tenantId,
    conversationId: ctx.conversationId,
    start: p.start ?? "",
    callerName: p.caller_name,
    callerE164: ctx.callerE164,
    callbackE164: callback,
    siteAddress: p.site_address || null,
    notes: p.notes || null,
  });
  switch (booking.kind) {
    // "booked" is said only here, and only when the database says the visit is confirmed.
    case "booked": {
      const booked = fillLine("booked", ctx.lang, { slot: slotSay(booking.start, booking.timeZone, ctx.lang) });
      let timer: ReturnType<typeof setTimeout> | undefined;
      const question = await Promise.race([asking, new Promise<null>((done) => (timer = setTimeout(done, CONSENT_WAIT_MS, null)))]);
      clearTimeout(timer);
      if (!question || Date.now() - ctx.now.getTime() > CONSENT_MAX_ELAPSED_MS) return { status: "ok", say: booked };
      // text_consent records an answer only when this mark is on the stored booking.
      return { status: "ok", say: `${booked} ${question}`, data: { text_consent: CONSENT_SCRIPT_VERSION } };
    }
    case "pending":
      return { status: "pending", say: line("booking_pending", ctx.lang) };
    case "refused":
      switch (booking.reason) {
        case "not_offered":
          return { status: "needs_info", reason: "not_offered", say: line("confirm_first", ctx.lang) };
        case "slot_taken":
          return { status: "unavailable", reason: "slot_taken", say: line("slot_gone", ctx.lang) };
        case "already_booked":
          return { status: "unavailable", reason: "already_booked", say: line("already_booked", ctx.lang) };
        case "calendar_unavailable":
          return { status: "unavailable", reason: "calendar_unavailable", say: line("fallback", ctx.lang) };
        default:
          return { status: "unavailable", say: line("fallback", ctx.lang) };
      }
    default:
      return { status: "error", say: line("error", ctx.lang) };
  }
}

export const POST = toolRoute({ tool: "book_visit", schema: Params, pendingLine: "booking_pending", enabled: bookingApproved, run }); // not approved by the owner yet: nothing is written (L-051, one gate)
