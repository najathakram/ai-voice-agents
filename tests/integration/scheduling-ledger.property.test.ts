/**
 * Scheduling round 3, property tests: seeded random interleavings of timeouts, 5xx, 401/403, disconnect and reconnect,
 * unavailable calendars and owner actions against the fake calendar, then every invariant of the brief (section 7):
 *
 *   INV-1 findable   every event in the fake that belongs to one of our visits has a live ledger row for it
 *   INV-2 proof      a visit that becomes confirmed (other than by Keep) has its event in the fake with its times
 *   INV-3 no revert  a visit's person and times are those of the last accepted move (or its hold)
 *   INV-4 bounded    after the drain nothing is pending_external; live rows are converged or need a person;
 *                    left-behind rows on a healthy connection are gone
 *   INV-5 cancel     a cancel or resolve-cancel of an allowed status answers `cancelled`
 *   INV-6 append-only no ledger row disappears or changes its identity; gone and released never change
 *   INV-7 one event  after the drain each confirmed visit has exactly one event on a healthy calendar and no
 *                    cancelled or failed visit has one
 *
 * The seed is printed in the failure message; `PROPERTY_SEED=<n>` replays one run, `PROPERTY_RUNS=<n>` sets the runs
 * per test (default 30: seven tests, 210 runs). Each test (P1 to P7) uses a different fault profile and asserts them all.
 */
import { describe, expect, it } from "vitest";
import { cancelVisit, confirmVisit, holdVisit, moveVisit, releaseEvent, resolveVisit } from "@/modules/scheduling/book";
import { listCalendarLeftovers } from "@/modules/scheduling/queries";
import { type Fault, type Operation } from "../support/fake-calendar";
import { db, defineWorld, hexOf, sleep, type Env } from "../support/scheduling-world";

const w = defineWorld("sched-property", { firstDay: 10, horizonDays: 180 });
const RUNS = Number(process.env.PROPERTY_RUNS ?? 30);
const ONLY_SEED = process.env.PROPERTY_SEED ? Number(process.env.PROPERTY_SEED) : null;
const ACTIONS = 20;

/** mulberry32: a small seeded generator, so a failure can be replayed from its seed. */
function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

type ActionName =
  | "hold" | "moveSame" | "moveCal" | "moveNone" | "undo" | "cancel" | "resolveKeep" | "resolveCancel" | "release"
  | "disconnect" | "reconnect" | "unavailable" | "job" | "jobWithMove" | "jobWithCancel" | "age";
type FaultKind = Fault | "slow" | "late";

interface Profile {
  faultP: number;
  faults: FaultKind[];
  /** Which operations a fault may hit (default: every one the engine sends). */
  ops?: Operation[];
  /** Probability that a new visit's create is hit by an unclear answer (the first write of a visit is where proof matters most). */
  createFaultP?: number;
  /** Relative weights; anything missing is 1. */
  weights: Partial<Record<ActionName, number>>;
}

const ALL_FAULTS: FaultKind[] = ["unknown_after_apply", "unknown_before_apply", "failed", "forbidden", "auth_revoked", "rate_limited", "unavailable", "denied", "slow", "late"];

const PROFILES: Array<[string, Profile]> = [
  ["P1 findable: heavy on timeouts and moves", { faultP: 0.6, faults: ["slow", "late", "unknown_after_apply", "unknown_before_apply"], weights: { moveCal: 4, moveSame: 3, jobWithMove: 3, disconnect: 2 } }],
  ["P2 proof: unclear creates, lookups and late writes", { faultP: 0.7, faults: ["unknown_before_apply", "unknown_after_apply", "late", "slow", "rate_limited"], ops: ["create", "create", "create", "get", "patch"], createFaultP: 0.8, weights: { hold: 4, job: 3 } }],
  ["P3 no revert: refusals and 403 on moves", { faultP: 0.5, faults: ["failed", "forbidden", "denied", "late"], weights: { moveSame: 4, moveCal: 3, undo: 3 } }],
  ["P4 bounded: unavailable and denied", { faultP: 0.5, faults: ["unavailable", "denied", "auth_revoked", "rate_limited"], weights: { unavailable: 4, disconnect: 3, reconnect: 3, age: 3, job: 3 } }],
  ["P5 cancel: cancels during in-flight writes", { faultP: 0.5, faults: ["late", "slow", "denied", "unknown_after_apply"], weights: { cancel: 4, jobWithCancel: 4, resolveCancel: 2, hold: 3 } }],
  ["P6 append-only: reconnects and releases", { faultP: 0.4, faults: ALL_FAULTS, weights: { reconnect: 4, disconnect: 3, release: 4, moveCal: 3 } }],
  ["P7 one event: heavy on timeouts and moves, then repeated jobs", { faultP: 0.6, faults: ["late", "unknown_after_apply", "slow", "forbidden"], weights: { moveCal: 4, moveNone: 2, undo: 3, jobWithMove: 3, job: 3 } }],
];

