import { randomUUID } from "node:crypto";
import type { SupabaseClient } from "@supabase/supabase-js";
import { expect } from "vitest";
import type { VisitResult } from "@/modules/scheduling/book";
import { ownerSqlFast, type OwnerSession } from "./owner-sql";
import { db, sleep, type World } from "./scheduling-world";

/**
 * Shared by the two concurrency files (guards and smoke races). A GUARD holds a lock in a psql session until the database
 * shows the callers queued behind it (`pg_blocking_pids`), so the order of lock requests is fixed and no wall clock is
 * involved. `waitBlocked` answers whether they did; every test asserts it.
 */

/** Everything the engine's callers must never see: a deadlock, a serialization failure, `busy` from a function that may not say it. */
export const sink: string[] = [];

export function recording(client: SupabaseClient): SupabaseClient {
  return new Proxy(client, {
    get(target, prop) {
      if (prop !== "rpc") {
        const v = Reflect.get(target, prop, target) as unknown;
        return typeof v === "function" ? (v as (...a: unknown[]) => unknown).bind(target) : v;
      }
      return async (name: string, args?: object) => {
        const res = await target.rpc(name, args as object);
        const code = res.error?.code;
        if (code === "40P01" || code === "40001") sink.push(`${name}: ${code}`);
        const data = res.data as { error?: unknown } | null;
        if (data && typeof data === "object" && data.error === "busy") sink.push(`${name}: answered busy`);
        return res;
      };
    },
  });
}

export const noBusy = (results: VisitResult[], label: string): string[] => results.flatMap((r) => (!r.ok && r.code === "busy" ? [`${label}: busy`] : []));
export const iso = (n: number) => new Date(n).toISOString();

/** The backend pid of a held session (to ask `pg_blocking_pids` who waits for it). */
export async function pidOf(session: OwnerSession): Promise<number> {
  const r = await session.send("select pg_backend_pid();");
  return Number(/(\d+)/.exec(r.text)?.[1] ?? 0);
}

/**
 * The same question as `waitBlocked`, but the limit is wall-clock time. A guard wants patience (its loop counts polls, so a
 * slow host waits longer); a smoke check that holds a lock under a role statement timeout (8 s for the signed-in role) wants
 * a hard bound, or a loaded host turns "best effort" into a timeout.
 */
export async function waitBlockedWithin(probe: OwnerSession, blockerPid: number, count: number, withinMs: number): Promise<boolean> {
  const end = Date.now() + withinMs;
  do {
    const r = await probe.send(`select count(*) from pg_stat_activity where ${blockerPid} = any(pg_blocking_pids(pid));`);
    if (Number(/(\d+)/.exec(r.text)?.[1] ?? 0) >= count) return true;
    await sleep(50);
  } while (Date.now() < end);
  return false;
}

/** Waits (up to `timeoutMs`) until `count` backends wait for a lock that `blockerPid` holds. Returns whether they do. */
export async function waitBlocked(probe: OwnerSession, blockerPid: number, count: number, timeoutMs = 1500): Promise<boolean> {
  for (let waited = 0; waited < timeoutMs; waited += 50) {
    const r = await probe.send(`select count(*) from pg_stat_activity where ${blockerPid} = any(pg_blocking_pids(pid));`);
    if (Number(/(\d+)/.exec(r.text)?.[1] ?? 0) >= count) return true;
    await sleep(50);
  }
  return false;
}

export async function lockStaff(w: World, session: OwnerSession, staffId: string) {
  const r = await session.send(`begin; select private.lock_staff('${w.tenantId}', '${staffId}');`);
  expect(r.error).toBeNull();
}

export async function ageHold(id: string) {
  await ownerSqlFast(`select set_config('app.appointment_write', 'on', true);
    update public.appointments set hold_expires_at = now() - interval '1 minute' where id = '${id}';`);
}

let phone = 0;
export async function newContact(w: World): Promise<string> {
  phone += 1;
  const r = await w.owner.client.rpc("contact_save", {
    p_tenant_id: w.tenantId,
    p_contact_id: null,
    p_name: `Model Person ${phone}`,
    p_phone_e164: `+1555018${String(phone).padStart(4, "0")}`,
    p_email: null,
    p_address: null,
  });
  expect(r.error).toBeNull();
  return r.data as string;
}
export async function newLead(w: World, contactId: string): Promise<string> {
  const r = await w.owner.client.rpc("lead_create", { p_tenant_id: w.tenantId, p_contact_id: contactId, p_scope: "synthetic scope" });
  expect(r.error).toBeNull();
  return r.data as string;
}
export async function newCall(w: World, contactId: string | null = null, id: string = randomUUID()): Promise<string> {
  const r = await db
    .from("calls")
    .insert({ id, tenant_id: w.tenantId, agent_id: w.tenant.agentId, provider_conversation_id: `conc-${randomUUID()}`, caller_e164: "+15550170999", ...(contactId ? { contact_id: contactId } : {}) })
    .select("id")
    .single();
  expect(r.error).toBeNull();
  return (r.data as { id: string }).id;
}

/**
 * Waits until `count` calls to the named functions are queued on a lock (any lock, any holder): a second waiter on the
 * same row queues behind the first waiter, not behind the blocker, so `waitBlocked` cannot see it. Returns whether they are.
 */
export async function waitLockWaiters(probe: OwnerSession, functions: readonly string[], count: number, timeoutMs = 5000): Promise<boolean> {
  const like = functions.map((f) => `query ilike '%${f}%'`).join(" or ");
  for (let waited = 0; waited < timeoutMs; waited += 50) {
    const r = await probe.send(`select count(*) from pg_stat_activity where wait_event_type = 'Lock' and pid <> pg_backend_pid() and (${like});`);
    if (Number(/(\d+)/.exec(r.text)?.[1] ?? 0) >= count) return true;
    await sleep(50);
  }
  return false;
}
