/**
 * Q190: a write already running while tenant_empty_service empties a closed business cannot undo it. Two database sessions
 * really wait for each other. Synthetic businesses; every check is about this file's own ids (L-008).
 */
import { randomUUID } from "node:crypto";
import { describe, expect, it } from "vitest";
import { pidOf, waitBlocked } from "../support/concurrency";
import { createTenant, serviceClient } from "../support/local-db";
import { openOwnerSession } from "../support/owner-sql";

const db = serviceClient();

// Not deleted afterwards: an emptied business keeps its audit row, which is append-only.
async function closedBusiness() {
  const tenant = await createTenant(db, "q190-race");
  const conv = `conv_${randomUUID()}`;
  const call = { tenant_id: tenant.tenantId, agent_id: tenant.agentId, provider_conversation_id: conv, status: "completed", summary: "Synthetic" };
  expect((await db.from("calls").insert(call)).error).toBeNull();
  expect((await db.from("tenants").update({ status: "suspended" }).eq("id", tenant.tenantId)).error).toBeNull();
  return { ...tenant, conv };
}

describe("tenant_empty_service against a write that is already running", () => {
  it("a late snapshot that waited for the run writes nothing after it", async () => {
    const b = await closedBusiness();
    const holder = openOwnerSession();
    const probe = openOwnerSession();
    try {
      const began = await holder.send(`begin; select public.tenant_empty_service('${b.tenantId}', true) ->> 'ran';`);
      expect(began.error).toBeNull();
      expect(began.text).toContain("true");
      const pid = await pidOf(holder);
      const late = Promise.resolve(
        db.rpc("apply_call_snapshot", {
          p_tenant_id: b.tenantId, p_agent_id: b.agentId, p_provider_conversation_id: b.conv,
          p_call: { status: "completed", summary: "Synthetic late summary" },
          p_turns: [{ seq: 1, speaker: "caller", text: "late words" }], p_full: true, p_event_at: new Date().toISOString(),
        }),
      );
      expect(await waitBlocked(probe, pid, 1, 5000)).toBe(true); // it really queued behind the run
      expect((await holder.send("commit;")).error).toBeNull();
      const answer = await late;
      expect(answer.error).toBeNull();
      expect(answer.data).toBeNull();
      expect((await db.from("calls").select("id").eq("tenant_id", b.tenantId)).data).toEqual([]);
    } finally {
      holder.close();
      probe.close();
    }
  }, 60_000);

  it("an event of an unknown conversation that arrives while the run waits stops it, and nothing is changed", async () => {
    const b = await closedBusiness();
    const key = `conversation.ended:conv_${randomUUID()}`;
    const holder = openOwnerSession();
    const runner = openOwnerSession();
    const probe = openOwnerSession();
    try {
      expect((await holder.send(`begin; select id from public.tenants where id = '${b.tenantId}' for update;`)).error).toBeNull();
      const pid = await pidOf(holder);
      const run = runner.send(`select public.tenant_empty_service('${b.tenantId}', true);`);
      expect(await waitBlocked(probe, pid, 1, 5000)).toBe(true); // the run has its conversation locks and waits for the business
      const event = {
        provider: "phonic", dedupe_key: key, event_type: "conversation.ended",
        payload: { data: { conversation: { agent: { id: b.providerAgentId } } } },
      };
      expect((await db.from("webhook_inbox").insert(event)).error).toBeNull();
      expect((await holder.send("commit;")).error).toBeNull();
      expect((await run).error).toContain("40001");
      expect((await db.from("calls").select("summary").eq("tenant_id", b.tenantId)).data).toEqual([{ summary: "Synthetic" }]);
      expect((await db.from("webhook_inbox").select("state").eq("dedupe_key", key)).data).toEqual([{ state: "pending" }]);
    } finally {
      holder.close();
      runner.close();
      probe.close();
      await db.from("webhook_inbox").delete().eq("dedupe_key", key);
    }
  }, 60_000);
});
