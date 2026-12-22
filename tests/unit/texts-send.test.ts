import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { SupabaseClient } from "@supabase/supabase-js";
import { callerJobFrom, ownerJobFrom, processCallerTexts, sendText, type SendDeps, type TextFinish } from "@/modules/texts/send";
import { resetServerEnvForTests } from "@/server/env";
import { FakeSms, makeCallerJob, makeOwnerJob, NOON } from "../support/fake-sms";

function deps(sms: FakeSms, finishes: TextFinish[], over: Partial<SendDeps> = {}): SendDeps {
  return { sms, finish: async (_job, f) => void finishes.push(f), now: () => NOON, appBaseUrl: "https://app.example.test", inService: async () => true, ...over };
}

describe("sendText", () => {
  it("sends once, with the status callback naming the row, and reports sent with the provider sid", async () => {
    const sms = new FakeSms();
    const finishes: TextFinish[] = [];
    const job = makeCallerJob();
    expect(await sendText(job, deps(sms, finishes))).toEqual({ kind: "sent" });
    expect(sms.accepted).toHaveLength(1);
    expect(sms.accepted[0]!.statusCallback).toBe(`https://app.example.test/api/webhooks/twilio/status?d=c${job.id}&m=MG00000000000000000000000000000001`);
    expect(sms.accepted[0]!.to).toBe("+15125550142");
    expect(finishes).toEqual([{ outcome: "sent", sid: expect.stringMatching(/^SM/) }]);
  });

  it("an owner text carries d in its status callback", async () => {
    const sms = new FakeSms();
    const job = makeOwnerJob();
    await sendText(job, deps(sms, []));
    expect(sms.accepted[0]!.statusCallback).toContain(`?d=d${job.id}&m=MG`);
  });

  it("transports() false without TEXTS_LIVE leaves waiting not_set_up, never sent", async () => {
    const sms = new FakeSms();
    sms.live = false;
    const finishes: TextFinish[] = [];
    const out = await sendText(makeCallerJob(), deps(sms, finishes));
    expect(out).toEqual({ kind: "held", reason: "not_set_up" });
    expect(sms.calls).toHaveLength(0);
    expect(finishes).toEqual([{ outcome: "not_configured" }]);
  });

  it("an urgent owner text with no transport is skipped at once so the email fallback fires; other texts wait", async () => {
    const sms = new FakeSms();
    sms.live = false;
    const finishes: TextFinish[] = [];
    expect(await sendText(makeOwnerJob(), deps(sms, finishes))).toEqual({ kind: "skipped", reason: "not_set_up" });
    expect(finishes).toEqual([{ outcome: "skipped", code: "not_set_up" }]);
    const other: TextFinish[] = [];
    await sendText(makeOwnerJob({ kind: "verify_code", consentGranted: true, vars: { ...makeOwnerJob().vars, code: "123456" } }), deps(sms, other));
    expect(other).toEqual([{ outcome: "not_configured" }]);
  });

  it("no APP_BASE_URL means nowhere to report status: nothing is sent", async () => {
    const sms = new FakeSms();
    const finishes: TextFinish[] = [];
    await sendText(makeCallerJob(), deps(sms, finishes, { appBaseUrl: null }));
    expect(sms.calls).toHaveLength(0);
    expect(finishes).toEqual([{ outcome: "not_configured" }]);
  });

  it("a gate skip is reported with its reason and sends nothing", async () => {
    const sms = new FakeSms();
    const finishes: TextFinish[] = [];
    await sendText(makeCallerJob({ consentGranted: false }), deps(sms, finishes));
    expect(sms.calls).toHaveLength(0);
    expect(finishes).toEqual([{ outcome: "skipped", code: "no_consent" }]);
  });

  it("quiet hours hold the row until 8 am", async () => {
    const sms = new FakeSms();
    const finishes: TextFinish[] = [];
    await sendText(makeCallerJob(), deps(sms, finishes, { now: () => new Date("2026-12-11T03:00:00.000Z") }));
    expect(finishes).toEqual([{ outcome: "held", until: new Date("2026-12-11T13:00:00.000Z") }]);
    expect(sms.calls).toHaveLength(0);
  });

  it("a rate limit is retryable (SQL picks the wait); 21610 is rejected with its code; a bad number is skipped", async () => {
    const run = async (fault: "rate_limited" | "opted_out" | "bad_number" | "sender") => {
      const finishes: TextFinish[] = [];
      await sendText(makeOwnerJob(), deps(new FakeSms().failNext(fault), finishes));
      return finishes[0];
    };
    expect(await run("rate_limited")).toEqual({ outcome: "retryable", code: "20429" });
    expect(await run("opted_out")).toEqual({ outcome: "rejected", code: "21610" });
    expect(await run("bad_number")).toEqual({ outcome: "skipped", code: "bad_number" });
    expect(await run("sender")).toEqual({ outcome: "rejected", code: "30034" });
  });

  it("network timeout leaves unknown", async () => {
    const finishes: TextFinish[] = [];
    const out = await sendText(makeCallerJob(), deps(new FakeSms().failNext("unknown_after_send"), finishes));
    expect(out).toEqual({ kind: "unknown" });
    expect(finishes).toEqual([{ outcome: "unknown" }]);
  });
});

