/**
 * S6-F5: a Google reconnect and a disconnect for the same person at the same moment. A session holds the person's live
 * connection row until both callers are queued behind it, so the order they get the row in is fixed (no clock decides).
 * The database already serializes the two on that row; what must hold is that oiee's grant is revoked at Google (which
 * kills the whole grant, including the reconnect's new tokens) only AFTER the database has taken the connection out.
 * When the reconnect saves after the disconnect's database step, its tokens may be ones Google killed with the revoke
 * (issued before it); the disconnect then finds the newer row and marks it error/auth_revoked. Tokens issued after the
 * revoke stay connected. The fake Google ends every refresh token issued before a revoke. Synthetic tenant, nothing leaves the machine.
 */
import { randomBytes, randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { disconnectConnection, storeConnection, type GoogleConfig } from "@/integrations/google/tokens";
import { pidOf, waitBlocked, waitLockWaiters } from "../support/concurrency";
import { createMemberSession, createTenant, deleteTenant, serviceClient, type SyntheticTenant } from "../support/local-db";
import { openOwnerSession } from "../support/owner-sql";

const db = serviceClient();
const config: GoogleConfig = { clientId: "client.example", clientSecret: "SYNTHETIC-client-secret", encryptionKey: randomBytes(32).toString("base64") };
let tenant: SyntheticTenant;
let owner: Awaited<ReturnType<typeof createMemberSession>>;

beforeAll(async () => {
  tenant = await createTenant(db, "connect-race");
  owner = await createMemberSession(db, tenant.tenantId, "owner");
});
afterAll(async () => {
  await deleteTenant(db, tenant.tenantId);
  await db.auth.admin.deleteUser(owner.userId);
});

async function person(): Promise<{ staffId: string; connectionId: string }> {
  const r = await owner.client.rpc("staff_save", { p_tenant_id: tenant.tenantId, p_staff_id: null, p_name: `Person ${randomUUID().slice(0, 4)}`, p_role_label: null, p_color: "blue", p_user_id: null });
  expect(r.error).toBeNull();
  const staffId = (r.data as { id: string }).id;
  const stored = await connect(staffId, "SYNTHETIC-refresh-old");
  return { staffId, connectionId: stored };
}

async function connect(staffId: string, refreshToken: string): Promise<string> {
  const r = await storeConnection(db, config, {
    tenantId: tenant.tenantId,
    staffId,
    providerCalendarId: `cal-${staffId}`,
    accountEmail: null,
    tokens: { accessToken: "SYNTHETIC-access", refreshToken, expiresAt: Date.now() + 3_600_000, scope: "s" },
  });
  if (!r.ok) throw new Error("store failed");
  return r.connectionId;
}

/** Runs the reconnect and the disconnect of one person with `first` queued first behind a held row; returns what each saw. */
async function overlap(first: "reconnect" | "disconnect", newIssuedBeforeRevoke = true) {
  const { staffId, connectionId } = await person();
  const statusAtRevoke: string[] = [];
  const dead = new Set<string>();
  const fetchImpl = (async (u: RequestInfo | URL, init?: RequestInit) => {
    const url = u instanceof Request ? u.url : String(u);
    if (url.includes("/revoke")) {
      const row = await db.from("calendar_connections").select("status").eq("id", connectionId).single();
      statusAtRevoke.push(String(row.data?.status));
      // The reconnect's save lands while the revoke is in flight (after the database step, before the lookup that follows it).
      for (let i = 0; i < 200; i += 1) {
        const newer = await db.from("calendar_connections").select("id").eq("staff_id", staffId).eq("status", "connected").neq("id", connectionId);
        if ((newer.data ?? []).length > 0) break;
        await new Promise((r) => setTimeout(r, 25));
      }
      if (newIssuedBeforeRevoke) dead.add("SYNTHETIC-refresh-new");
      return new Response(null, { status: 200 });
    }
    const body = init?.body !== undefined ? String(init.body) : u instanceof Request ? await u.clone().text() : "";
    if ([...dead].some((t) => body.includes(t))) return new Response(JSON.stringify({ error: "invalid_grant" }), { status: 400, headers: { "Content-Type": "application/json" } });
    return new Response(JSON.stringify({ access_token: "SYNTHETIC-access-2", expires_in: 3600, scope: "s", token_type: "Bearer" }), { status: 200, headers: { "Content-Type": "application/json" } });
  }) as typeof fetch;
  const hold = openOwnerSession();
  const probe = openOwnerSession();
  try {
    expect((await hold.send(`begin; select 1 from public.calendar_connections where id = '${connectionId}' for no key update;`)).error).toBeNull();
    const pid = await pidOf(hold);
    const reconnect = () => connect(staffId, "SYNTHETIC-refresh-new");
    const disconnect = () => disconnectConnection(db, config, tenant.tenantId, { id: connectionId }, { fetch: fetchImpl });
    const fns = { reconnect: "calendar_connection_save_service", disconnect: "calendar_connection_set_status_service" } as const;
    const start = (which: "reconnect" | "disconnect") => (which === "reconnect" ? reconnect() : disconnect());
    const second = first === "reconnect" ? "disconnect" : "reconnect";
    const a = start(first);
    expect(await waitBlocked(probe, pid, 1, 5000)).toBe(true); // the first caller is queued on the held row
    const b = start(second);
    expect(await waitLockWaiters(probe, [fns[second]], 1, 5000)).toBe(true); // and the second behind it
    await hold.send("rollback;");
    const [ra, rb] = await Promise.all([a, b]);
    const disconnected = first === "disconnect" ? (ra as boolean) : (rb as boolean);
    const rows = await db.from("calendar_connections").select("id, status, last_error_code").eq("tenant_id", tenant.tenantId).eq("staff_id", staffId);
    const tokens = await db.from("calendar_tokens").select("connection_id").eq("tenant_id", tenant.tenantId);
    const tokenOf = (id: string) => (tokens.data ?? []).some((t) => t.connection_id === id);
    return { connectionId, disconnected, statusAtRevoke, rows: rows.data ?? [], tokenOf };
  } finally {
    hold.close();
    probe.close();
  }
}

describe("a reconnect and a disconnect of one person at the same moment", () => {
  it("reconnect first: the disconnect finds its connection replaced, fails, and never revokes the grant the new connection uses", async () => {
    const o = await overlap("reconnect");
    expect(o.disconnected).toBe(false);
    expect(o.statusAtRevoke).toEqual([]); // revoking at Google would kill the new connection's tokens too
    const live = o.rows.filter((r) => r.status === "connected");
    expect(live).toHaveLength(1);
    expect(live[0]!.id).not.toBe(o.connectionId);
    expect(o.tokenOf(live[0]!.id as string)).toBe(true);
    expect(o.rows.find((r) => r.id === o.connectionId)?.status).toBe("replaced");
    expect(o.tokenOf(o.connectionId)).toBe(false);
  });

  it("disconnect first, the reconnect's tokens issued before the revoke: Google killed them, so the new row is marked error (auth_revoked), not connected", async () => {
    const o = await overlap("disconnect", true);
    expect(o.disconnected).toBe(true);
    expect(o.statusAtRevoke).toEqual(["revoked"]); // Google is asked only after the database says revoked
    expect(o.rows.find((r) => r.id === o.connectionId)?.status).toBe("revoked");
    expect(o.tokenOf(o.connectionId)).toBe(false);
    const newer = o.rows.filter((r) => r.id !== o.connectionId);
    expect(newer).toHaveLength(1);
    expect(newer[0]).toMatchObject({ status: "error", last_error_code: "auth_revoked" });
  });

  it("disconnect first, the reconnect's tokens issued after the revoke: the grant is live, the new row stays connected", async () => {
    const o = await overlap("disconnect", false);
    expect(o.disconnected).toBe(true);
    expect(o.statusAtRevoke).toEqual(["revoked"]);
    const newer = o.rows.filter((r) => r.id !== o.connectionId);
    expect(newer).toHaveLength(1);
    expect(newer[0]).toMatchObject({ status: "connected" });
    expect(o.tokenOf(newer[0]!.id as string)).toBe(true);
  });
});
