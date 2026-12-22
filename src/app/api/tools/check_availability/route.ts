import { z } from "zod";
import { bookingApproved } from "@/modules/receptionist/compile";
import { fillLine, line, listText, offerText, slotSay } from "@/modules/receptionist/say";
import { voiceDepsFor } from "@/modules/scheduling/voice-deps";
import { offerSlots } from "@/modules/scheduling/voice";
import { toolRoute, type ToolCtx, type ToolOutcome } from "@/server/tool-handler";

// "Leave empty" arrives as an empty string; both are read as not given.
const Params = z.object({
  visit_type: z.string().trim().max(80).optional(),
  date_from: z.string().trim().max(40).optional(),
  time_from: z.string().trim().max(40).optional(),
});

async function run(ctx: ToolCtx, p: z.output<typeof Params>): Promise<ToolOutcome> {
  const offer = await offerSlots(await voiceDepsFor(ctx.db), ctx.tenantId, { visitType: p.visit_type || null, dateFrom: p.date_from || null, timeFrom: p.time_from || null });
  if (offer.ok) {
    const slots = offer.starts.map((start) => ({ start, say: slotSay(start, offer.timeZone, ctx.lang) }));
    return {
      status: "ok",
      say: fillLine("slots_offer", ctx.lang, { list: offerText(offer.starts, offer.timeZone, offer.today, ctx.lang) }),
      data: { slots, visit_type_id: offer.visitTypeId, today: offer.today },
    };
  }
  switch (offer.reason) {
    case "which_visit":
      return { status: "needs_info", reason: "which_visit", say: fillLine("which_visit", ctx.lang, { list: listText(offer.names, ctx.lang) }), data: { visit_types: offer.names, today: offer.today } };
    case "no_slots":
      return { status: "unavailable", reason: "no_slots", say: line("no_slots", ctx.lang), data: { today: offer.today } };
    case "calendar_unavailable":
      return { status: "unavailable", reason: "calendar_unavailable", say: line("fallback", ctx.lang) };
    default:
      return { status: "unavailable", say: line("fallback", ctx.lang) };
  }
}

export const POST = toolRoute({ tool: "check_availability", schema: Params, enabled: bookingApproved, run }); // not approved by the owner yet: nothing is read or recorded (L-051, one gate)
