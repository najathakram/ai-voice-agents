import { randomUUID } from "node:crypto";
import type { SupabaseClient } from "@supabase/supabase-js";
import { createMemberSessionCreds, createTenant, serviceClient, tenantDay } from "./world";

/**
 * Appointments world (SYNTHETIC). One business per Playwright project, so the desktop and mobile runs never meet,
 * plus a second business that must see none of it. Every visit is written straight into the table with the sync columns
 * the P26 migration added, in each state the screen draws:
 *
 *   Alice (no Google calendar): held 8:00, "Move me" confirmed 14:30 (calendar none, the visit tests move),
 *                               "Eddie Edited" 10:00 edited in Google (Google shows 11:00 to 12:00)
 *   Bob (live Google connection): pending_external 9:00, confirmed syncing 11:00, confirmed synced 13:00
 *   Cara (revoked connection): one upcoming visit on the next day, problem no_calendar (the revoked banner)
 *
 * Alice has no live connection on purpose: a move of her visit stays "calendar none" and answers "Moved to ...",
 * so the toast words are the same on every run and nothing talks to Google.
 */

export type Project = "desktop" | "mobile";
export interface Creds {
  email: string;
  password: string;
}
export interface Person {
  id: string;
  name: string;
}
export interface SeededVisit {
  id: string;
  startsAt: string;
  endsAt: string;
  customer: string;
  staffId: string;
}
export type VisitKey = "held" | "pending" | "syncing" | "synced" | "move" | "edited" | "revoked";
export interface ApptWorld {
  project: Project;
  tenantId: string;
  owner: Creds;
  manager: Creds;
  staff: Creds;
  people: { alice: Person; bob: Person; cara: Person };
  typeId: string;
  typeName: string;
  /** The day (YYYY-MM-DD, tenant zone) most visits are on, and the day after (Cara's). */
  day: string;
  nextDay: string;
  visits: Record<VisitKey, SeededVisit>;
  /** The second business: one owner, one person, one visit on `day`. */
  other: { tenantId: string; owner: Creds; personName: string; customer: string; visit: SeededVisit };
}

export const TIME_ZONE = "America/New_York";
const MIN = 60_000;

function offsetAt(ms: number): number {
  const parts = new Intl.DateTimeFormat("en-US", { timeZone: TIME_ZONE, hourCycle: "h23", year: "numeric", month: "numeric", day: "numeric", hour: "numeric", minute: "numeric", second: "numeric" }).formatToParts(new Date(ms));
  const p: Record<string, number> = {};
  for (const x of parts) if (x.type !== "literal") p[x.type] = Number(x.value);
  return Date.UTC(p.year!, p.month! - 1, p.day!, p.hour!, p.minute!, p.second!) - Math.floor(ms / 1000) * 1000;
}

/** The instant of a local wall clock time (tenant zone) on a plain date: ("2027-03-10", "14:30"). */
export function at(day: string, hhmm: string): string {
  const [y, m, d] = day.split("-").map(Number) as [number, number, number];
  const [h, mi] = hhmm.split(":").map(Number) as [number, number];
  const local = Date.UTC(y, m - 1, d, h, mi);
  let guess = local - offsetAt(local);
  guess = local - offsetAt(guess);
  return new Date(guess).toISOString();
}

const must = (r: { error: { message: string } | null }, what: string) => {
  if (r.error) throw new Error(`appointments seed (${what}): ${r.error.message}`);
};

async function createPerson(db: SupabaseClient, tenantId: string, name: string, color: string): Promise<Person> {
  const { data, error } = await db.from("staff").insert({ tenant_id: tenantId, name, color }).select("id").single();
  if (error) throw new Error(`appointments seed (person ${name}): ${error.message}`);
  return { id: data.id as string, name };
}

async function createType(db: SupabaseClient, tenantId: string, name: string): Promise<string> {
  const { data, error } = await db.from("appointment_types").insert({ tenant_id: tenantId, name, duration_minutes: 60, min_lead_minutes: 120, horizon_days: 90 }).select("id").single();
  if (error) throw new Error(`appointments seed (type): ${error.message}`);
  return data.id as string;
}

