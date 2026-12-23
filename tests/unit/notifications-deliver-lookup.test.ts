import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { SupabaseClient } from "@supabase/supabase-js";
import { deliverNotificationsBatch } from "@/modules/notifications/deliver";
import { resetServerEnvForTests, serverEnv } from "@/server/env";

// The stored-value table is empty here: getConfig is the environment (its own tests cover the override).
const config = vi.hoisted(() => ({ fail: false }));
vi.mock("@/server/config", () => ({
  getConfig: async () => {
    if (config.fail) throw new Error("config_read_failed");
    return serverEnv();
  },
}));
import { FakeEmail } from "../support/fake-email";
import { FakePush } from "../support/fake-push";
import { FakeSms } from "../support/fake-sms";

const row = {
  id: "11111111-1111-4111-8111-111111111111", tenant_id: "22222222-2222-4222-8222-222222222222", attempts: 1,
  user_id: "33333333-3333-4333-8333-333333333333", notification_id: "44444444-4444-4444-8444-444444444444", kind: "alert", channel: "email",
};

/** A database whose reads can fail: records every finish call. */
function fakeDb(opts: { eventError?: boolean; authError?: boolean; noEmail?: boolean; callAlert?: { disposition: string } | { error: true } }) {
  const finishes: Record<string, unknown>[] = [];
  const table = (name: string) => ({
    select: () => ({
      eq: () => ({
        eq: () => ({
          maybeSingle: async () =>
            name === "notifications" ? { data: { event_id: "e1" }, error: null }
            : name === "notification_events" ? (opts.eventError ? { data: null, error: { code: "57P01" } } : { data: opts.callAlert ? { kind: "call_needs_you", subject_type: "call", subject_id: "c1", phone_e164: null } : { kind: "urgent_call", subject_type: "call", subject_id: null, phone_e164: null }, error: null })
            : name === "calls" ? ("error" in (opts.callAlert ?? {}) ? { data: null, error: { code: "57P01" } } : { data: { status: "completed", disposition: (opts.callAlert as { disposition: string }).disposition, follow_up_status: "none" }, error: null })
            : { data: null, error: null },
        }),
        maybeSingle: async () => ({ data: { name: "Synthetic Plumbing" }, error: null }),
      }),
    }),
  });
  const db = {
    rpc: vi.fn(async (name: string, args: Record<string, unknown>) => {
      if (name === "notification_deliveries_claim_service") return { data: [row], error: null };
      finishes.push(args);
      return { data: { ok: true }, error: null };
    }),
    from: (name: string) => table(name),
    auth: {
      admin: {
        getUserById: async () =>
          opts.authError ? { data: { user: null }, error: { message: "upstream", status: 500 } } : { data: { user: { email: opts.noEmail ? null : "owner@synthetic.test" } }, error: null },
      },
    },
  } as unknown as SupabaseClient;
  return { db, finishes };
}

const deps = (email: FakeEmail) => ({ email, push: { vapid: null, send: new FakePush().send }, appBaseUrl: "https://app.example.test", send: { sms: new FakeSms(), finish: async () => {}, now: () => new Date(), appBaseUrl: "https://app.example.test", inService: async () => true } });

describe("email lookups", () => {
  beforeEach(() => {
    vi.stubEnv("SUPABASE_SERVICE_ROLE_KEY", "synthetic-service-role");
    resetServerEnvForTests();
  });
  afterEach(() => {
    config.fail = false;
    vi.unstubAllEnvs();
    resetServerEnvForTests();
  });

  it("a failed read or a failed user lookup is retryable lookup_failed, never skipped or rejected", async () => {
    for (const opts of [{ eventError: true }, { authError: true }]) {
      const { db, finishes } = fakeDb(opts);
      const email = new FakeEmail();
      const out = await deliverNotificationsBatch({}, db, deps(email));
      expect(out.emailRetry).toBe(1);
      expect(finishes).toEqual([{ p_delivery_id: row.id, p_outcome: "retryable", p_code: "lookup_failed", p_message_id: null }]);
      expect(email.calls).toHaveLength(0);
    }
  });

  it("a call alert email says why the call needs you; a failed call read retries", async () => {
    const email = new FakeEmail();
    const { db, finishes } = fakeDb({ callAlert: { disposition: "booking_pending" } });
    await deliverNotificationsBatch({}, db, deps(email));
    expect(email.calls[0]!.subject).toBe("A caller asked for a visit that is not confirmed yet");
    expect(email.calls[0]!.text).toContain("Look at it in Appointments in an hour. If it says Needs checking, please call the customer.");
    expect(finishes[0]).toMatchObject({ p_outcome: "sent" });
    const failing = fakeDb({ callAlert: { error: true } });
    const email2 = new FakeEmail();
    await deliverNotificationsBatch({}, failing.db, deps(email2));
    expect(failing.finishes[0]).toMatchObject({ p_outcome: "retryable", p_code: "lookup_failed" });
    expect(email2.calls).toHaveLength(0);
  });

  it("the worker names the channels it can send: email, sms and push (an old build names none and never claims push)", async () => {
    const { db } = fakeDb({});
    await deliverNotificationsBatch({}, db, deps(new FakeEmail()));
    expect(db.rpc).toHaveBeenCalledWith("notification_deliveries_claim_service", { p_limit: 20, p_channels: ["email", "sms", "push"] });
  });

  it("a user that exists with no email is rejected no_address", async () => {
    const { db, finishes } = fakeDb({ noEmail: true });
    await deliverNotificationsBatch({}, db, deps(new FakeEmail()));
    expect(finishes[0]).toMatchObject({ p_outcome: "rejected", p_code: "no_address" });
  });

  it("settings that cannot be read claim nothing, so no row is left sending", async () => {
    config.fail = true;
    const { db } = fakeDb({});
    await expect(deliverNotificationsBatch({}, db, deps(new FakeEmail()))).rejects.toThrow("config_read_failed");
    expect(db.rpc).not.toHaveBeenCalled();
  });

  it("409 same key finishes as unknown: an earlier try used the key, so it may have arrived", async () => {
    const { db, finishes } = fakeDb({});
    const email = new FakeEmail();
    email.send = async () => ({ kind: "rejected", code: "invalid_idempotent_request" });
    await deliverNotificationsBatch({}, db, deps(email));
    expect(finishes).toEqual([{ p_delivery_id: row.id, p_outcome: "unknown", p_code: "invalid_idempotent_request", p_message_id: null }]);
  });

  it("a send that throws is retryable, not left to turn unknown, and the retry reuses the delivery id as key", async () => {
    const { db, finishes } = fakeDb({});
    const email = new FakeEmail();
    const send = email.send.bind(email);
    email.send = async (m) => {
      await send(m);
      throw new Error("boom");
    };
    const out = await deliverNotificationsBatch({}, db, deps(email));
    expect(out.emailRetry).toBe(1);
    expect(out.errors).toBe(0);
    expect(finishes).toEqual([{ p_delivery_id: row.id, p_outcome: "retryable", p_code: "send_failed", p_message_id: null }]);
    expect(email.calls[0]!.idempotencyKey).toBe(row.id);
  });
});
