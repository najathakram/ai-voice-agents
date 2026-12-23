/**
 * E2E world (SYNTHETIC): two tenants with mapped agents and owner users, plus calls delivered
 * through the REAL HTTP webhook route with valid Svix signatures, processed by the REAL
 * bearer-protected job route. Credentials are random per run and written only under the
 * ignored local-data/ directory.
 */
import { mkdirSync, writeFileSync } from "node:fs";
import { randomUUID } from "node:crypto";
import { CUSTOMER_KEYS, createMemberSessionCreds, createTenant, seedCustomers, serviceClient, type CustomerIds, type Project } from "./world";
import { conversationId, endedPayload, signedHeaders, transferredPayload } from "../support/phonic-fixtures";

export default async function globalSetup() {
  process.loadEnvFile(".env.local");
  const base = `http://localhost:${process.env.E2E_PORT ?? 3100}`;
  const db = serviceClient();
  const alpha = await createTenant(db, "alpha");
  const bravo = await createTenant(db, "bravo");
  const charlie = await createTenant(db, "charlie");
  const ownerA = await createMemberSessionCreds(db, alpha.tenantId, "owner", "Olive Owner");
  const staffA = await createMemberSessionCreds(db, alpha.tenantId, "staff", "Sam Staff");
  const ownerB = await createMemberSessionCreds(db, bravo.tenantId, "owner");
  const ownerC = await createMemberSessionCreds(db, charlie.tenantId, "owner");
  // A business whose saved time zone name the app cannot read ("Factory" is valid in Postgres but not in Intl).
  // Customers throws while reading it, which is how the error boundary is reached on purpose.
  const clockless = await createTenant(db, "delta");
  const { error: tzError } = await db.from("tenants").update({ timezone: "Factory" }).eq("id", clockless.tenantId);
  if (tzError) throw new Error(`could not set the odd time zone: ${tzError.message}`);
  const ownerBrokenClock = await createMemberSessionCreds(db, clockless.tenantId, "owner");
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
  // The pane-race tests (today-race.spec.ts) change follow-up status too: their own mutable call per project.
  const raceCalls: string[] = [];
  for (let i = 0; i < 2; i += 1) {
    const conv = conversationId();
    raceCalls.push(conv);
    events.push(endedPayload({ conversationId: conv, agentId: alpha.providerAgentId, projectId: alpha.providerProjectId, from: `+1555010031${i + 1}` }));
  }
  const bookedConv = conversationId();
  events.push(endedPayload({ conversationId: bookedConv, agentId: alpha.providerAgentId, projectId: alpha.providerProjectId, from: "+15550100222" }));
  const withheldConv = conversationId();
  events.push(endedPayload({ conversationId: withheldConv, agentId: alpha.providerAgentId, projectId: alpha.providerProjectId, from: "+15550100223" }));

  // Customers: one call whose caller becomes a customer (read-only in tests).
  const linkedConv = conversationId();
  events.push(endedPayload({ conversationId: linkedConv, agentId: alpha.providerAgentId, projectId: alpha.providerProjectId, from: "+15550101901" }));

  const transferred = conversationId();
  events.push(transferredPayload({ conversationId: transferred, agentId: alpha.providerAgentId, projectId: alpha.providerProjectId }));
  events.push(endedPayload({ conversationId: transferred, agentId: alpha.providerAgentId, projectId: alpha.providerProjectId, from: "+15550100199" }));
  events.push(endedPayload({ conversationId: conversationId(), agentId: bravo.providerAgentId, projectId: bravo.providerProjectId, from: "+15550100777" }));

  for (const event of events) {
    const body = JSON.stringify(event);
    const res = await fetch(`${base}/api/webhooks/phonic`, { method: "POST", body, headers: signedHeaders(body, secret) });
    if (res.status !== 200) throw new Error(`webhook route returned ${res.status}`);
  }
  // Run the real job route until every call we need exists. Another session on the same local database can claim
  // some of these events (the inbox is shared), so the route may report nothing left to claim while that session is
  // still processing them: wait for the calls themselves.
  const wanted = [...aCalls, ...todayCalls, ...raceCalls, bookedConv, withheldConv, linkedConv];
  let rows: { id: string; provider_conversation_id: string }[] = [];
  for (let i = 0; i < 60; i += 1) {
    const res = await fetch(`${base}/api/jobs/process-inbox`, { method: "POST", headers: { authorization: `Bearer ${process.env.JOB_RUNNER_SECRET}` } });
    if (res.status !== 200) throw new Error(`job route returned ${res.status}`);
    const r = (await res.json()) as { claimed: number };
    const { data } = await db.from("calls").select("id, provider_conversation_id").in("provider_conversation_id", wanted);
    rows = data ?? [];
    if (rows.length === wanted.length && r.claimed === 0) break;
    if (r.claimed === 0) await new Promise((resolve) => setTimeout(resolve, 1000));
  }
  if (rows.length !== wanted.length) throw new Error(`only ${rows.length} of ${wanted.length} seeded calls were created`);
  const idFor = (conv: string) => rows.find((r) => r.provider_conversation_id === conv)!.id as string;
  // Evidence state: one needs-follow-up call so the banner and list show it (not aCalls[0] or [1], used per project).
  const { error: flagError } = await db.from("calls").update({ follow_up_status: "needs_action" }).eq("id", idFor(aCalls[2]!));
  if (flagError) throw new Error(`could not flag evidence call: ${flagError.message}`);
  const { error: bookedError } = await db.from("calls").update({ disposition: "booked" }).eq("id", idFor(bookedConv));
  if (bookedError) throw new Error(`could not set booked call: ${bookedError.message}`);
  // Q148: the booked call's caller asked to be rung on another number (read-only).
  const { error: askedError } = await db.from("conversation_intents").insert({
    tenant_id: alpha.tenantId, provider_conversation_id: bookedConv, call_id: idFor(bookedConv), kind: "callback", callback_e164: "+15550100142", best_time: "after 4",
  });
  if (askedError) throw new Error(`could not seed the call-back request: ${askedError.message}`);
  const { error: withheldError } = await db
    .from("calls")
    .update({ caller_withheld: true, caller_e164: null, disposition: "info_only" })
    .eq("id", idFor(withheldConv));
  if (withheldError) throw new Error(`could not set withheld call: ${withheldError.message}`);

  // Today A1 and A2: own mutable calls per project (transfer to check; a caller with two open calls).
  const todayRow = async (phone: string, minutesAgo: number, over: Record<string, unknown>) => {
    const { data, error } = await db
      .from("calls")
      .insert({
        tenant_id: alpha.tenantId,
        provider_conversation_id: `e2e-today-${randomUUID()}`,
        caller_e164: phone,
        status: "completed",
        disposition: "unknown",
        follow_up_status: "none",
        summary: "Synthetic call for the Today checks.",
        started_at: new Date(Date.now() - minutesAgo * 60_000).toISOString(),
        ...over,
      })
      .select("id")
      .single();
    if (error) throw new Error(`could not seed a Today call: ${error.message}`);
    return data.id as string;
  };
  const transferCallIds = {
    desktop: await todayRow("+15550100401", 30, { disposition: "transferred", transferred_to_e164: "+15550100999" }),
    mobile: await todayRow("+15550100402", 31, { disposition: "transferred", transferred_to_e164: "+15550100999" }),
  };
  const refreshCallIds = {
    desktop: await todayRow("+15550100421", 40, {}),
    mobile: await todayRow("+15550100422", 41, {}),
  };
  const groupCallIds = {
    desktop: {
      older: await todayRow("+15550100411", 50, { disposition: "callback_requested", summary: "Asked for a call back about a quote." }),
      newest: await todayRow("+15550100411", 20, { summary: "Called again, nobody had rung back." }),
      other: await todayRow("+15550100413", 52, { disposition: "lead_captured" }),
      phone: "(555) 010-0411",
    },
    mobile: {
      older: await todayRow("+15550100412", 51, { disposition: "callback_requested", summary: "Asked for a call back about a quote." }),
      newest: await todayRow("+15550100412", 21, { summary: "Called again, nobody had rung back." }),
      other: await todayRow("+15550100414", 53, { disposition: "lead_captured" }),
      phone: "(555) 010-0412",
    },
  };

  // Customers: own rows per project (never shared), seeded with fixed ids so they can be reset.
  const customers = {} as Record<Project, CustomerIds>;
  for (const project of ["desktop", "mobile", "shots", "bugs1-desktop", "bugs1-mobile"] as const) {
    customers[project] = Object.fromEntries(CUSTOMER_KEYS.map((k) => [k, randomUUID()])) as CustomerIds;
    await seedCustomers(db, alpha.tenantId, project, customers[project]);
  }
  const { data: linked, error: linkedError } = await db.from("calls").select("contact_id").eq("id", idFor(linkedConv)).single();
  if (linkedError || !linked?.contact_id) throw new Error("the linked call did not create a customer");
  const linkedContactId = linked.contact_id as string;
  const named = await db.from("contacts").update({ name: "Lena Linked" }).eq("id", linkedContactId);
  if (named.error) throw new Error(`could not name the linked customer: ${named.error.message}`);
  const bravoCustomerId = randomUUID();
  const bravoInsert = await db.from("contacts").insert({ id: bravoCustomerId, tenant_id: bravo.tenantId, name: "Bruno Bravo", phone_e164: "+15550101999" });
  if (bravoInsert.error) throw new Error(`could not seed business B customer: ${bravoInsert.error.message}`);
  // Measurement business: one member and one mutable call per project, one read-only call per outcome.
  const measureTenant = await createTenant(db, "echo");
  const measureUsers = {
    desktop: await createMemberSessionCreds(db, measureTenant.tenantId, "owner", "Mia Desktop"),
    mobile: await createMemberSessionCreds(db, measureTenant.tenantId, "owner", "Max Mobile"),
    shots: await createMemberSessionCreds(db, measureTenant.tenantId, "owner", "Sky Shots"),
  };
  const measureCall = async (n: number, over: Record<string, unknown>) => {
    const { data, error } = await db
      .from("calls")
      .insert({
        tenant_id: measureTenant.tenantId,
        provider_conversation_id: `e2e-measure-${randomUUID()}`,
        caller_e164: `+155501021${String(n).padStart(2, "0")}`,
        status: "completed",
        disposition: "info_only",
        follow_up_status: "none",
        summary: "Asked about opening hours. Synthetic call.",
        started_at: new Date(Date.now() - n * 60_000).toISOString(),
        ...over,
      })
      .select("id")
      .single();
    if (error) throw new Error(`could not seed measurement call: ${error.message}`);
    return data.id as string;
  };
  const feedbackCallIds = { desktop: await measureCall(11, {}), mobile: await measureCall(12, {}), shots: await measureCall(13, {}) };
  const outcomeCallIds = {
    booked: await measureCall(1, { disposition: "booked" }),
    lead_captured: await measureCall(2, { disposition: "lead_captured" }),
    callback_requested: await measureCall(3, { disposition: "callback_requested" }),
    transferred: await measureCall(4, { disposition: "transferred", transferred_to_e164: "+15550102999" }),
    info_only: await measureCall(5, { disposition: "info_only" }),
    abandoned: await measureCall(6, { disposition: "abandoned" }),
    spam: await measureCall(7, { disposition: "spam" }),
    unknown: await measureCall(8, { disposition: "unknown" }),
  };

  mkdirSync("local-data", { recursive: true });
  writeFileSync(
    "local-data/e2e-world.json",
    JSON.stringify({ alpha, bravo, ownerA, ownerB, staffA, ownerC, ownerBrokenClock, customers, linkedCallId: idFor(linkedConv), linkedContactId, bravoCustomerId, aCallIds: { desktop: idFor(aCalls[0]!), mobile: idFor(aCalls[1]!) },
        todayCallIds: { desktop: idFor(todayCalls[0]!), mobile: idFor(todayCalls[1]!) },
        raceCallIds: { desktop: idFor(raceCalls[0]!), mobile: idFor(raceCalls[1]!) },
        transferCallIds,
        refreshCallIds,
        groupCallIds,
        bookedCallId: idFor(bookedConv),
        withheldCallId: idFor(withheldConv),
        measure: { tenantId: measureTenant.tenantId, users: measureUsers, feedbackCallIds, outcomeCallIds },
      }, null, 2),
  );
}