async function openEveryDay(db: SupabaseClient, tenantId: string) {
  must(await db.from("business_hours").insert(Array.from({ length: 7 }, (_, weekday) => ({ tenant_id: tenantId, weekday, opens: "08:00", closes: "18:00" }))), "hours");
}

/** Creates the businesses, people, hours, types and users for one project. Visits are written by `resetVisits`. */
export async function createApptWorld(project: Project): Promise<ApptWorld> {
  if (!process.env.NEXT_PUBLIC_SUPABASE_URL) process.loadEnvFile(".env.local");
  const db = serviceClient();
  const a = await createTenant(db, "alpha");
  const b = await createTenant(db, "bravo");
  const owner = await createMemberSessionCreds(db, a.tenantId, "owner", "Olive Owner");
  const manager = await createMemberSessionCreds(db, a.tenantId, "manager", "Mona Manager");
  const staff = await createMemberSessionCreds(db, a.tenantId, "staff", "Sam Staff");
  const otherOwner = await createMemberSessionCreds(db, b.tenantId, "owner", "Bea Owner");
  await openEveryDay(db, a.tenantId);
  await openEveryDay(db, b.tenantId);
  const typeName = "Roof estimate";
  const typeId = await createType(db, a.tenantId, typeName);
  const alice = await createPerson(db, a.tenantId, "Alice Ames", "blue");
  const bob = await createPerson(db, a.tenantId, "Bob Baker", "green");
  const cara = await createPerson(db, a.tenantId, "Cara Cole", "violet");
  const otherType = await createType(db, b.tenantId, "Gutter check");
  const zed = await createPerson(db, b.tenantId, "Zed Zimmer", "amber");

  const world: ApptWorld = {
    project,
    tenantId: a.tenantId,
    owner,
    manager,
    staff,
    people: { alice, bob, cara },
    typeId,
    typeName,
    day: tenantDay(3),
    nextDay: tenantDay(4),
    visits: {} as ApptWorld["visits"],
    other: { tenantId: b.tenantId, owner: otherOwner, personName: zed.name, customer: "Zoe Zeta", visit: { id: "", startsAt: "", endsAt: "", customer: "Zoe Zeta", staffId: zed.id } },
  };
  // Connections: Bob is connected, Cara's was withdrawn. Alice has none.
  const conns = await db
    .from("calendar_connections")
    .insert([
      { tenant_id: a.tenantId, staff_id: bob.id, provider_calendar_id: `synthetic-bob-${randomUUID().slice(0, 6)}@example.test`, account_email: "bob@example.test", status: "connected" },
      { tenant_id: a.tenantId, staff_id: cara.id, provider_calendar_id: `synthetic-cara-${randomUUID().slice(0, 6)}@example.test`, account_email: "cara@example.test", status: "revoked" },
    ])
    .select("id, staff_id");
  must(conns, "connections");
  connectionOf.set(world, { bob: conns.data!.find((c) => c.staff_id === bob.id)!.id as string, cara: conns.data!.find((c) => c.staff_id === cara.id)!.id as string, otherType });
  await resetVisits(world);
  return world;
}

const connectionOf = new WeakMap<ApptWorld, { bob: string; cara: string; otherType: string }>();

