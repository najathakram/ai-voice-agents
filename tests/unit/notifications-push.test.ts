import { createECDH } from "node:crypto";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { SupabaseClient } from "@supabase/supabase-js";
import { sendPush, PUSH_TTL_SECONDS, type PushAlert, type PushDeps } from "@/modules/notifications/push";
import { vapidFrom, vapidPublicKey } from "@/modules/notifications/vapid";
import { FakePush } from "../support/fake-push";

// Throwaway P-256 key, generated here: no real key is ever in source.
const pair = (() => {
  const e = createECDH("prime256v1");
  e.generateKeys();
  return { privateKey: e.getPrivateKey().toString("base64url"), publicKey: e.getPublicKey().toString("base64url") };
})();

const NOTE = "44444444-4444-4444-8444-444444444444";
const alert = (o: Partial<PushAlert> = {}): PushAlert => ({
  tenantId: "22222222-2222-4222-8222-222222222222",
  userId: "33333333-3333-4333-8333-333333333333",
  notificationId: NOTE,
  tenantName: "Northside Roofing",
  kind: "urgent_call",
  url: "https://app.example.test/calls/c1",
  event: { subject_type: "call", subject_id: "c1", phone_e164: "+15550100123", reason: "gas_smell" },
  ...o,
});

type Sub = { endpoint: string; p256dh: string; auth: string; show_caller: boolean };
const sub = (n: string, show = false): Sub => ({ endpoint: `https://fcm.googleapis.com/fcm/send/synthetic-${n}`, p256dh: "AAAA", auth: "BBBB", show_caller: show });

/** A database that answers the reads push.ts makes, and records the deletes. */
function fakeDb(o: { subs?: Sub[]; subsError?: boolean; call?: Record<string, unknown> | null; callError?: boolean; contact?: string | null }) {
  const deleted: string[] = [];
  const from = (table: string) => {
    const eqs: Record<string, unknown> = {};
    let del = false;
    const q: Record<string, unknown> = {
      select: () => q,
      eq: (c: string, v: unknown) => ((eqs[c] = v), q),
      delete: () => ((del = true), q),
      maybeSingle: async () => {
        if (table === "calls") return o.callError ? { data: null, error: { code: "57P01" } } : { data: o.call ?? null, error: null };
        if (table === "contacts") return { data: o.contact ? { name: o.contact } : null, error: null };
        return { data: null, error: null };
      },
      then: (res: (v: unknown) => unknown) => {
        if (del) {
          deleted.push(String(eqs.endpoint));
          return res({ data: null, error: null });
        }
        return res(o.subsError ? { data: null, error: { code: "57P01" } } : { data: o.subs ?? [], error: null });
      },
    };
    return q;
  };
  return { db: { from } as unknown as SupabaseClient, deleted };
}

const deps = (fake: FakePush): PushDeps & { vapid: NonNullable<PushDeps["vapid"]> } => ({
  vapid: { publicKey: pair.publicKey, privateKey: pair.privateKey, subject: "https://app.example.test" },
  send: fake.send,
});

afterEach(() => vi.useRealTimers());

