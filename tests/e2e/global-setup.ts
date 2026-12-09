/**
 * E2E world (SYNTHETIC): two tenants with mapped agents and owner users, plus calls delivered
 * through the REAL HTTP webhook route with valid Svix signatures, processed by the REAL
 * bearer-protected job route. Credentials are random per run and written only under the
 * ignored local-data/ directory.
 */
import { mkdirSync, writeFileSync } from "node:fs";
import { createMemberSessionCreds, createTenant, serviceClient } from "./world";
import { conversationId, endedPayload, signedHeaders, transferredPayload } from "../support/phonic-fixtures";

export default async function globalSetup() {
  process.loadEnvFile(".env.local");
  const base = `http://localhost:${process.env.E2E_PORT ?? 3100}`;
  const db = serviceClient();
  const alpha = await createTenant(db, "alpha");
  const bravo = await createTenant(db, "bravo");
  const ownerA = await createMemberSessionCreds(db, alpha.tenantId, "owner");
  const ownerB = await createMemberSessionCreds(db, bravo.tenantId, "owner");
  const secret = process.env.PHONIC_WEBHOOK_SECRET!;

  const events: unknown[] = [];
  const aCalls: string[] = [];
  for (let i = 0; i < 3; i += 1) {
    const conv = conversationId();
    aCalls.push(conv);
    events.push(endedPayload({ conversationId: conv, agentId: alpha.providerAgentId, projectId: alpha.providerProjectId, from: `+1555010010${i}` }));
  }
  // Today queue rows: one mutable call per Playwright project (never shared with aCalls), plus two
  // read-only calls: a booked one (handled, found by number) and one with a withheld caller.
  const todayCalls: string[] = [];
  for (let i = 0; i < 2; i += 1) {
    const conv = conversationId();
    todayCalls.push(conv);
    events.push(endedPayload({ conversationId: conv, agentId: alpha.providerAgentId, projectId: alpha.providerProjectId, from: `+1555010030${i + 1}` }));
  }
  const bookedConv = conversationId();
  events.push(endedPayload({ conversationId: bookedConv, agentId: alpha.providerAgentId, projectId: alpha.providerProjectId, from: "+15550100222" }));
  const withheldConv = conversationId();
  events.push(endedPayload({ conversationId: withheldConv, agentId: alpha.providerAgentId, projectId: alpha.providerProjectId, from: "+15550100223" }));

  const transferred = conversationId();
  events.push(transferredPayload({ conversationId: transferred, agentId: alpha.providerAgentId, projectId: alpha.providerProjectId }));
  events.push(endedPayload({ conversationId: transferred, agentId: alpha.providerAgentId, projectId: alpha.providerProjectId, from: "+15550100199" }));
  events.push(endedPayload({ conversationId: conversationId(), agentId: bravo.providerAgentId, projectId: bravo.providerProjectId, from: "+15550100777" }));

  for (const event of events) {
    const body = JSON.stringify(event);
    const res = await fetch(`${base}/api/webhooks/phonic`, { method: "POST", body, headers: signedHeaders(body, secret) });
    if (res.status !== 200) throw new Error(`webhook route returned ${res.status}`);
  }
  for (let i = 0; i < 5; i += 1) {
    const res = await fetch(`${base}/api/jobs/process-inbox`, { method: "POST", headers: { authorization: `Bearer ${process.env.JOB_RUNNER_SECRET}` } });
    if (res.status !== 200) throw new Error(`job route returned ${res.status}`);
    const r = (await res.json()) as { claimed: number };
    if (r.claimed === 0) break;
  }

  const { data: rows } = await db.from("calls").select("id, provider_conversation_id").in("provider_conversation_id", [...aCalls, ...todayCalls, bookedConv, withheldConv]);
  const idFor = (conv: string) => rows!.find((r) => r.provider_conversation_id === conv)!.id as string;
  // Evidence state: one needs-follow-up call so the banner and list show it (not aCalls[0] or [1], used per project).
  const { error: flagError } = await db.from("calls").update({ follow_up_status: "needs_action" }).eq("id", idFor(aCalls[2]!));
  if (flagError) throw new Error(`could not flag evidence call: ${flagError.message}`);
  const { error: bookedError } = await db.from("calls").update({ disposition: "booked" }).eq("id", idFor(bookedConv));
  if (bookedError) throw new Error(`could not set booked call: ${bookedError.message}`);
  const { error: withheldError } = await db
    .from("calls")
    .update({ caller_withheld: true, caller_e164: null, disposition: "info_only" })
    .eq("id", idFor(withheldConv));
  if (withheldError) throw new Error(`could not set withheld call: ${withheldError.message}`);
  mkdirSync("local-data", { recursive: true });
  writeFileSync(
    "local-data/e2e-world.json",
    JSON.stringify({ alpha, bravo, ownerA, ownerB, aCallIds: { desktop: idFor(aCalls[0]!), mobile: idFor(aCalls[1]!) },
        todayCallIds: { desktop: idFor(todayCalls[0]!), mobile: idFor(todayCalls[1]!) },
        bookedCallId: idFor(bookedConv),
        withheldCallId: idFor(withheldConv),
      }, null, 2),
  );
}
