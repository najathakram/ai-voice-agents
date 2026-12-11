/**
 * Scheduling fix brief 2, what survives round 3: J3 (unavailability is recorded and cleared, "dead" needs 30 minutes AND
 * three attempts), the reconnect rules (J5, the part about connections), H10 (tokens bound to the connection id) and the
 * business-hours table check. The booking, move, cancel, timeout and re-attach tests of this file moved to
 * scheduling-ledger.test.ts or were deleted with the behaviour they tested (revert, recheck, re-attach by the job).
 */
import { describe, expect, it, vi } from "vitest";
import { randomBytes } from "node:crypto";
import { googleResolver } from "@/modules/scheduling/resolver";
import { confirmVisit } from "@/modules/scheduling/book";
import { createTokenSource, type GoogleConfig } from "@/integrations/google/tokens";
import { FakeCalendar } from "../support/fake-calendar";
import { ownerSql } from "../support/owner-sql";
import { booked, db, defineWorld, hold } from "../support/scheduling-world";

const w = defineWorld("sched-fx2", { firstDay: 5 });
const a = {
  get tenantId() {
    return w.tenantId;
  },
};
const { slot, nextDay } = w;
const availability = (id: string) => w.availability(id);
const makeDead = (id: string, attempts = 3) => w.makeDead(id, attempts);
const makeEnv = () => w.makeEnv();

describe("J3: unavailability is recorded for every reason, cleared by a success, and 'dead' needs 30 minutes AND three attempts", () => {
  const env = makeEnv();
  const config: GoogleConfig = { clientId: "client.example", clientSecret: "SYNTHETIC-client-secret", encryptionKey: randomBytes(32).toString("base64") };

  it("missing configuration is a reason too: the resolver records it, once per attempt, and the clock starts at the first", async () => {
    const s = await env.newStaff(true);
    const conn = env.connIds.get(s)!;
    const resolver = googleResolver(db, null); // Google is not set up here
    expect(await resolver.forStaff(a.tenantId, s)).toEqual({ kind: "unavailable", connectionId: conn });
    const first = await availability(conn);
    expect(first.unavailable_since).not.toBeNull();
    expect(first.unavailable_count).toBe(1);
    expect(await resolver.forConnection(a.tenantId, conn)).toEqual({ kind: "unavailable", connectionId: conn });
    const second = await availability(conn);
    expect(second.unavailable_count).toBe(2);
    expect(second.unavailable_since).toBe(first.unavailable_since); // continuous: the clock is not restarted
  });

  it("a connection in `error` and an unreadable id are recorded as well", async () => {
    const s = await env.newStaff(true);
    const conn = env.connIds.get(s)!;
    await db.rpc("calendar_connection_set_status_service", { p_tenant_id: a.tenantId, p_connection_id: conn, p_status: "error", p_error_code: "refresh_failed" });
    expect(await googleResolver(db, config).forConnection(a.tenantId, conn)).toEqual({ kind: "unavailable", connectionId: conn });
    expect((await availability(conn)).unavailable_count).toBe(1);
  });

  it("every successful provider call clears it: one passing error never marks a working connection dead", async () => {
    const s = await env.newStaff(true);
    const conn = env.connIds.get(s)!;
    const fake = new FakeCalendar();
    const resolver = googleResolver(db, config, { provider: () => fake });
    await makeDead(conn, 2); // unreachable for 31 minutes, two failed attempts
    const lookup = await resolver.forStaff(a.tenantId, s);
    expect(lookup.kind).toBe("ready");
    if (lookup.kind !== "ready") return;
    expect((await availability(conn)).unavailable_since).not.toBeNull();
    const busy = await lookup.handle.provider.freeBusy(lookup.handle.calendarId, { from: slot(), to: slot(18) }, "UTC");
    expect(busy.kind).toBe("ok");
    expect(await availability(conn)).toMatchObject({ unavailable_since: null, unavailable_count: 0 });
  });

  it("a refresh the token endpoint refuses is a failed attempt every time (not once per ten minutes)", async () => {
    const s = await env.newStaff(true);
    const conn = env.connIds.get(s)!;
    // A real token row so the refresh path runs: encrypted under this connection.
    const { storeConnection } = await import("@/integrations/google/tokens");
    const stored = await storeConnection(db, config, {
      tenantId: a.tenantId,
      staffId: s,
      providerCalendarId: `cal-${s}`,
      accountEmail: null,
      tokens: { accessToken: "SYNTHETIC-access", refreshToken: "SYNTHETIC-refresh", expiresAt: Date.now() - 10_000, scope: "s" },
    });
    if (!stored.ok) throw new Error("store failed");
    const f = vi.fn(async () => new Response(JSON.stringify({ error: "invalid_grant" }), { status: 400, headers: { "Content-Type": "application/json" } }));
    const src = createTokenSource(db, config, a.tenantId, { id: stored.connectionId }, { fetch: f as unknown as typeof fetch });
    expect(await src.get()).toEqual({ ok: false, kind: "unavailable" });
    expect(await src.get()).toEqual({ ok: false, kind: "unavailable" });
    expect((await availability(stored.connectionId)).unavailable_count).toBe(2);
    expect(conn).toBeTruthy();
  });

  it("dead needs BOTH 30 minutes and three failed attempts (guard: the dead rule that sends a waiting booking to a person)", async () => {
    const s = await env.newStaff(true);
    const conn = env.connIds.get(s)!;
    const h = await hold(w, env, s, slot(15));
    env.fr.setUnavailable(conn, true);
    expect(await confirmVisit(env.deps(), a.tenantId, h.id)).toMatchObject({ ok: false, status: "pending_external" });
    const status = async () => (await w.row(h.id)).status;
    // 31 minutes but only two attempts: not dead, the booking keeps waiting.
    await makeDead(conn, 2);
    await env.job();
    expect(await status()).toBe("pending_external");
    // Three attempts but only a minute: not dead either.
    await db.from("calendar_connections").update({ unavailable_since: new Date(Date.now() - 60_000).toISOString(), unavailable_count: 5 }).eq("id", conn);
    await env.job();
    expect(await status()).toBe("pending_external");
    // Both: dead, the booking goes to a person.
    await makeDead(conn, 3);
    await env.job();
    expect(await status()).toBe("reconciliation_required");
    nextDay();
  });
});