describe("the payload", () => {
  it("is the KIND_INFO line and the business name, never the caller number", async () => {
    const fake = new FakePush();
    const { db } = fakeDb({ subs: [sub("a")] });
    const r = await sendPush(db, alert(), deps(fake));
    expect(r).toEqual({ outcome: "sent", code: null });
    const body = fake.sent[0]!.body;
    expect(JSON.parse(body)).toEqual({ title: "Urgent call", body: "Northside Roofing", tag: NOTE, url: "https://app.example.test/calls/c1" });
    expect(body).not.toContain("0100123");
    expect(body).not.toContain("phone_e164");
    expect(body).not.toContain("gas");
  });

  it("the other two kinds say their own line", async () => {
    for (const [kind, title] of [["call_needs_you", "A call needs you"], ["visit_booked", "A visit was booked"]] as const) {
      const fake = new FakePush();
      await sendPush(fakeDb({ subs: [sub("a")] }).db, alert({ kind }), deps(fake));
      expect(JSON.parse(fake.sent[0]!.body).title).toBe(title);
    }
  });

  it("TTL 3600, urgency high only for urgent_call, topic is the id without dashes", async () => {
    const fake = new FakePush();
    await sendPush(fakeDb({ subs: [sub("a")] }).db, alert(), deps(fake));
    await sendPush(fakeDb({ subs: [sub("a")] }).db, alert({ kind: "visit_booked" }), deps(fake));
    expect(PUSH_TTL_SECONDS).toBe(3600);
    expect(fake.sent.map((s) => [s.ttl, s.urgency, s.topic])).toEqual([
      [3600, "high", "44444444444444448444444444444444"],
      [3600, "normal", "44444444444444448444444444444444"],
    ]);
  });

  it("a device with 'show who called' on gets the caller but never the reason; a device with it off does not (same send)", async () => {
    const fake = new FakePush();
    const { db } = fakeDb({ subs: [sub("off"), sub("on", true)], call: { caller_e164: "+15550100123", caller_withheld: false, contact_id: null } });
    expect((await sendPush(db, alert(), deps(fake))).outcome).toBe("sent");
    const off = fake.sent.find((s) => s.endpoint.endsWith("off"))!.body;
    const on = JSON.parse(fake.sent.find((s) => s.endpoint.endsWith("on"))!.body);
    expect(off).not.toContain("0100123");
    expect(JSON.parse(off).body).toBe("Northside Roofing");
    expect(on).toMatchObject({ title: "Urgent call", tag: NOTE });
    expect(on.body).toBe("Northside Roofing\n(555) 010-0123");
    expect(off).not.toContain("gas smell");
  });

  it("with it on, the customer's name wins over the number, and a call alert never says why", async () => {
    const fake = new FakePush();
    const { db } = fakeDb({
      subs: [sub("on", true)],
      call: { caller_e164: "+15550100123", caller_withheld: false, contact_id: "k1", status: "completed", disposition: "callback_requested", follow_up_status: "open" },
      contact: "Dana Lee",
    });
    await sendPush(db, alert({ kind: "call_needs_you", event: { subject_type: "call", subject_id: "c1", phone_e164: null, reason: null } }), deps(fake));
    expect(JSON.parse(fake.sent[0]!.body).body).toBe("Northside Roofing\nDana Lee");
  });

  it("with it on but the call unreadable, the plain body goes (never a retry that could leak)", async () => {
    const fake = new FakePush();
    await sendPush(fakeDb({ subs: [sub("on", true)], callError: true }).db, alert(), deps(fake));
    expect(JSON.parse(fake.sent[0]!.body).body).toBe("Northside Roofing");
  });
});

