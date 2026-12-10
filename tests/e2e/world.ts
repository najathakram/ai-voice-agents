import { randomBytes, randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { createClient, type SupabaseClient } from "@supabase/supabase-js";

export function serviceClient(): SupabaseClient {
  return createClient(process.env.NEXT_PUBLIC_SUPABASE_URL!, process.env.SUPABASE_SERVICE_ROLE_KEY!, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
}

export async function createTenant(db: SupabaseClient, label: string) {
  const suffix = randomUUID().slice(0, 8);
  const name = label === "alpha" ? `Alpha Builders ${suffix}` : `Bravo Roofing ${suffix}`;
  const { data: t, error } = await db.from("tenants").insert({ slug: `${label}-${suffix}`, name, status: "active", timezone: "America/New_York" }).select("id").single();
  if (error) throw error;
  const providerAgentId = `agent_${suffix}`;
  const providerProjectId = `proj_${suffix}`;
  const { error: aError } = await db.from("agents").insert({ tenant_id: t.id, provider_agent_id: providerAgentId, provider_project_id: providerProjectId, name: `${label}-receptionist`, status: "active" });
  if (aError) throw aError;
  return { tenantId: t.id as string, name, providerAgentId, providerProjectId };
}

export async function createMemberSessionCreds(db: SupabaseClient, tenantId: string, role: "owner" | "manager" | "staff", fullName?: string) {
  const email = `e2e-${randomUUID().slice(0, 8)}@synthetic.test`;
  const password = `Syn-${randomBytes(12).toString("base64url")}9a`;
  const { data, error } = await db.auth.admin.createUser({ email, password, email_confirm: true, ...(fullName ? { user_metadata: { full_name: fullName } } : {}) });
  if (error) throw error;
  const { error: mError } = await db.from("memberships").insert({ tenant_id: tenantId, user_id: data.user.id, role });
  if (mError) throw mError;
  return { email, password, userId: data.user.id };
}

/** "shots" is read-only: the evidence screenshots use it so they never race the tests that change customers. */
export type Project = "desktop" | "mobile" | "shots" | "bugs1-desktop" | "bugs1-mobile";
/** customers-bugs1.spec.ts owns its own customers per project: it runs in parallel with customers.spec.ts, and both reset and change them. */
export const bugs1Project = (project: string): Project => `bugs1-${project}` as Project;
export const CUSTOMER_KEYS = ["needs", "calm", "dupA", "dupB", "dupC"] as const;
export type CustomerKey = (typeof CUSTOMER_KEYS)[number];
export type CustomerIds = Record<CustomerKey, string>;
export interface CustomerNames {
  needs: string;
  calm: string;
  dupA: string;
  dupB: string;
  dupC: string;
}

const NY_DAY = new Intl.DateTimeFormat("en-CA", { timeZone: "America/New_York", year: "numeric", month: "2-digit", day: "2-digit" });
/** A calendar date in the seeded tenants' time zone (America/New_York), `offsetDays` from today. */
export function tenantDay(offsetDays = 0): string {
  return NY_DAY.format(new Date(Date.now() + offsetDays * 86_400_000));
}

/** Names and numbers for one project's customers (SYNTHETIC, 555-010x range). Numbers end 1x01..1x05. */
export function customerFacts(project: Project) {
  const p = { desktop: 1, mobile: 2, shots: 3, "bugs1-desktop": 4, "bugs1-mobile": 5 }[project];
  const phone = (n: number) => `+1555010${1000 + p * 100 + n}`;
  const label = project;
  return {
    names: {
      needs: `Pat Needs ${label}`,
      calm: `Casey Calm ${label}`,
      dupA: `Dana Alpha ${label}`,
      dupB: `Dana Beta ${label}`,
      dupC: `Dana Gamma ${label}`,
    } satisfies CustomerNames,
    phones: { needs: phone(1), calm: phone(2), dupA: phone(3), dupB: phone(4), dupC: phone(5) } satisfies Record<CustomerKey, string>,
  };
}

/**
 * Puts one project's customers (and their jobs) back exactly as seeded. Removes everything the tests may have
 * moved or added (history, extra jobs, merges), then inserts the rows again with the same ids (L-006: own rows only).
 */
export async function seedCustomers(db: SupabaseClient, tenantId: string, project: Project, ids: CustomerIds) {
  const { names, phones } = customerFacts(project);
  const all = Object.values(ids);
  const must = (r: { error: { message: string } | null }, what: string) => {
    if (r.error) throw new Error(`customer seed (${what}): ${r.error.message}`);
  };
  must(await db.from("contact_events").delete().eq("tenant_id", tenantId).in("contact_id", all), "events");
  must(await db.from("leads").delete().eq("tenant_id", tenantId).in("contact_id", all), "jobs");
  must(await db.from("contacts").delete().eq("tenant_id", tenantId).in("id", all), "customers");
  const hoursAgo = (h: number) => new Date(Date.now() - h * 3_600_000).toISOString();
  must(
    await db.from("contacts").insert(
      CUSTOMER_KEYS.map((k) => ({
        id: ids[k],
        tenant_id: tenantId,
        name: names[k],
        phone_e164: phones[k],
        email: k === "calm" ? `casey-${project}@example.test` : null,
        address: k === "calm" ? "40 Oak Lane" : null,
      })),
    ),
    "insert customers",
  );
  // Every row names every column: a bulk insert fills a missing key with null, not with the default.
  const job = (k: CustomerKey, extra: Record<string, unknown>) => ({
    tenant_id: tenantId,
    contact_id: ids[k],
    stage: "new",
    scope: null,
    site_address: null,
    next_step: null,
    next_step_due: null,
    created_at: hoursAgo(0),
    ...extra,
  });
  must(
    await db.from("leads").insert([
      job("needs", { stage: "new", scope: "Fix a leaking roof over the garage", site_address: "12 Elm Street", next_step: "Call back about the roof", next_step_due: tenantDay(-1) }),
      job("calm", { stage: "contacted", scope: "Replace two gutters", next_step: "Send quote", next_step_due: tenantDay(10) }),
      job("dupA", { stage: "new" }),
      job("dupB", { stage: "contacted", scope: "Gutter repair", created_at: hoursAgo(2) }),
      job("dupC", { stage: "new" }),
    ]),
    "insert jobs",
  );
  // The evidence screenshots show a customer with two open jobs (the switcher): an older job whose next step is overdue.
  if (project === "shots") {
    must(
      await db.from("leads").insert([
        job("calm", { stage: "quoted", scope: "Fix the old fence", next_step: "Chase the quote", next_step_due: tenantDay(-3), created_at: hoursAgo(120) }),
      ]),
      "insert second open job",
    );
  }
}
export interface World {
  alpha: { tenantId: string; name: string };
  bravo: { tenantId: string; name: string };
  ownerA: { email: string; password: string };
  ownerB: { email: string; password: string };
  /** Staff in business A (name "Sam Staff"); owner A is "Olive Owner". */
  staffA: { email: string; password: string; userId: string };
  /** A business with no calls and no customers. */
  ownerC: { email: string; password: string };
  /** A business whose time zone name Intl rejects: Customers fails on purpose (error boundary). */
  ownerBrokenClock: { email: string; password: string };
  /** Customers per Playwright project (mutable; reset with resetCustomers). */
  customers: Record<Project, CustomerIds>;
  /** Read-only: a customer made from a call (linkedContactId), and that call. */
  linkedCallId: string;
  linkedContactId: string;
  /** Read-only: business B's one named customer. */
  bravoCustomerId: string;
  /** One call per Playwright project so parallel projects never share mutable state. */
  aCallIds: Record<"desktop" | "mobile", string>;
  /** Today queue: one mutable call per project (never shared with aCallIds). */
  todayCallIds: Record<"desktop" | "mobile", string>;
  /** Today pane-race tests: one mutable call per project (never shared with todayCallIds or aCallIds). */
  raceCallIds: Record<"desktop" | "mobile", string>;
  /** Today A1: one mutable transferred call per project (disposition transferred, nobody has checked it). */
  transferCallIds: Record<"desktop" | "mobile", string>;
  /** Screen refresh (A3): one mutable call per project, used only by refresh.spec.ts so it never races today.spec.ts. */
  refreshCallIds: Record<"desktop" | "mobile", string>;
  /** Today A2: per project one caller with two open calls, [older callback, newest unsorted], plus a second caller with one. */
  groupCallIds: Record<"desktop" | "mobile", { older: string; newest: string; other: string; phone: string }>;
  /** Read-only: booked, from +15550100222. */
  bookedCallId: string;
  /** Read-only: caller ID withheld, no number. */
  withheldCallId: string;
  /**
   * Measurement (M1, M2, M4): a business of its own so the extra calls never change the other specs' lists.
   * One member and one mutable call per project, and one read-only call per outcome (phones 555 010 21xx).
   */
  measure: {
    tenantId: string;
    users: Record<"desktop" | "mobile" | "shots", { email: string; password: string; userId: string }>;
    feedbackCallIds: Record<"desktop" | "mobile" | "shots", string>;
    outcomeCallIds: Record<"booked" | "lead_captured" | "callback_requested" | "transferred" | "info_only" | "abandoned" | "spam" | "unknown", string>;
  };
}

export function loadWorld(): World {
  return JSON.parse(readFileSync("local-data/e2e-world.json", "utf8")) as World;
}
