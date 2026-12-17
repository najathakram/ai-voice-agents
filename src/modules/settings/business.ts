import { z } from "zod";
import { formatPhone, normalizePhone } from "@/lib/format";
import { STALE_TENANT_TEXT } from "@/modules/tenancy/model";

/** Pure rules for the Business settings screen (no I/O), shared by the screen, the server action and the unit tests. */

export const BUSINESS_NAME_MAX = 200;
const E164 = /^\+[1-9][0-9]{6,14}$/;

/** What a person typed in the voicemail box: empty clears it, a number is turned into E.164, anything else is refused. */
export function normalizeVoicemail(input: string | null | undefined): { ok: true; value: string | null } | { ok: false } {
  const raw = (input ?? "").trim();
  if (raw === "") return { ok: true, value: null };
  if (E164.test(raw)) return { ok: true, value: raw };
  const phone = normalizePhone(raw);
  return phone && E164.test(phone) ? { ok: true, value: phone } : { ok: false };
}

/** How a stored E.164 number is shown in the box: (555) 010-0123. */
export function voicemailForInput(e164: string | null): string {
  return e164 ? formatPhone(e164) : "";
}

export type BusinessField = "name" | "timezone" | "voicemail_number";
export type BusinessFailCode = "forbidden" | "stale_tenant" | "invalid" | "stale" | "failed";

export interface BusinessValues {
  name: string;
  timezone: string;
  voicemailNumber: string | null;
}

export type SaveBusinessResult =
  | { ok: true; updatedAt: string; changed: BusinessField[]; previous: BusinessValues }
  | { ok: false; code: BusinessFailCode; field?: BusinessField };

const Field = z.enum(["name", "timezone", "voicemail_number"]);

/** What `tenant_settings_save` answers. `not_found` is shown as "forbidden": the screen never learns which it was. */
const Answer = z.union([
  z.object({
    ok: z.literal(true),
    updated_at: z.string().min(1),
    changed: z.array(Field),
    previous: z.object({ name: z.string(), timezone: z.string(), voicemail_number: z.string().nullable() }),
  }),
  z.object({ error: z.enum(["not_found", "stale", "invalid"]), field: Field.optional() }),
]);

export function parseSaveAnswer(data: unknown): SaveBusinessResult {
  const a = Answer.safeParse(data);
  if (!a.success) return { ok: false, code: "failed" };
  const v = a.data;
  if ("ok" in v) {
    return {
      ok: true,
      updatedAt: v.updated_at,
      changed: v.changed,
      previous: { name: v.previous.name, timezone: v.previous.timezone, voicemailNumber: v.previous.voicemail_number },
    };
  }
  if (v.error === "not_found") return { ok: false, code: "forbidden" };
  if (v.error === "stale") return { ok: false, code: "stale" };
  return { ok: false, code: "invalid", ...(v.field ? { field: v.field } : {}) };
}

/** Plain words for a failed save. Never a raw error. */
export function businessMessage(code: BusinessFailCode, field?: BusinessField): string {
  if (code === "stale_tenant") return STALE_TENANT_TEXT;
  if (code === "stale") return "Someone else changed these settings. Load the latest and try again.";
  if (code === "forbidden") return "Only an owner can change business settings.";
  if (code === "invalid") {
    if (field === "name") return "Enter a business name.";
    if (field === "timezone") return "Choose a time zone from the list.";
    if (field === "voicemail_number") return "Use a phone that goes to your own voicemail, not the number your customers call.";
  }
  return "Your changes were not saved. Try again.";
}

export const VOICEMAIL_FORMAT_MESSAGE = "Enter a phone number with area code, like (512) 555-0142.";
export const SAVED_MESSAGE = "Business settings saved.";
export const UNDONE_MESSAGE = "Business settings put back.";
