/**
 * S7 B3 integration: the real path from a dead event to a tenant's Delayed status, on the LOCAL Supabase stack.
 * A mapped event dies for good in the worker (no hand-written tenant_id), the refresh runs twice, and only that
 * tenant reads Delayed. Synthetic data only. (ADR-005, decision "Status")
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { ingestPhonicWebhook } from "@/modules/calls/ingest";
import { processInboxBatch } from "@/modules/calls/process";
import { conversationId, endedPayload, signedHeaders } from "../support/phonic-fixtures";
import { createMemberSession, createTenant, deleteTenant, serviceClient, type SyntheticTenant } from "../support/local-db";

const db = serviceClient();
const secret = process.env.PHONIC_WEBHOOK_SECRET!;
let alpha: SyntheticTenant;
let bravo: SyntheticTenant;

beforeAll(async () => {
  alpha = await createTenant(db, "ops-alpha");
  bravo = await createTenant(db, "ops-bravo");
});

afterAll(async () => {
  await deleteTenant(db, alpha.tenantId);
  await deleteTenant(db, bravo.tenantId);
});

async function drain() {
  for (let i = 0; i < 10; i += 1) {
    const r = await processInboxBatch({ batch: 50 }, db);
    if (r.claimed === 0) return;
  }
}

describe("ops status from a dead event", () => {
  it("a mapped event that dies permanently delays that tenant only, after two evaluations", async () => {
    const conv = conversationId();
    const payload = endedPayload({ conversationId: conv, agentId: alpha.providerAgentId, projectId: alpha.providerProjectId });
    // The agent is mapped, so the tenant resolves; an end before the start is rejected by the database for good (23514).
    const c = payload.data.conversation;
    c.ended_at = new Date(Date.parse(c.started_at) - 10_000).toISOString();
    const body = JSON.stringify(payload);
    const res = await ingestPhonicWebhook(body, signedHeaders(body, secret));
    expect(res.status).toBe(200);
    await drain();

    const { data: dead } = await db.from("webhook_inbox").select("state, tenant_id").eq("provider", "phonic").like("dedupe_key", `%${conv}%`);
    expect(dead).toEqual([{ state: "dead", tenant_id: alpha.tenantId }]);

    const a = await createMemberSession(db, alpha.tenantId, "owner");
    const b = await createMemberSession(db, bravo.tenantId, "owner");
    const read = async (client: typeof a.client, tenantId: string) => {
      const { data, error } = await client.rpc("ops_tenant_status", { p_tenant_id: tenantId });
      expect(error).toBeNull();
      return (Array.isArray(data) ? data[0] : data) as { delayed: boolean; since: string | null };
    };

    // One evaluation is not enough.
    expect((await db.rpc("ops_status_refresh_service")).error).toBeNull();
    const tenantRow = async () => {
      const { data } = await db.from("ops_status").select("delayed").eq("scope", `tenant:${alpha.tenantId}`).maybeSingle();
      return data;
    };
    // Asserted on the tenant's own snapshot row: the status RPC also folds in the global row, which other tests may set.
    expect((await tenantRow())?.delayed).toBe(false);

    expect((await db.rpc("ops_status_refresh_service")).error).toBeNull();
    expect((await tenantRow())?.delayed).toBe(true);
    const own = await read(a.client, alpha.tenantId);
    expect(own.delayed).toBe(true);
    expect(own.since).not.toBeNull();

    // The other business is untouched, unless the whole queue is late (other tests share this database).
    const { data: global } = await db.from("ops_status").select("delayed").eq("scope", "global").maybeSingle();
    expect((await read(b.client, bravo.tenantId)).delayed).toBe(global?.delayed === true);
    const { data: bravoRow } = await db.from("ops_status").select("scope").eq("tenant_id", bravo.tenantId);
    expect(bravoRow).toEqual([]);

    // A member cannot read the other business.
    const cross = await b.client.rpc("ops_tenant_status", { p_tenant_id: alpha.tenantId });
    expect(cross.error).not.toBeNull();
  });

  it("[X] a dead event no business could be found for raises one platform alert, with ids and a code only (Q59)", async () => {
    const conv = conversationId();
    // An agent nobody mapped: the worker cannot learn a business, so the row dies with no tenant.
    const body = JSON.stringify(endedPayload({ conversationId: conv, agentId: `agent_unmapped_${conv.slice(-8)}`, projectId: alpha.providerProjectId }));
    expect((await ingestPhonicWebhook(body, signedHeaders(body, secret))).status).toBe(200);
    await drain();
    const { data: rows } = await db.from("webhook_inbox").select("id, state, tenant_id, last_error").eq("provider", "phonic").like("dedupe_key", `%${conv}%`);
    expect(rows).toHaveLength(1);
    expect(rows![0]).toMatchObject({ state: "dead", tenant_id: null, last_error: "unmapped_agent" });
    const id = rows![0]!.id as number;
    // A dead Stripe row has its own alert (stripe_inbox_dead), so this one is not raised twice for it.
    const stripeKey = `evt_q59_${conv.slice(-8)}`;
    const { data: stripe } = await db.from("webhook_inbox").insert({ provider: "stripe", dedupe_key: stripeKey, delivery_id: stripeKey, event_type: "invoice.paid", payload: { scrubbed: true }, state: "dead" }).select("id").single();

    for (let i = 0; i < 3; i += 1) expect((await db.rpc("ops_status_refresh_service")).error).toBeNull();

    const keys = [`inbox_dead:phonic:${id}`, `inbox_dead:stripe:${stripe!.id}`];
    const { data: alerts } = await db.from("billing_alerts").select("kind, tenant_id, dedupe_key, result, delivered_at").in("dedupe_key", keys);
    expect(alerts).toEqual([{ kind: "billing_attention", tenant_id: null, dedupe_key: keys[0], result: "unmapped_agent", delivered_at: null }]);
    await db.from("billing_alerts").delete().in("dedupe_key", keys);
    await db.from("webhook_inbox").delete().in("id", [id, stripe!.id as number]);
  });
});