/** Puts every visit back exactly as seeded (moves, undo and blockers removed). Own rows only: this world's tenants. */
export async function resetVisits(w: ApptWorld): Promise<void> {
  const db = serviceClient();
  const c = connectionOf.get(w)!;
  const tenants = [w.tenantId, w.other.tenantId];
  // Children first: a move writes a visit_moved contact event, and visits and leads point at customers. None of these cascade.
  // (calendar_events was dropped by migration 0700; the sync state now lives on the visit row.)
  for (const t of tenants) {
    must(await db.from("appointments").delete().eq("tenant_id", t), "clear visits");
    must(await db.from("contact_events").delete().eq("tenant_id", t), "clear customer events");
    must(await db.from("leads").delete().eq("tenant_id", t), "clear leads");
    must(await db.from("contacts").delete().eq("tenant_id", t), "clear customers");
  }

  const customer = async (tenantId: string, name: string, n: number) => {
    const r = await db.from("contacts").insert({ tenant_id: tenantId, name, phone_e164: `+1555010${String(7000 + n).padStart(4, "0")}` }).select("id").single();
    if (r.error) throw new Error(`appointments seed (customer ${name}): ${r.error.message}`);
    return r.data.id as string;
  };
  const visit = async (
    key: VisitKey | "other",
    tenantId: string,
    staffId: string,
    typeId: string,
    day: string,
    from: string,
    to: string,
    name: string,
    n: number,
    extra: Record<string, unknown>,
  ): Promise<SeededVisit> => {
    const startsAt = at(day, from);
    const endsAt = at(day, to);
    const id = randomUUID();
    const contactId = await customer(tenantId, name, n);
    must(
      await db.from("appointments").insert({
        id,
        tenant_id: tenantId,
        staff_id: staffId,
        appointment_type_id: typeId,
        contact_id: contactId,
        starts_at: startsAt,
        ends_at: endsAt,
        block_start: startsAt,
        block_end: endsAt,
        created_by_kind: "user",
        ...extra,
      }),
      `visit ${key}`,
    );
    return { id, startsAt, endsAt, customer: name, staffId };
  };
  const { alice, bob, cara } = w.people;
  const synced = { status: "confirmed", calendar_connection_id: c.bob, sync_version: 1, synced_version: 1 };
  w.visits = {
    held: await visit("held", w.tenantId, alice.id, w.typeId, w.day, "08:00", "09:00", "Hana Held", 1, { status: "held", hold_expires_at: new Date(Date.now() + 3 * 3600_000).toISOString() }),
    edited: await visit("edited", w.tenantId, alice.id, w.typeId, w.day, "10:00", "11:00", "Eddie Edited", 2, {
      status: "confirmed",
      sync_version: 2,
      synced_version: 1,
      sync_problem: "edited_in_google",
      sync_problem_at: new Date().toISOString(),
      sync_seen_starts_at: at(w.day, "11:00"),
      sync_seen_ends_at: at(w.day, "12:00"),
    }),
    move: await visit("move", w.tenantId, alice.id, w.typeId, w.day, "14:30", "15:30", "Mo Mover", 3, { status: "confirmed" }),
    pending: await visit("pending", w.tenantId, bob.id, w.typeId, w.day, "09:00", "10:00", "Pia Pending", 4, { status: "pending_external", calendar_connection_id: c.bob, sync_version: 1 }),
    syncing: await visit("syncing", w.tenantId, bob.id, w.typeId, w.day, "11:00", "12:00", "Sy Syncing", 5, { status: "confirmed", calendar_connection_id: c.bob, sync_version: 2, synced_version: 1 }),
    synced: await visit("synced", w.tenantId, bob.id, w.typeId, w.day, "13:00", "14:00", "Sol Synced", 6, synced),
    revoked: await visit("revoked", w.tenantId, cara.id, w.typeId, w.nextDay, "10:00", "11:00", "Rae Revoked", 7, {
      status: "confirmed",
      calendar_connection_id: c.cara,
      sync_version: 1,
      sync_problem: "no_calendar",
      sync_problem_at: new Date().toISOString(),
    }),
  };
  w.other.visit = await visit("other", w.other.tenantId, w.other.visit.staffId, c.otherType, w.day, "09:00", "10:00", w.other.customer, 8, { status: "confirmed" });
}

/** Another person takes the time: a confirmed visit of this person blocks `startsAt` for an hour (the "just taken" case). */
export async function blockSlot(w: ApptWorld, staffId: string, startsAt: string): Promise<void> {
  const db = serviceClient();
  const endsAt = new Date(Date.parse(startsAt) + 60 * MIN).toISOString();
  must(
    await db.from("appointments").insert({
      tenant_id: w.tenantId,
      staff_id: staffId,
      appointment_type_id: w.typeId,
      starts_at: startsAt,
      ends_at: endsAt,
      block_start: startsAt,
      block_end: endsAt,
      status: "confirmed",
      created_by_kind: "user",
    }),
    "blocker",
  );
}

/** The visit's row as stored: for checking where a move left it. */
export async function visitRow(id: string): Promise<{ starts_at: string; status: string }> {
  const { data, error } = await serviceClient().from("appointments").select("starts_at, status").eq("id", id).single();
  if (error) throw new Error(`appointments read: ${error.message}`);
  return { starts_at: new Date(data.starts_at as string).toISOString(), status: data.status as string };
}
