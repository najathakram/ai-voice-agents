/** supabase/demo/seed-demo.sql: loads like the staging run (as the owner), is idempotent (also after an audit row), and touches only demo-roofing. Synthetic rows only. */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { needsOwner } from "@/modules/calls/triage";
import { createTenant, deleteTenant, serviceClient, type SyntheticTenant } from "../support/local-db";
import { ownerSql } from "../support/owner-sql";

const db = serviceClient();
const DEMO = "d3a00000-0000-4000-8000-000000000001";
const file = readFileSync("supabase/demo/seed-demo.sql", "utf8");
let bystander: SyntheticTenant;
let userId = "";
let email = "";

const count = (table: string, tenant = DEMO) => db.from(table).select("*", { count: "exact", head: true }).eq("tenant_id", tenant).then((r) => r.count);

beforeAll(async () => {
  bystander = await createTenant(db, "demo-seed-bystander");
  await db.from("calls").insert({ tenant_id: bystander.tenantId, agent_id: bystander.agentId, provider_conversation_id: `by-${randomUUID()}` });
  email = `demo-seed-${randomUUID().slice(0, 8)}@synthetic.test`;
  const { data, error } = await db.auth.admin.createUser({ email, email_confirm: true });
  if (error) throw error;
  userId = data.user.id;
});

afterAll(async () => {
  // The demo tenant stays: its audit row is append-only and refuses the cascade. The next run reuses the same fixed id.
  await deleteTenant(db, bystander.tenantId);
  if (userId) await db.auth.admin.deleteUser(userId);
});

describe("seed-demo.sql", () => {
  it("fails loudly while the placeholder email is unchanged", () => {
    expect(() => ownerSql(file)).toThrow();
  });

  it("is idempotent and leaves every other business alone", async () => {
    const before = await Promise.all([count("calls", bystander.tenantId), count("contacts", bystander.tenantId)]);
    const sql = file.replace("REPLACE_WITH_OWNER_EMAIL", email);
    ownerSql(sql);
    const audits = await count("audit_log");
    // A walk leaves append-only rows behind (audit_log refuses deletes); the second run must keep them and still succeed.
    ownerSql(`insert into public.audit_log (tenant_id, actor_kind, action, resource_type) values ('${DEMO}', 'service', 'demo.walk', 'tenant')`);
    ownerSql(sql);
    // + the walk's row, + one "confirmed" row for each of the two receptionist visits the second run made again (the old ones stay).
    expect(await count("audit_log")).toBe((audits ?? 0) + 1 + 2);
    expect(await Promise.all([count("calls", bystander.tenantId), count("contacts", bystander.tenantId)])).toEqual(before);

    expect(await Promise.all(["calls", "transcript_turns", "contacts", "leads", "appointments", "pricing_rules", "knowledge_versions", "notification_deliveries"].map((t) => count(t)))).toEqual([12, 60, 8, 5, 6, 4, 1, 0]);
    const { data: tenant } = await db.from("tenants").select("slug, status").eq("id", DEMO).single();
    expect(tenant).toEqual({ slug: "demo-roofing", status: "active" });
    const { data: member } = await db.from("memberships").select("role").eq("tenant_id", DEMO).eq("user_id", userId).single();
    expect(member?.role).toBe("owner");
    // The Calls strip counts a receptionist visit only with its audit row: the two Booked calls show two visits (Q86).
    const week = await db.rpc("visits_booked", { p_tenant_id: DEMO, p_from: new Date(Date.now() - 7 * 86_400_000).toISOString(), p_to: new Date(Date.now() + 60_000).toISOString() });
    expect(week.data).toBe(2);
    const { count: confirmed } = await db.from("appointments").select("*", { count: "exact", head: true }).eq("tenant_id", DEMO).eq("status", "confirmed").gt("starts_at", new Date().toISOString());
    expect(confirmed).toBe(3);
    const { count: recordings } = await db.from("calls").select("*", { count: "exact", head: true }).eq("tenant_id", DEMO).not("audio_object_key", "is", null);
    expect(recordings).toBe(0);

    // No raw {V1}-style date token reaches a screen.
    for (const [table, column] of [["calls", "summary"], ["transcript_turns", "text"]] as const) {
      const { count: raw, error } = await db.from(table).select("*", { count: "exact", head: true }).eq("tenant_id", DEMO).like(column, "%{%");
      expect({ table, raw, error }).toEqual({ table, raw: 0, error: null });
    }

    const { data: calls } = await db.from("calls").select("status, disposition, follow_up_status, urgency, sort_at").eq("tenant_id", DEMO);
    const open = (calls ?? []).filter((c) => needsOwner({ status: c.status, disposition: c.disposition, followUpStatus: c.follow_up_status, urgency: c.urgency, sortAt: c.sort_at }));
    expect(open).toHaveLength(4); // Today has work: callback, lead, booking pending, transfer check
  });

  it("refuses to run while the demo agent is connected, unless the flag at the top of the file is set (P51)", async () => {
    const sql = file.replace("REPLACE_WITH_OWNER_EMAIL", email);
    ownerSql(sql); // a clean draft state first
    await db.from("agents").update({ status: "active" }).eq("tenant_id", DEMO);
    expect(() => ownerSql(sql)).toThrow(/demo agent is connected/);
    expect((await db.from("agents").select("status").eq("tenant_id", DEMO)).data).toEqual([{ status: "active" }]); // nothing was reset
    expect(file).toContain("v_reset_active_agent constant boolean := false;");
    ownerSql(sql.replace("v_reset_active_agent constant boolean := false;", "v_reset_active_agent constant boolean := true;"));
    expect((await db.from("agents").select("status").eq("tenant_id", DEMO)).data).toEqual([{ status: "draft" }]);
  }, 120_000); // two full seed runs
});
