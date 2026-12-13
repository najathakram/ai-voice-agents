import { z } from "zod";
import { formatDateTime } from "@/lib/format";

/** A text sender the breaker paused. The business name is null for the platform sender. No phone number, service id or token. */
export type PausedSender = { tenantId: string | null; name: string | null; reason: string; since: string };

const Answer = z.object({
  ok: z.literal(true),
  senders: z.array(
    z.object({ tenant_id: z.string().nullable(), tenant_name: z.string().nullable(), scope: z.string(), state_reason: z.string().nullable(), updated_at: z.string() }),
  ),
});

/** "carrier_errors" reads "Too many carrier errors"; any other code reads neutrally, never raw. */
export function pausedReasonLabel(reason: string | null): string {
  return reason === "carrier_errors" ? "Too many carrier errors" : "Paused by the system";
}

/** Null for anything but the database's own answer (a refusal, an error, an unreadable shape). */
export function parsePausedSenders(data: unknown): PausedSender[] | null {
  const r = Answer.safeParse(data);
  return r.success ? r.data.senders.map((s) => ({ tenantId: s.tenant_id, name: s.tenant_name, reason: pausedReasonLabel(s.state_reason), since: s.updated_at })) : null;
}

export function pausedSince(iso: string): string {
  return `${formatDateTime(iso, "UTC")} UTC`;
}