describe("what each answer means", () => {
  it("404 and 410 delete by endpoint; 400, 401, 403, 413, 429 and 5xx keep", async () => {
    for (const [status, drops] of [[404, true], [410, true], [400, false], [401, false], [403, false], [413, false], [429, false], [500, false], [503, false]] as const) {
      const fake = new FakePush();
      const s = sub(String(status));
      fake.faults.set(s.endpoint, status);
      const { db, deleted } = fakeDb({ subs: [s] });
      await sendPush(db, alert(), deps(fake));
      expect(deleted, String(status)).toEqual(drops ? [s.endpoint] : []);
    }
  });

  it("201 on one device and 429 on another finish sent, and both rows are kept", async () => {
    const fake = new FakePush();
    fake.faults.set(sub("b").endpoint, 429);
    const { db, deleted } = fakeDb({ subs: [sub("a"), sub("b")] });
    expect(await sendPush(db, alert(), deps(fake))).toEqual({ outcome: "sent", code: null });
    expect(deleted).toEqual([]);
  });

  it("429, 5xx and a network error with none sent are retryable, with a code that names the cause", async () => {
    for (const [fault, code] of [[429, "push_429"], [503, "push_503"], ["network", "push_network"]] as const) {
      const fake = new FakePush();
      fake.faults.set(sub("a").endpoint, fault);
      expect(await sendPush(fakeDb({ subs: [sub("a")] }).db, alert(), deps(fake))).toEqual({ outcome: "retryable", code });
    }
  });

  it("a device that never answers is dropped after 10 seconds, and the send is retryable push_timeout", async () => {
    vi.useFakeTimers();
    const fake = new FakePush();
    fake.faults.set(sub("a").endpoint, "hang");
    const p = sendPush(fakeDb({ subs: [sub("a")] }).db, alert(), deps(fake));
    await vi.advanceTimersByTimeAsync(10_000);
    expect(await p).toEqual({ outcome: "retryable", code: "push_timeout" });
  });

  it("only a refusal (400, 401, 403, 413) finishes rejected, with that code", async () => {
    for (const status of [400, 401, 403, 413]) {
      const fake = new FakePush();
      fake.faults.set(sub("a").endpoint, status);
      expect(await sendPush(fakeDb({ subs: [sub("a")] }).db, alert(), deps(fake))).toEqual({ outcome: "rejected", code: `push_${status}` });
    }
    // A mix of a refusal and a pressure answer is still retryable: the pressure may pass.
    const fake = new FakePush();
    fake.faults.set(sub("a").endpoint, 403);
    fake.faults.set(sub("b").endpoint, 429);
    expect((await sendPush(fakeDb({ subs: [sub("a"), sub("b")] }).db, alert(), deps(fake))).outcome).toBe("retryable");
  });

  it("no devices, or only dead ones, is skipped no_device", async () => {
    expect(await sendPush(fakeDb({ subs: [] }).db, alert(), deps(new FakePush()))).toEqual({ outcome: "skipped", code: "no_device" });
    const fake = new FakePush();
    fake.faults.set(sub("a").endpoint, 410);
    fake.faults.set(sub("b").endpoint, 404);
    expect(await sendPush(fakeDb({ subs: [sub("a"), sub("b")] }).db, alert(), deps(fake))).toEqual({ outcome: "skipped", code: "no_device" });
  });

  it("a failed device read is retryable lookup_failed and deletes nothing, and nothing is sent", async () => {
    const fake = new FakePush();
    const { db, deleted } = fakeDb({ subsError: true });
    expect(await sendPush(db, alert(), deps(fake))).toEqual({ outcome: "retryable", code: "lookup_failed" });
    expect(deleted).toEqual([]);
    expect(fake.sent).toHaveLength(0);
  });

  it("an error that holds the endpoint reaches no console and no column; only push_410 is kept", async () => {
    const spies = (["log", "warn", "error", "info", "debug"] as const).map((m) => vi.spyOn(console, m).mockImplementation(() => {}));
    const fake = new FakePush();
    fake.faults.set(sub("a").endpoint, 410);
    fake.faults.set(sub("b").endpoint, 429);
    const r = await sendPush(fakeDb({ subs: [sub("a"), sub("b")] }).db, alert(), deps(fake));
    expect(JSON.stringify(r)).not.toContain("fcm.googleapis");
    expect(r).toEqual({ outcome: "retryable", code: "push_429" });
    for (const s of spies) expect(s).not.toHaveBeenCalled();
    spies.forEach((s) => s.mockRestore());
  });
});

describe("the VAPID key", () => {
  it("the public key is derived from the private key and matches the generated pair", () => {
    expect(vapidPublicKey(pair.privateKey)).toBe(pair.publicKey);
    expect(vapidPublicKey(` ${pair.privateKey}\n`)).toBe(pair.publicKey);
  });

  it("a missing or malformed key, or a subject that is not https or is local, is not configured", () => {
    const base = "https://app.example.test";
    expect(vapidFrom(pair.privateKey, base)).toEqual({ publicKey: pair.publicKey, privateKey: pair.privateKey, subject: base });
    for (const key of [undefined, "", "not-a-key", pair.privateKey.slice(0, 20), `${pair.privateKey}AA`]) expect(vapidFrom(key, base), String(key)).toBeNull();
    for (const url of [undefined, "http://app.example.test", "https://localhost:3000", "https://app.localhost", "not a url"]) expect(vapidFrom(pair.privateKey, url), String(url)).toBeNull();
  });
});