interface Visit {
  id: string;
  staffId: string;
  startsAt: string;
  endsAt: string;
  previous?: { staffId: string; startsAt: string };
  cancelled: boolean;
}

interface RowKey {
  appointment_id: string;
  seq: number;
  calendar_id: string;
  event_id: string;
  state: string;
}

const LIVE = ["unknown", "exists"];
const ALLOWED_TO_CANCEL = ["held", "pending_external", "confirmed", "reconciliation_required"];

async function runOne(seed: number, profile: Profile): Promise<string[]> {
  const rng = mulberry32(seed);
  const pick = <T,>(xs: readonly T[]): T => xs[Math.floor(rng() * xs.length)]!;
  const failures: string[] = [];
  const fail = (msg: string) => failures.push(msg);

  // INV-2 is checked where a status changes: the service client is wrapped so every answer of the ledger functions is seen.
  const seen = new Map<string, string>();
  const proofChecks: Array<Promise<void>> = [];
  /** Visits a person just kept: confirmed by that decision, so INV-2 does not apply to them. */
  const kept = new Set<string>();
  const service = new Proxy(db, {
    get(target, prop, receiver) {
      if (prop !== "rpc") return Reflect.get(target, prop, receiver);
      return async (fn: string, args?: Record<string, unknown>) => {
        const res = await target.rpc(fn, args);
        const d = res.data as { id?: string; status?: string; starts_at?: string } | null;
        if (d && typeof d === "object" && typeof d.id === "string" && typeof d.status === "string") {
          const before = seen.get(d.id);
          seen.set(d.id, d.status);
          if (fn === "calendar_event_record_service" && d.status === "confirmed" && before !== "confirmed" && !kept.has(d.id)) {
            const id = d.id;
            const startsAt = d.starts_at;
            proofChecks.push(
              (async () => {
                const v = await db.from("appointments").select("current_event").eq("id", id).single();
                const cur = (v.data as { current_event: string | null } | null)?.current_event;
                const r = cur ? await db.from("calendar_events").select("calendar_id, event_id").eq("id", cur).single() : null;
                const row = r?.data as { calendar_id: string; event_id: string } | null | undefined;
                const ev = row ? env.fake.event(row.calendar_id, row.event_id) : undefined;
                if (!ev || (startsAt && Date.parse(ev.startsAt) !== Date.parse(startsAt))) fail(`INV-2: visit ${id} became confirmed without its event with its times (event ${ev ? ev.startsAt : "missing"}, visit ${startsAt}, row ${JSON.stringify(row)}, before ${before})`);
              })(),
            );
          }
        }
        return res;
      };
    },
  }) as typeof db;

  const env: Env = w.makeEnv({ budgetMs: 120, health: true, service });
  const calStaff = [await env.newStaff(true), await env.newStaff(true), await env.newStaff(true)];
  const noneStaff = await env.newStaff(false);
  const allStaff = [...calStaff, noneStaff];
  const visits: Visit[] = [];
  const disconnected = new Set<string>();
  const hour = () => 11 + Math.floor(rng() * 12);
  const when = (h: number) => {
    const s = w.slot(h);
    return { startsAt: s, endsAt: new Date(Date.parse(s) + 3600_000).toISOString() };
  };
  const live = () => visits.filter((v) => !v.cancelled);

  async function queueFault(): Promise<void> {
    if (rng() >= profile.faultP) return;
    const kind = pick(profile.faults);
    const op = pick<Operation>(profile.ops ?? ["create", "get", "patch", "delete"]);
    if (kind === "slow") env.fake.slowNext(op, 200);
    else if (kind === "late") env.fake.landLateNext(op, 200);
    else env.fake.failNext(op, kind);
  }

  // ---- snapshots for INV-6, status for INV-5, model for INV-3
  let ledgerBefore = new Map<string, RowKey>();
  const ledgerNow = async (): Promise<Map<string, RowKey>> => {
    const out = new Map<string, RowKey>();
    if (visits.length === 0) return out;
    const { data } = await db.from("calendar_events").select("id, appointment_id, seq, calendar_id, event_id, state").in("appointment_id", visits.map((v) => v.id));
    for (const r of (data ?? []) as Array<RowKey & { id: string }>) out.set(r.id, r);
    return out;
  };
  const statuses = async (): Promise<Map<string, { status: string; staff_id: string; starts_at: string }>> => {
    const out = new Map<string, { status: string; staff_id: string; starts_at: string }>();
    if (visits.length === 0) return out;
    const { data } = await db.from("appointments").select("id, status, staff_id, starts_at").in("id", visits.map((v) => v.id));
    for (const r of (data ?? []) as Array<{ id: string; status: string; staff_id: string; starts_at: string }>) out.set(r.id, r);
    return out;
  };

  async function checkAfterAction(label: string): Promise<void> {
    const now = await ledgerNow();
    for (const [id, before] of ledgerBefore) {
      const after = now.get(id);
      if (!after) fail(`INV-6 after ${label}: ledger row ${id} disappeared`);
      else {
        if (after.appointment_id !== before.appointment_id || after.seq !== before.seq || after.calendar_id !== before.calendar_id || after.event_id !== before.event_id)
          fail(`INV-6 after ${label}: ledger row ${id} changed its identity`);
        if ((before.state === "gone" || before.state === "released") && after.state !== before.state) fail(`INV-6 after ${label}: ledger row ${id} went from ${before.state} to ${after.state}`);
      }
    }
    ledgerBefore = now;
    const st = await statuses();
    for (const v of visits) {
      const s = st.get(v.id);
      if (!s) continue;
      seen.set(v.id, s.status);
      if (!v.cancelled && (s.staff_id !== v.staffId || Date.parse(s.starts_at) !== Date.parse(v.startsAt)))
        fail(`INV-3 after ${label}: visit ${v.id} is with ${s.staff_id} at ${s.starts_at}, the last accepted move says ${v.staffId} at ${v.startsAt}`);
    }
    // INV-1 at every moment: an event of ours in the fake has a live ledger row for it.
    const prefixes = visits.map((v) => hexOf(v.id));
    for (const p of prefixes)
      for (const { calendarId, event } of env.fake.eventsWithPrefix(p)) {
        const row = [...now.values()].find((r) => r.calendar_id === calendarId && r.event_id === event.id);
        if (!row || !LIVE.includes(row.state)) fail(`INV-1 after ${label}: event ${event.id} on ${calendarId} has no live ledger row (${row?.state ?? "none"})`);
      }
  }

  /** Holds and confirms a new visit; the confirm may meet an unclear answer first. */
  async function newVisit(staffId: string): Promise<void> {
    const t = when(hour());
    await queueFault();
    const h = await holdVisit(env.deps(), { tenantId: w.tenantId, staffId, appointmentTypeId: w.typeId, startsAt: t.startsAt });
    if (!h.ok) return;
    visits.push({ id: h.id, staffId, ...t, cancelled: false });
    seen.set(h.id, "held");
    if (rng() < (profile.createFaultP ?? 0)) env.fake.failNext("create", pick<Fault>(["unknown_before_apply", "unknown_after_apply", "unknown_before_apply"]));
    else await queueFault();
    await confirmVisit(env.deps(), w.tenantId, h.id);
  }

  // ---- actions
  async function act(name: ActionName): Promise<void> {
    const rows = live();
    switch (name) {
      case "hold": {
        if (visits.length >= 3) return;
        await newVisit(pick(allStaff));
        return;
      }
      case "moveSame":
      case "moveCal":
      case "moveNone": {
        if (rows.length === 0) return;
        const v = pick(rows);
        const staffId = name === "moveSame" ? v.staffId : name === "moveNone" ? noneStaff : pick(calStaff);
        const t = when(hour());
        await queueFault();
        const r = await moveVisit(env.deps(), { tenantId: w.tenantId, id: v.id, startsAt: t.startsAt, staffId, expectedStartsAt: v.startsAt });
        if (r.ok) {
          v.previous = { staffId: v.staffId, startsAt: v.startsAt };
          Object.assign(v, { staffId, ...t });
        }
        return;
      }
      case "undo": {
        const v = pick(rows.filter((x) => x.previous));
        if (!v?.previous) return;
        await queueFault();
        const prev = v.previous;
        const r = await moveVisit(env.deps(), { tenantId: w.tenantId, id: v.id, startsAt: prev.startsAt, staffId: prev.staffId, expectedStartsAt: v.startsAt });
        if (r.ok) {
          Object.assign(v, { staffId: prev.staffId, startsAt: prev.startsAt, endsAt: new Date(Date.parse(prev.startsAt) + 3600_000).toISOString(), previous: undefined });
        }
        return;
      }
      case "cancel":
      case "resolveCancel": {
        if (rows.length === 0) return;
        const v = pick(rows);
        const before = (await statuses()).get(v.id)?.status;
        await queueFault();
        const r = name === "cancel" ? await cancelVisit(env.deps(), w.tenantId, v.id, "property") : await resolveVisit(env.deps(), w.tenantId, v.id, "cancel");
        await checkCancel(name, v, before, r.ok ? r.status : undefined, r.ok);
        return;
      }
      case "resolveKeep": {
        if (rows.length === 0) return;
        await queueFault();
        const v = pick(rows);
        kept.add(v.id);
        await resolveVisit(env.deps(), w.tenantId, v.id, "keep");
        kept.delete(v.id);
        return;
      }
      case "release": {
        const left = await listCalendarLeftovers(w.owner.client, w.tenantId);
        const mine = left.filter((l) => visits.some((v) => v.id === l.appointmentId));
        if (mine.length === 0) return;
        const l = pick(mine);
        // A person removes it by hand in Google Calendar and then says so.
        const row = (await db.from("calendar_events").select("calendar_id, event_id").eq("id", l.rowId).single()).data as { calendar_id: string; event_id: string };
        env.fake.calendars.get(row.calendar_id)?.delete(row.event_id);
        await releaseEvent(env.deps(), w.tenantId, l.rowId);
        return;
      }
      case "disconnect": {
        const s = pick(calStaff.filter((x) => env.connIds.has(x)));
        if (!s) return;
        await env.disconnect(s);
        disconnected.add(s);
        return;
      }
      case "reconnect": {
        const s = pick(calStaff);
        const other = rng() < 0.4;
        await env.connect(s, other ? `other-${s}-${Math.floor(rng() * 1000)}` : `cal-${s}`);
        disconnected.delete(s);
        return;
      }
      case "unavailable": {
        const s = pick(calStaff.filter((x) => env.connIds.has(x)));
        if (!s) return;
        env.fr.setUnavailable(env.connIds.get(s)!, rng() < 0.5);
        return;
      }
      case "job": {
        await queueFault();
        await env.job();
        return;
      }
      case "jobWithMove":
      case "jobWithCancel": {
        if (rows.length === 0) return;
        const v = pick(rows);
        await queueFault();
        if (name === "jobWithMove") {
          const staffId = pick(calStaff);
          const t = when(hour());
          const [, r] = await Promise.all([env.job(), moveVisit(env.deps(), { tenantId: w.tenantId, id: v.id, startsAt: t.startsAt, staffId, expectedStartsAt: v.startsAt })]);
          if (r.ok) {
            v.previous = { staffId: v.staffId, startsAt: v.startsAt };
            Object.assign(v, { staffId, ...t });
          }
        } else {
          const before = (await statuses()).get(v.id)?.status;
          const [, r] = await Promise.all([env.job(), cancelVisit(env.deps(), w.tenantId, v.id, "property")]);
          await checkCancel("cancel", v, before, r.ok ? r.status : undefined, r.ok);
        }
        return;
      }
      case "age": {
        await w.ageFast(rng() < 0.5 ? 3 : 31);
        return;
      }
    }
  }

  /** INV-5: a cancel of an allowed status answers cancelled; a refusal is only fine for a visit that was already past it. */
  async function checkCancel(name: string, v: Visit, before: string | undefined, status: string | undefined, accepted: boolean) {
    const now = (await statuses()).get(v.id)?.status;
    if (accepted) {
      if (status !== "cancelled") fail(`INV-5: ${name} of ${v.id} answered ok with status ${status}`);
      v.cancelled = true;
      return;
    }
    if (name === "resolveCancel") return; // resolve only applies to a visit that needs checking
    if (now && ALLOWED_TO_CANCEL.includes(now)) fail(`INV-5: ${name} of ${v.id} (was ${before}) was refused although the visit is ${now}`);
    if (now === "cancelled") v.cancelled = true;
  }

  // ---- the run
  const names = Object.keys({
    hold: 0, moveSame: 0, moveCal: 0, moveNone: 0, undo: 0, cancel: 0, resolveKeep: 0, resolveCancel: 0, release: 0, disconnect: 0,
    reconnect: 0, unavailable: 0, job: 0, jobWithMove: 0, jobWithCancel: 0, age: 0,
  }) as ActionName[];
  const bag = names.flatMap((n) => Array.from({ length: profile.weights[n] ?? 1 }, () => n));
  // Always start with one visit so the actions have something to work on.
  await newVisit(pick(calStaff));
  ledgerBefore = await ledgerNow();
  const trail: string[] = [];
  const t0 = Date.now();
  const times: Record<string, number> = {};
  for (let i = 0; i < ACTIONS; i += 1) {
    const name = pick(bag);
    trail.push(name);
    const ta = Date.now();
    try {
      await act(name);
    } catch (e) {
      fail(`action ${name} threw: ${(e as Error).message}`);
    }
    times[name] = (times[name] ?? 0) + Date.now() - ta;
    await Promise.all(proofChecks.splice(0));
    await checkAfterAction(`#${i} ${name}`);
  }

  const tDrain = Date.now();
  // ---- drain: faults off, late writes landed, every calendar back, then the job until nothing moves
  env.fake.clearFaults();
  await sleep(250);
  for (const [s, c] of env.connIds) if (calStaff.includes(s)) env.fr.setUnavailable(c, false);
  await w.ageFast(31);
  for (let i = 0; i < 4; i += 1) {
    const r = await env.job();
    if (r.steps.booking + r.steps.upkeep + r.steps.adopt + r.flagged + r.agedOut === 0 && !r.leftOver) break;
  }
  await w.ageFast(31); // whatever the passes above started waiting for (a wait, an age) is over now
  await env.job();
  await env.job();
  await Promise.all(proofChecks.splice(0));
  await checkAfterAction("drain");

  if (process.env.PROPERTY_TIMING) process.stderr.write(`seed ${seed}: actions ${tDrain - t0} ms, drain ${Date.now() - tDrain} ms ${JSON.stringify(times)} ${trail.join(",")}
`);
  // ---- INV-4 and INV-7
  const st = await statuses();
  const { data: rowData } = await db.from("calendar_events").select("*").in("appointment_id", visits.map((v) => v.id));
  const rowsAll = (rowData ?? []) as Array<{ id: string; appointment_id: string; connection_id: string; calendar_id: string; event_id: string; state: string; gone_reason: string | null; needs_person: boolean; seen_starts_at: string | null; seen_ends_at: string | null }>;
  const currentOf = new Map<string, string | null>();
  for (const v of visits) currentOf.set(v.id, ((await db.from("appointments").select("current_event").eq("id", v.id).single()).data as { current_event: string | null }).current_event);
  const healthyConns = new Set(env.connIds.values());
  for (const v of visits) {
    const s = st.get(v.id)!;
    if (s.status === "pending_external") fail(`INV-4: visit ${v.id} is still pending_external after the drain`);
  }
  for (const r of rowsAll.filter((x) => LIVE.includes(x.state))) {
    const v = visits.find((x) => x.id === r.appointment_id)!;
    const s = st.get(v.id)!;
    const isCurrent = currentOf.get(v.id) === r.id;
    const wanted = isCurrent && ["confirmed", "pending_external", "held", "reconciliation_required"].includes(s.status);
    const row = await db.from("appointments").select("starts_at, ends_at").eq("id", v.id).single();
    const times = row.data as { starts_at: string; ends_at: string };
    const converged = r.state === "exists" && r.seen_starts_at !== null && Date.parse(r.seen_starts_at) === Date.parse(times.starts_at) && Date.parse(r.seen_ends_at ?? "") === Date.parse(times.ends_at);
    if (!healthyConns.has(r.connection_id) && !r.needs_person && !converged) fail(`INV-4: live row ${r.id} on an unhealthy connection is neither converged nor needs_person`);
    if (healthyConns.has(r.connection_id)) {
      if (wanted && !converged && !r.needs_person) fail(`INV-4: wanted row ${r.id} (${s.status}) is neither converged nor needs_person`);
      if (!wanted && !r.needs_person) fail(`INV-4: left-behind row ${r.id} on a healthy connection is still live (${r.state})`);
    }
  }
  const healthyCals = new Set([...env.connIds.keys()].map((st2) => env.calOf(st2)));
  for (const v of visits) {
    const s = st.get(v.id)!;
    // An event whose row asks a person (left behind and refused or unreachable) is allowed to remain: a person was asked.
    const ended = ["cancelled", "failed"].includes(s.status);
    const asked = new Set(rowsAll.filter((r) => r.appointment_id === v.id && r.needs_person && LIVE.includes(r.state) && (ended || r.id !== currentOf.get(v.id))).map((r) => r.event_id));
    const dump = () => `staff ${s.staff_id.slice(-6)} calendar ${env.connIds.has(s.staff_id) ? env.calOf(s.staff_id).slice(-6) : "none"} current ${String(currentOf.get(v.id)).slice(0, 8)} ledger ${JSON.stringify(rowsAll.filter((r) => r.appointment_id === v.id).map((r) => [r.id.slice(0, 8), r.event_id.slice(-2), r.calendar_id.slice(-6), r.state, r.gone_reason, r.needs_person, healthyConns.has(r.connection_id)]))}`;
    const events = env.fake.eventsWithPrefix(hexOf(v.id)).filter((e) => healthyCals.has(e.calendarId) && !asked.has(e.event.id));
    const current = rowsAll.find((r) => r.id === currentOf.get(v.id));
    if (ended && events.length > 0) fail(`INV-7: ${s.status} visit ${v.id} still has ${events.length} event(s) on a healthy calendar; ${dump()}`);
    // A confirmed visit with a person whose calendar is healthy has exactly one event, unless its row asks a person.
    const personHealthy = env.connIds.has(s.staff_id);
    // (The database derives "needs a person" for a confirmed visit whose current row is gone because it was refused or never sent.)
    const rowAsks = current && ((LIVE.includes(current.state) && (current.needs_person || !healthyConns.has(current.connection_id))) || (current.state === "gone" && ["refused", "never_sent"].includes(current.gone_reason ?? "")));
    // (A visit confirmed while its person had no connection never had a row; it gets one when it is next moved.)
    if (s.status === "confirmed" && personHealthy && current && !rowAsks && events.length !== 1) fail(`INV-7: confirmed visit ${v.id} has ${events.length} events on healthy calendars; ${dump()}`);
  }
  if (failures.length > 0) failures.push(`actions: ${trail.join(",")}`);
  return failures;
}

describe.each(PROFILES)("%s", (_name, profile) => {
  const index = PROFILES.findIndex(([n]) => n === _name) + 1;
  const seeds = ONLY_SEED !== null ? [ONLY_SEED] : Array.from({ length: RUNS }, (_, i) => index * 1000 + i + 1);
  it(
    `${seeds.length} seeded runs: INV-1 to INV-7 hold`,
    async () => {
      const bad: string[] = [];
      for (const seed of seeds) {
        const failures = await runOne(seed, profile);
        if (failures.length > 0) bad.push(`seed ${seed} (PROPERTY_SEED=${seed}): ${failures.join(" | ")}`);
        if (bad.length >= 3) break;
      }
      expect(bad, bad.join("\n")).toEqual([]);
    },
    3_600_000,
  );
});