describe("J5: reconnecting creates a new connection; the visit follows it and the event is found by its id", () => {
  const env = makeEnv();
  it("every reconnect makes a new row; the old one is replaced, its tokens are gone, the visit follows the new connection, and an event without our stamp is adopted (1 event, stamp added, no second event)", async () => {
    const s = await env.newStaff(true);
    const old = env.connIds.get(s)!;
    const id = await booked(w, env, s, slot(15));
    // An event made by an older version of us carries no stamp.
    const cal = env.calOf(s);
    const ev = env.fake.event(cal, w.eventId(id, 0))!;
    delete ev.tenant;
    delete ev.version;
    const fresh = await env.connect(s);
    expect(fresh).not.toBe(old);
    expect((await availability(old)).status).toBe("replaced");
    expect((await availability(fresh)).status).toBe("connected");
    expect((await w.sync(id)).connectionId).toBe(fresh); // the visit follows the person's new connection (audited)
    const tokens = await db.from("calendar_tokens").select("connection_id").eq("connection_id", old);
    expect(tokens.data).toEqual([]);
    // One live connection per person, and an id is never reused.
    const again = await db.rpc("calendar_connection_save_service", {
      p_tenant_id: a.tenantId, p_staff_id: s, p_connection_id: old, p_provider_calendar_id: "x", p_account_email: null,
      p_ciphertext: "x", p_iv: "x", p_auth_tag: "x", p_expires_at: new Date(Date.now() + 3600_000).toISOString(),
    });
    expect(again.data).toMatchObject({ error: "invalid" });
    expect((await availability(old)).status).toBe("replaced");
    await w.minutes(env, 3);
    const mine = env.fake.eventsWithPrefix(w.eventId(id, 0).slice(0, 32));
    expect(mine).toHaveLength(1);
    expect(mine[0]!.event.id).toBe(w.eventId(id, 0));
    expect(mine[0]!.event.tenant).toBe(a.tenantId); // the stamp was added by one patch
    expect((await w.sync(id)).gen).toBe(0);
    nextDay();
  }, 60_000);
});

describe("H10: a reconnect encrypts the new tokens for the NEW connection id", () => {
  const config: GoogleConfig = { clientId: "client.example", clientSecret: "SYNTHETIC-client-secret", encryptionKey: randomBytes(32).toString("base64") };
  const tokens = (access: string) => ({ accessToken: access, refreshToken: `${access}-refresh`, expiresAt: Date.now() + 3600_000, scope: "s" });

  it("the second connect gets its own id; its tokens read under that id and the first connection's tokens are gone", async () => {
    const { storeConnection } = await import("@/integrations/google/tokens");
    const env = makeEnv();
    const s = await env.newStaff(false);
    const input = { tenantId: a.tenantId, staffId: s, providerCalendarId: `cal-${s}`, accountEmail: null };
    const first = await storeConnection(db, config, { ...input, tokens: tokens("SYNTHETIC-first") });
    const second = await storeConnection(db, config, { ...input, tokens: tokens("SYNTHETIC-second") });
    if (!first.ok || !second.ok) throw new Error("store failed");
    expect(second.connectionId).not.toBe(first.connectionId);
    expect(await createTokenSource(db, config, a.tenantId, { id: second.connectionId }).get()).toEqual({ ok: true, accessToken: "SYNTHETIC-second" });
    // The replaced connection has no tokens any more and cannot be read.
    expect((await db.from("calendar_tokens").select("connection_id").eq("connection_id", first.connectionId)).data).toEqual([]);
    expect(await createTokenSource(db, config, a.tenantId, { id: first.connectionId }).get()).toMatchObject({ ok: false });
  });
});

describe("H11: the business_hours table refuses bad hours whoever writes them", () => {
  function refused(sql: string): string {
    try {
      ownerSql(sql);
    } catch (e) {
      return String((e as { stderr?: unknown }).stderr ?? e);
    }
    return "";
  }
  const insert = (opens: string, closes: string, weekday = 0) =>
    `update public.business_hours set opens = '${opens}', closes = '${closes}' where tenant_id = '${a.tenantId}' and weekday = ${weekday}`;

  it("closing after 23:59 is refused by the table check (the function and the application are not in the way)", () => {
    expect(refused(insert("09:00", "23:59:30"))).toMatch(/violates check constraint/);
    expect(refused(insert("09:00", "24:00"))).toMatch(/violates check constraint/);
  });

  it("closing at or before opening (an overnight day) is refused by the table check", () => {
    expect(refused(insert("22:00", "02:00"))).toMatch(/violates check constraint/);
    expect(refused(insert("09:00", "09:00"))).toMatch(/violates check constraint/);
  });

  it("good hours go in, up to 23:59", () => {
    const was = ownerSql(`select opens || '|' || closes from public.business_hours where tenant_id = '${a.tenantId}' and weekday = 6`).split("|");
    expect(refused(insert("09:00", "23:59", 6))).toBe("");
    expect(refused(insert(was[0]!, was[1]!, 6))).toBe("");
  });
});