describe("context to job", () => {
  const row = { id: "11111111-1111-4111-8111-111111111111", tenant_id: "22222222-2222-4222-8222-222222222222", attempts: 1 };
  const caller = {
    kind: "caller_moved", language: "es", to_e164: null, appointment_version: 10, current_version: 10, visit_starts_at: "2026-12-18T14:30:00.000Z",
    business_name: "Northside Plumbing", timezone: "America/New_York", business_phone_e164: "+15125550100", consent_granted: true, first_text: true, suppressed: false,
    sender_state: "ready", messaging_service_sid: "MG1",
  };
  it("a caller with no number is withheld, and a context that does not parse gives no job", () => {
    expect(callerJobFrom(row, caller)).toMatchObject({ table: "c", kind: "caller_moved", withheld: true, toE164: null, language: "es", consentGranted: true, firstText: true });
    expect(callerJobFrom(row, { ...caller, first_text: undefined })).toBeNull();
    expect(callerJobFrom(row, { error: "not_found" })).toBeNull();
  });

  const owner = {
    kind: "alert", phone_e164: "+15125550142", phone_state: "verified", consent_granted: true, suppressed: false, sender_state: "ready",
    messaging_service_sid: null, business_name: "Northside Plumbing", timezone: "America/New_York", event_kind: "urgent_call",
    event_reason: "gas_smell", event_phone_e164: null, event_subject_id: null, event_created_at: "2026-12-10T17:00:00.000Z",
  };
  it("an owner alert uses the platform sender, falls back to the env Messaging Service, and only urgent calls are texted", () => {
    const opts = { appBaseUrl: "https://app.example.test", platformSid: "MGPLATFORM" };
    const job = ownerJobFrom(row, owner, opts)!;
    expect(job).toMatchObject({ table: "d", kind: "urgent_call", sender: { scope: "platform", messagingServiceSid: "MGPLATFORM" }, vars: { link: "https://app.example.test/", reason: "gas_smell", callbackE164: null } });
    expect(ownerJobFrom(row, { ...owner, event_subject_id: "33333333-3333-4333-8333-333333333333" }, opts)!.vars.link).toBe("https://app.example.test/calls/33333333-3333-4333-8333-333333333333");
    expect(ownerJobFrom(row, { ...owner, event_kind: "visit_booked" }, opts)).toBeNull();
    expect(ownerJobFrom(row, { ...owner, kind: "verify_code", verify_code: "123456", event_kind: null, phone_state: "unverified" }, opts)).toMatchObject({ kind: "verify_code", vars: { code: "123456" } });
  });
});

