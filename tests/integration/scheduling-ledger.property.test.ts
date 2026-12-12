/**
 * Scheduling, property tests (rewritten for P26 on the desired-state reconciler): seeded random interleavings of timeouts,
 * 5xx, 401/403, disconnect and reconnect, unavailable calendars, owner actions and PEOPLE EDITING GOOGLE CALENDAR against
 * the fake calendar, then every invariant of the decision (section "Invariants"):
 *
 *   INV-1 findable  every event in the fake that belongs to one of our visits has the id of a generation the row has
 *                   reached (never ahead of the row), at every moment
 *   INV-2 proof     a visit that becomes confirmed by the record function has its event in the fake with its times
 *   INV-3 no revert a visit's person and times are those of the last accepted move (or its hold)
 *   INV-4 bounded   after the drain nothing is pending_external; every live visit on a usable connection with no ask is
 *                   in sync (synced version = version) and its event shows the row's times
 *   INV-5 cancel    a cancel or resolve-cancel of an allowed status answers `cancelled`
 *   INV-6 ids       an event id is never created twice on one calendar, the generation never goes down, and the synced
 *                   version never passes the version
 *   INV-7 one event after the drain each confirmed visit on a usable connection with no ask has exactly one event, and no
 *                   cancelled or failed visit on a usable connection has one
 *   INV-7b strays   after the drain no event of ours survives on a calendar we can still write to when the visit is no
 *                   longer assigned to it (a create that timed out but was applied is looked up and deleted); confirmed,
 *                   completed and no_show visits are all checked (P7 finishes visits, P26-F1)
 *
 * The seed is printed in the failure message; `PROPERTY_SEED=<n>` replays one run, `PROPERTY_RUNS=<n>` sets the runs per
 * test (default 10: seven tests, 70 runs). Each test (P1 to P7) uses a different fault profile and asserts them all.
 */
import { describe, expect, it } from "vitest";
import { answerCard, cancelVisit, confirmVisit, holdVisit, moveVisit, resolveVisit } from "@/modules/scheduling/book";
import { watchConfirmations } from "../support/confirm-proof";
import { type Fault, type Operation } from "../support/fake-calendar";
import { ownerSql } from "../support/owner-sql";
import { db, defineWorld, hexOf, sleep, type Env } from "../support/scheduling-world";

const w = defineWorld("sched-property", { firstDay: 10, horizonDays: 180 });
const RUNS = Number(process.env.PROPERTY_RUNS ?? 10);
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
  | "hold" | "moveSame" | "moveCal" | "moveNone" | "undo" | "cancel" | "resolveKeep" | "resolveCancel" | "answer"
  | "disconnect" | "reconnect" | "unavailable" | "job" | "jobWithMove" | "jobWithCancel" | "age" | "personDrags" | "personDeletes" | "finish";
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
  ["P6 people: edits and deletes in Google, reconnects and answers", { faultP: 0.4, faults: ALL_FAULTS, weights: { personDrags: 4, personDeletes: 3, answer: 4, reconnect: 3, moveCal: 3 } }],
  ["P7 one event: heavy on timeouts and moves, then repeated jobs", { faultP: 0.6, faults: ["late", "unknown_after_apply", "slow", "forbidden"], weights: { moveCal: 4, moveNone: 2, undo: 3, jobWithMove: 3, job: 3, finish: 2 } }],
];

interface Visit {
  id: string;
  staffId: string;
  startsAt: string;
  endsAt: string;
  previous?: { staffId: string; startsAt: string };
  cancelled: boolean;
}

interface Row {
  id: string;
  status: string;
  staff_id: string;
  starts_at: string;
  ends_at: string;
  calendar_event_gen: number;
  sync_version: number;
  synced_version: number | null;
  sync_problem: string | null;
  calendar_connection_id: string | null;
}

const ALLOWED_TO_CANCEL = ["held", "pending_external", "confirmed", "reconciliation_required"];
const COLUMNS = "id, status, staff_id, starts_at, ends_at, calendar_event_gen, sync_version, synced_version, sync_problem, calendar_connection_id";

