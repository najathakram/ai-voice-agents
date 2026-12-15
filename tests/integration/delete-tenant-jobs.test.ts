/**
 * deleteTenant (the helper every integration file ends with) also removes the queued jobs of the business it removes. The
 * copy job carries the tenant only in its payload, so nothing cascades; a tenant that keeps its audit rows is not deleted at
 * all, and its jobs used to stay in the shared queue and crowd out recording-copy.test.ts (it claims one job at a time).
 */
import { randomUUID } from "node:crypto";
import { describe, expect, it } from "vitest";
import { createTenant, deleteTenant, serviceClient } from "../support/local-db";

const db = serviceClient();

describe("deleteTenant", () => {
  it("removes the queued copy jobs of that business and none of another's", async () => {
    const mine = await createTenant(db, "jobs-a");
    const other = await createTenant(db, "jobs-b");
    const job = async (tenantId: string, key: string) => {
      const { error } = await db.rpc("inbox_enqueue_if_absent", {
        p_provider: "phonic", p_dedupe_key: `recording.copy:${key}`, p_delivery_id: null, p_event_type: "recording.copy",
        p_payload: { tenant_id: tenantId, call_id: randomUUID(), conversation_id: key }, p_lane: "job",
      });
      if (error) throw error;
    };
    const key = `conv_${randomUUID()}`;
    const keyOther = `conv_${randomUUID()}`;
    await job(mine.tenantId, key);
    await job(other.tenantId, keyOther);
    await deleteTenant(db, mine.tenantId);
    const left = async (k: string) => (await db.from("webhook_inbox").select("id").eq("dedupe_key", `recording.copy:${k}`)).data ?? [];
    expect(await left(key)).toEqual([]);
    expect(await left(keyOther)).toHaveLength(1);
    await deleteTenant(db, other.tenantId);
    expect(await left(keyOther)).toEqual([]);
  });
});
