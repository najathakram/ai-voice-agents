import { randomUUID } from "node:crypto";
import { test as base, expect } from "@playwright/test";
import { loadWorld, serviceClient } from "./world";

export { expect };

/**
 * Data that belongs to ONE Playwright worker (P10, L-042). Before this, specs shared rows that were keyed only by the
 * project name ("desktop" or "mobile"), so two workers running the same spec, or two specs using the same fixed phone
 * number, changed each other's rows and a passing test proved nothing about the suite (L-026).
 *
 * A worker owns the phone numbers +1555010 8000 + (worker slot x 20) + 0..19, and every row it creates through this object
 * is removed when the worker ends. Rows left by a crashed worker with the same slot are removed when the next one starts.
 * The tenant is the run's own business A (a new one for every run), so two runs, or two worktrees on one database stack,
 * never meet either.
 */
export interface Mine {
  /** The worker's slot (Playwright's parallelIndex): 0 .. workers - 1. */
  readonly slot: number;
  /** A phone number only this worker uses. n is 0..19. */
  phone(n: number): string;
  /** Inserts a call into business A that only this worker uses. `over` can set any column. Returns the call id. */
  call(over?: Record<string, unknown>): Promise<string>;
  /** Inserts a customer into business A that only this worker uses. Returns the customer id. */
  customer(name: string, phoneE164: string | null): Promise<string>;
  /** A caller with two open calls (an older callback and the newest unsorted one) and a second caller with one. */
  group(): Promise<{ older: string; newest: string; other: string }>;
}

const SLOT_BASE = 8000;
const phoneFor = (slot: number, n: number) => `+1555010${SLOT_BASE + slot * 20 + n}`;

async function createMine(slot: number): Promise<{ mine: Mine; cleanup: () => Promise<void> }> {
  if (!process.env.NEXT_PUBLIC_SUPABASE_URL) process.loadEnvFile(".env.local");
  const db = serviceClient();
  const tenantId = loadWorld().alpha.tenantId;
  const numbers = Array.from({ length: 20 }, (_, n) => phoneFor(slot, n));
  const callIds: string[] = [];
  const contactIds: string[] = [];

  // A worker that crashed before it could clean up leaves rows on these numbers: take them away first.
  const staleCalls = await db.from("calls").delete().eq("tenant_id", tenantId).in("caller_e164", numbers);
  if (staleCalls.error) throw new Error(`worker data: could not clear old calls: ${staleCalls.error.message}`);
  const staleContacts = await db.from("contacts").delete().eq("tenant_id", tenantId).in("phone_e164", numbers);
  if (staleContacts.error) throw new Error(`worker data: could not clear old customers: ${staleContacts.error.message}`);

  const mine: Mine = {
    slot,
    phone: (n) => {
      if (!Number.isInteger(n) || n < 0 || n > 19) throw new Error(`worker phone number ${n} is outside 0..19`);
      return phoneFor(slot, n);
    },
    async call(over = {}) {
      const { data, error } = await db
        .from("calls")
        .insert({
          tenant_id: tenantId,
          provider_conversation_id: `e2e-worker-${randomUUID()}`,
          status: "completed",
          disposition: "unknown",
          follow_up_status: "none",
          summary: "Synthetic call for the browser checks.",
          started_at: new Date(Date.now() - 5 * 60_000).toISOString(),
          ...over,
        })
        .select("id")
        .single();
      if (error) throw new Error(`worker data: could not seed a call: ${error.message}`);
      callIds.push(data.id as string);
      return data.id as string;
    },
    async customer(name, phoneE164) {
      const id = randomUUID();
      const { error } = await db.from("contacts").insert({ id, tenant_id: tenantId, name, phone_e164: phoneE164 });
      if (error) throw new Error(`worker data: could not seed a customer: ${error.message}`);
      contactIds.push(id);
      return id;
    },
    async group() {
      const minutesAgo = (m: number) => new Date(Date.now() - m * 60_000).toISOString();
      return {
        older: await mine.call({ caller_e164: phoneFor(slot, 7), disposition: "callback_requested", summary: "Asked for a call back about a quote.", started_at: minutesAgo(50) }),
        newest: await mine.call({ caller_e164: phoneFor(slot, 7), summary: "Called again, nobody had rung back.", started_at: minutesAgo(20) }),
        other: await mine.call({ caller_e164: phoneFor(slot, 8), disposition: "lead_captured", started_at: minutesAgo(52) }),
      };
    },
  };

  const cleanup = async () => {
    // Calls first: they may point at customers.
    const failed: string[] = [];
    const check = (what: string, r: { error: { message: string } | null }) => r.error && failed.push(`${what}: ${r.error.message}`);
    if (callIds.length) check("calls", await db.from("calls").delete().in("id", callIds));
    if (contactIds.length) {
      check("contact_events", await db.from("contact_events").delete().eq("tenant_id", tenantId).in("contact_id", contactIds));
      check("leads", await db.from("leads").delete().eq("tenant_id", tenantId).in("contact_id", contactIds));
      check("contacts", await db.from("contacts").delete().eq("tenant_id", tenantId).in("id", contactIds));
    }
    if (failed.length) throw new Error(`worker data: cleanup failed, rows left behind: ${failed.join("; ")}`);
  };
  return { mine, cleanup };
}

/** `test` with the worker-scoped `mine` fixture. Specs that change data import this instead of Playwright's `test`. */
export const test = base.extend<object, { mine: Mine }>({
  mine: [
    async ({}, use, workerInfo) => {
      const { mine, cleanup } = await createMine(workerInfo.parallelIndex);
      await use(mine);
      await cleanup();
    },
    { scope: "worker" },
  ],
});
