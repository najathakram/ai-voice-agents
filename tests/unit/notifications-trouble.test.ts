import { describe, expect, it } from "vitest";
import type { SupabaseClient } from "@supabase/supabase-js";
import { listCouldNotDeliver } from "@/modules/notifications/queries";

const NOTE = "44444444-4444-4444-8444-444444444444";

/** A database that answers the reads "Could not deliver" makes: one failed email about one call alert. */
function fakeDb(o: { callError?: boolean }) {
  const rows: Record<string, unknown[]> = {
    notification_deliveries: [{ id: "d1", notification_id: NOTE, channel: "email", status: "failed", skip_reason: null, created_at: "2026-12-22T10:00:00Z" }],
    caller_texts: [],
    notifications: [{ id: NOTE, event_id: "e1", created_at: "2026-12-22T10:00:00Z" }],
    notification_events: [{ id: "e1", kind: "call_needs_you", reason: null, subject_type: "call", subject_id: "c1" }],
    calls: [{ id: "c1", status: "completed", disposition: "callback_requested", follow_up_status: "open" }],
  };
  const from = (table: string) => {
    const q: Record<string, unknown> = {};
    for (const m of ["select", "eq", "in", "gte", "order", "limit"]) q[m] = () => q;
    q.then = (res: (v: unknown) => unknown) => res(table === "calls" && o.callError ? { data: null, error: { code: "57P01" } } : { data: rows[table], error: null });
    return q;
  };
  return { from } as unknown as SupabaseClient;
}

describe("Could not deliver", () => {
  it("an undelivered call alert carries why it was raised", async () => {
    const [row] = await listCouldNotDeliver(fakeDb({}), "t1", "u1");
    expect(row).toMatchObject({ kind: "call_needs_you", callReason: "callback" });
  });
  it("an unreadable call keeps the general words", async () => {
    const [row] = await listCouldNotDeliver(fakeDb({ callError: true }), "t1", "u1");
    expect(row).toMatchObject({ kind: "call_needs_you", callReason: null });
  });
});