/** A database that behaves like the claim contract: only waiting rows are claimed; finishing moves them. */
function fakeDb(claimRow: Record<string, unknown>, context: Record<string, unknown>) {
  const status = new Map<string, string>([[String(claimRow.id), "waiting"]]);
  const rpc = vi.fn(async (name: string) => {
    if (name === "caller_texts_claim_service") {
      if (status.get(String(claimRow.id)) !== "waiting") return { data: [], error: null };
      status.set(String(claimRow.id), "sending");
      return { data: [claimRow], error: null };
    }
    if (name === "caller_text_context_service") return { data: context, error: null };
    return { data: null, error: { code: "XX000" } };
  });
  return { db: { rpc } as unknown as SupabaseClient, status };
}

const claimRow = { id: "11111111-1111-4111-8111-111111111111", tenant_id: "22222222-2222-4222-8222-222222222222", attempts: 1, kind: "caller_confirmation", status: "sending" };
const context = {
  kind: "caller_confirmation", language: "en", to_e164: "+15125550142", appointment_version: 10, current_version: 10,
  visit_starts_at: "2026-12-18T14:30:00.000Z", business_name: "Northside Plumbing", timezone: "America/New_York",
  business_phone_e164: "+15125550100", consent_granted: true, first_text: true, suppressed: false, sender_state: "ready", messaging_service_sid: "MG00000000000000000000000000000001",
};

describe("processCallerTexts (worker)", () => {
  beforeEach(() => {
    vi.stubEnv("SUPABASE_SERVICE_ROLE_KEY", "synthetic-service-role");
    vi.stubEnv("APP_BASE_URL", "https://app.example.test");
    resetServerEnvForTests();
  });
  afterEach(() => {
    vi.unstubAllEnvs();
    resetServerEnvForTests();
  });

  it("network timeout leaves unknown and is never re-sent by the worker", async () => {
    const sms = new FakeSms().failNext("unknown_after_send");
    const { db, status } = fakeDb(claimRow, context);
    const d = deps(sms, [], { finish: async (job, f) => void status.set(job.id, f.outcome === "retryable" ? "waiting" : f.outcome) });
    const first = await processCallerTexts({}, db, d);
    const second = await processCallerTexts({}, db, d);
    const third = await processCallerTexts({}, db, d);
    expect(first.unknown).toBe(1);
    expect(second.claimed + third.claimed).toBe(0);
    expect(status.get(claimRow.id)).toBe("unknown");
    expect(sms.calls).toHaveLength(1);
  });

  it("a lost report after the send leaves the row sending and nothing sends again", async () => {
    const sms = new FakeSms();
    const { db } = fakeDb(claimRow, context);
    const d = deps(sms, [], { finish: async () => Promise.reject(new Error("db down")) });
    const first = await processCallerTexts({}, db, d);
    const second = await processCallerTexts({}, db, d);
    expect(first.errors).toBe(1);
    expect(second.claimed).toBe(0);
    expect(sms.calls).toHaveLength(1);
  });

  it("a context that cannot be read is skipped, not sent", async () => {
    const sms = new FakeSms();
    const finishes: TextFinish[] = [];
    const { db } = fakeDb(claimRow, { error: "not_found" });
    const r = await processCallerTexts({}, db, deps(sms, finishes));
    expect(r.skipped).toBe(1);
    expect(finishes).toEqual([{ outcome: "skipped", code: "not_allowed" }]);
    expect(sms.calls).toHaveLength(0);
  });

  it("a claim answer of the wrong shape throws instead of sending", async () => {
    const db = { rpc: async () => ({ data: [{ id: "x" }], error: null }) } as unknown as SupabaseClient;
    await expect(processCallerTexts({}, db, deps(new FakeSms(), []))).rejects.toThrow("caller_texts_claim_shape");
  });
});