async function runOne(seed: number, profile: Profile): Promise<string[]> {
  const rng = mulberry32(seed);
  const pick = <T,>(xs: readonly T[]): T => xs[Math.floor(rng() * xs.length)]!;
  const failures: string[] = [];
  const fail = (msg: string) => failures.push(msg);

  // INV-2 is checked where a visit becomes confirmed (tests/support/confirm-proof.ts).
  const seen = new Map<string, string>();
  const { service, proofChecks } = watchConfirmations({ db, getEnv: () => env, seen, fail });

  const env: Env = w.makeEnv({ budgetMs: 120, health: true, service });
  env.fake.strictIds = true; // like Google: the id of a deleted event is never usable again
  const calStaff = [await env.newStaff(true), await env.newStaff(true), await env.newStaff(true)];
  const noneStaff = await env.newStaff(false);
  const allStaff = [...calStaff, noneStaff];
  const visits: Visit[] = [];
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

  const rows = async (): Promise<Map<string, Row>> => {
    const out = new Map<string, Row>();
    if (visits.length === 0) return out;
    const { data } = await db.from("appointments").select(COLUMNS).in("id", visits.map((v) => v.id));
    for (const r of (data ?? []) as Row[]) out.set(r.id, r);
    return out;
  };
  const statuses = async () => rows();

  // ---- snapshots for INV-6 (the generation only goes up), INV-3 (no revert) and INV-1 (findable)
  const genBefore = new Map<string, number>();
  async function checkAfterAction(label: string): Promise<void> {
    const now = await rows();
    for (const v of visits) {
      const s = now.get(v.id);
      if (!s) continue;
      seen.set(v.id, s.status === "confirmed" ? (seen.get(v.id) ?? "confirmed") : s.status);
      const before = genBefore.get(v.id) ?? 0;
      if (s.calendar_event_gen < before) fail(`INV-6 after ${label}: visit ${v.id} went from generation ${before} to ${s.calendar_event_gen}`);
      genBefore.set(v.id, s.calendar_event_gen);
      if (s.synced_version !== null && s.synced_version > s.sync_version) fail(`INV-6 after ${label}: visit ${v.id} synced version ${s.synced_version} is past its version ${s.sync_version}`);
      if (!v.cancelled && (s.staff_id !== v.staffId || Date.parse(s.starts_at) !== Date.parse(v.startsAt)))
        fail(`INV-3 after ${label}: visit ${v.id} is with ${s.staff_id} at ${s.starts_at}, the last accepted move says ${v.staffId} at ${v.startsAt}`);
      for (const { calendarId, event } of env.fake.eventsWithPrefix(hexOf(v.id))) {
        const gen = Number.parseInt(event.id.slice(32), 16);
        if (!(gen <= s.calendar_event_gen)) fail(`INV-1 after ${label}: event ${event.id} on ${calendarId} is generation ${gen}, ahead of the row's ${s.calendar_event_gen}`);
      }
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
    const rowsLive = live();
    switch (name) {
      case "hold": {
        if (visits.length >= 3) return;
        await newVisit(pick(allStaff));
        return;
      }
      case "moveSame":
      case "moveCal":
      case "moveNone": {
        if (rowsLive.length === 0) return;
        const v = pick(rowsLive);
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
        const v = pick(rowsLive.filter((x) => x.previous));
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
        if (rowsLive.length === 0) return;
        const v = pick(rowsLive);
        const before = (await statuses()).get(v.id)?.status;
        await queueFault();
        const r = name === "cancel" ? await cancelVisit(env.deps(), w.tenantId, v.id, "property") : await resolveVisit(env.deps(), w.tenantId, v.id, "cancel");
        await checkCancel(name, v, before, r.ok ? r.status : undefined, r.ok);
        return;
      }
      case "resolveKeep": {
        if (rowsLive.length === 0) return;
        await queueFault();
        await resolveVisit(env.deps(), w.tenantId, pick(rowsLive).id, "keep");
        return;
      }
      case "answer": {
        const asked = [...(await statuses()).values()].filter((r) => r.sync_problem && ["edited_in_google", "removed_in_google", "duplicate"].includes(r.sync_problem) && live().some((v) => v.id === r.id));
        if (asked.length === 0) return;
        const r = pick(asked);
        await answerCard(env.deps(), w.tenantId, r.id, pick(["put_back", "put_back", "keep"] as const));
        return;
      }
      case "personDrags":
      case "personDeletes": {
        const evs = visits.flatMap((v) => env.fake.eventsWithPrefix(hexOf(v.id)));
        if (evs.length === 0) return;
        const { calendarId, event } = pick(evs);
        if (name === "personDeletes") env.fake.remove(calendarId, event.id);
        else env.fake.drag(calendarId, event.id, new Date(Date.parse(event.startsAt) + 3 * 3600_000).toISOString(), new Date(Date.parse(event.endsAt) + 3 * 3600_000).toISOString());
        return;
      }
      case "disconnect": {
        const s = pick(calStaff.filter((x) => env.connIds.has(x)));
        if (!s) return;
        await env.disconnect(s);
        return;
      }
      case "reconnect": {
        const s = pick(calStaff);
        const other = rng() < 0.4;
        await env.connect(s, other ? `other-${s}-${Math.floor(rng() * 1000)}` : `cal-${s}`);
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
        if (rowsLive.length === 0) return;
        const v = pick(rowsLive);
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
      case "finish": {
        // The product finishes only a visit whose time has come, which a run of seconds cannot reach. The status is set as the
        // finish function leaves it (no version change), so INV-7b can be checked on completed and no_show visits too.
        const now = await statuses();
        const open = rowsLive.filter((x) => now.get(x.id)?.status === "confirmed");
        if (open.length === 0) return;
        const outcome = pick(["completed", "no_show"] as const);
        ownerSql(`select set_config('app.appointment_write', 'on', true); update public.appointments set status = '${outcome}', finished_at = now() where id = '${pick(open).id}' and status = 'confirmed';`);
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
    hold: 0, moveSame: 0, moveCal: 0, moveNone: 0, undo: 0, cancel: 0, resolveKeep: 0, resolveCancel: 0, answer: 0, disconnect: 0,
    reconnect: 0, unavailable: 0, job: 0, jobWithMove: 0, jobWithCancel: 0, age: 0, personDrags: 0, personDeletes: 0, finish: 0,
  }) as ActionName[];
  const bag = names.flatMap((n) => Array.from({ length: profile.weights[n] ?? (n === "finish" ? 0 : 1) }, () => n));
  // Always start with one visit so the actions have something to work on.
  await newVisit(pick(calStaff));
  await Promise.all(proofChecks.splice(0));
  const trail: string[] = [];
  for (let i = 0; i < ACTIONS; i += 1) {
    const name = pick(bag);
    trail.push(name);
    try {
      await act(name);
    } catch (e) {
      fail(`action ${name} threw: ${(e as Error).message}`);
    }
    await Promise.all(proofChecks.splice(0));
    await checkAfterAction(`#${i} ${name}`);
  }

  // ---- drain: faults off, late writes landed, every calendar back, then the job once a minute until the decision's bound has passed
  env.fake.clearFaults();
  await sleep(250);
  for (const [s, c] of env.connIds) if (calStaff.includes(s)) env.fr.setUnavailable(c, false);
  await w.minutes(env, 14);
  await Promise.all(proofChecks.splice(0));
  await checkAfterAction("drain");

  // ---- INV-4, INV-6 (ids) and INV-7
  const st = await statuses();
  const created = new Set<string>();
  for (const [cal, id] of env.fake.everCreated) {
    const key = `${cal}|${id}`;
    if (visits.some((v) => id.startsWith(hexOf(v.id))) && created.has(key)) fail(`INV-6: event id ${id} was created twice on ${cal}`);
    created.add(key);
  }
  const usable = new Set(env.connIds.values());
  for (const v of visits) {
    const s = st.get(v.id)!;
    if (s.status === "pending_external") fail(`INV-4: visit ${v.id} is still pending_external after the drain`);
    const onUsable = s.calendar_connection_id !== null && usable.has(s.calendar_connection_id);
    const asked = s.sync_problem !== null && s.sync_problem !== "stale";
    // INV-7b: no event of ours survives on a calendar we can still write to when the visit is no longer assigned to it
    // (a copy whose create timed out but was applied is looked up and deleted, never assumed absent: L-027).
    const dead = ["cancelled", "failed", "expired"].includes(s.status);
    // completed and no_show are live for the calendar (their event stays, and they may return to confirmed), so they are checked like confirmed.
    if (dead || (["confirmed", "completed", "no_show"].includes(s.status) && !asked && (s.calendar_connection_id === null || (onUsable && s.synced_version === s.sync_version)))) {
      const assigned = s.calendar_connection_id
        ? env.fr.scopedCalendarId(s.calendar_connection_id, ((await db.from("calendar_connections").select("provider_calendar_id").eq("id", s.calendar_connection_id).single()).data as { provider_calendar_id: string }).provider_calendar_id)
        : null;
      const usableCalendars = new Set([...env.connIds].map(([staff, connection]) => env.fr.scopedCalendarId(connection, env.calendarOfStaff.get(staff)!)));
      const strays = env.fake.eventsWithPrefix(hexOf(v.id)).filter((e) => e.calendarId !== assigned && usableCalendars.has(e.calendarId));
      if (strays.length > 0) fail(`INV-7b: visit ${v.id} (${s.status}, gen ${s.calendar_event_gen}) still has ${strays.length} event(s) on calendars it is no longer assigned to: ${JSON.stringify(strays.map((e) => [e.calendarId.slice(-8), e.event.id.slice(-2)]))}`);
    }
    if (!onUsable || asked) continue;
    const conn = (await db.from("calendar_connections").select("provider_calendar_id").eq("id", s.calendar_connection_id!).single()).data as { provider_calendar_id: string };
    const where = env.fr.scopedCalendarId(s.calendar_connection_id!, conn.provider_calendar_id);
    const events = env.fake.eventsWithPrefix(hexOf(v.id)).filter((e) => e.calendarId === where);
    const dump = `status ${s.status} gen ${s.calendar_event_gen} version ${s.sync_version}/${s.synced_version} problem ${s.sync_problem} events ${JSON.stringify(events.map((e) => [e.event.id.slice(-2), e.event.startsAt]))} row ${s.starts_at}`;
    if (["cancelled", "failed", "expired"].includes(s.status)) {
      if (events.length > 0) fail(`INV-7: ${s.status} visit ${v.id} still has ${events.length} event(s) on its usable calendar; ${dump}`);
      continue;
    }
    if (s.status === "confirmed") {
      if (s.synced_version !== s.sync_version) fail(`INV-4: confirmed visit ${v.id} on a usable connection is not in sync after the drain; ${dump}`);
      if (events.length !== 1) fail(`INV-7: confirmed visit ${v.id} has ${events.length} events on its usable calendar; ${dump}`);
      else if (Date.parse(events[0]!.event.startsAt) !== Date.parse(s.starts_at)) fail(`INV-4: confirmed visit ${v.id}'s event shows ${events[0]!.event.startsAt}, the row says ${s.starts_at}; ${dump}`);
    }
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
