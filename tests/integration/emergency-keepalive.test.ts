/**
 * Q50 review: the emergency tool's whole pipeline is registered to outlive the response at the start of the request, so a
 * slow record read cannot lose the intent and the alert after the caller has heard the safety line. `after` is replaced by a
 * recorder (a test is outside a request); the slow read is a delayed RPC. Synthetic data only.
 */
import { createHash, randomBytes } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { FIXED_LINES } from "@/modules/receptionist/fixed-lines";
import { SERVICE_RPC } from "@/modules/receptionist/types";
import { conversationId } from "../support/phonic-fixtures";
import { createTenant, deleteTenant, serviceClient, type SyntheticTenant } from "../support/local-db";

const hooks = vi.hoisted(() => ({ afterFns: [] as Array<() => Promise<void>>, delayMs: 0 }));
vi.mock("next/server", async (original) => ({ ...(await original<typeof import("next/server")>()), after: (fn: () => Promise<void>) => void hooks.afterFns.push(fn) }));
vi.mock("@/server/supabase-admin", async (original) => {
  const real = await original<typeof import("@/server/supabase-admin")>();
  return {
    ...real,
    createServiceClient: () =>
      new Proxy(real.createServiceClient(), {
        get(target, prop, receiver) {
          if (prop !== "rpc") return Reflect.get(target, prop, receiver);
          return async (fn: string, args?: Record<string, unknown>) => {
            if (fn === "tool_call_begin_service" && hooks.delayMs > 0) await new Promise((r) => setTimeout(r, hooks.delayMs));
            return target.rpc(fn, args);
          };
        },
      }),
  };
});

const { POST: emergency } = await import("@/app/api/tools/emergency/route");
const db = serviceClient();
let tenant: SyntheticTenant;
let secret: string;
let ownerId: string;

beforeAll(async () => {
  tenant = await createTenant(db, "keepalive");
  const { data, error } = await db.auth.admin.createUser({ email: `keepalive-${Date.now()}@synthetic.test`, password: `Syn-${randomBytes(9).toString("base64url")}9a`, email_confirm: true });
  if (error) throw error;
  ownerId = data.user.id;
  await db.from("memberships").insert({ tenant_id: tenant.tenantId, user_id: ownerId, role: "owner" });
  secret = randomBytes(24).toString("base64url");
  const rotated = await db.rpc(SERVICE_RPC.toolCredentialRotate, { p_tenant_id: tenant.tenantId, p_agent_id: tenant.agentId, p_secret_hash: createHash("sha256").update(secret).digest("hex"), p_actor: ownerId });
  if (rotated.error) throw rotated.error;
});
afterAll(async () => {
  await deleteTenant(db, tenant.tenantId);
  await db.auth.admin.deleteUser(ownerId);
});

describe("the emergency pipeline outlives a slow request", () => {
  it("the line is spoken at the budget, the pipeline is already registered, and the intent and the alert are recorded when it finishes", async () => {
    const conv = conversationId();
    hooks.delayMs = 6_000; // past the 4.5 s budget
    const res = await emergency(
      new Request("http://localhost/api/tools/emergency", {
        method: "POST",
        headers: { "content-type": "application/json", authorization: `Bearer ${tenant.agentId}.${secret}` },
        body: JSON.stringify({ kind: "gas", lang: "en", call_info: { conversation_id: conv, from_phone_number: "+15550100081" } }),
      }),
    );
    hooks.delayMs = 0;
    expect(await res.json()).toMatchObject({ status: "ok", say: FIXED_LINES.safety_gas.en });
    expect(hooks.afterFns.length).toBeGreaterThan(0); // registered before the slow read ended, not after
    const intents = async () => (await db.from("conversation_intents").select("id").eq("tenant_id", tenant.tenantId).eq("provider_conversation_id", conv).eq("kind", "urgent")).data ?? [];
    // What the platform does after the response: let every registered job finish (a job may register another).
    for (let done = 0; done < hooks.afterFns.length; done += 1) await hooks.afterFns[done]!();
    expect(await intents()).toHaveLength(1);
    const events = (await db.from("notification_events").select("id").eq("tenant_id", tenant.tenantId).eq("kind", "urgent_call").eq("provider_conversation_id", conv)).data ?? [];
    expect(events).toHaveLength(1);
  }, 30_000);
});
