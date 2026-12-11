import { Temporal } from "temporal-polyfill";
import { normalizePhone } from "@/lib/format";
import { isCallerKind, type GateDecision, type GateInput } from "./types";

/**
 * The one ordered gate every text passes (decision S4, "Where the logic lives"). Pure: the clock is passed in and
 * everything it needs arrives on the job, so the order is testable and nothing else decides whether a text goes.
 *
 * Order, first failure wins:
 *   1 policy      the kind may go to this recipient from this sender
 *   2 current     caller texts: the visit has not changed since enqueue and has not started
 *   3 recipient   a real E.164 number, not withheld
 *   4 consent     owner: verified phone with consent; caller: consent given on THIS visit's call (SQL matches it, the
 *                 gate takes the answer: `private.caller_consent_for`, proved by pgTAP 008)
 *   5 suppressed  the recipient replied STOP (or hit error 21610) for this sender
 *   6 quiet hours caller texts only: 8 am to 9 pm tenant time, otherwise hold until 8 am
 *   7 sender      the sender for this scope is `ready`
 *   8 transport   keys present and TEXTS_LIVE=on, otherwise the row waits as `not_set_up`
 */

export const QUIET_START_HOUR = 21;
export const QUIET_END_HOUR = 8;
/** A row that waits for texting to go live is looked at again after this long. */
export const NOT_SET_UP_RECHECK_MS = 10 * 60 * 1000;

/** When a held caller text may go: 8 am local, today if it is before 8 am, else tomorrow. Null if sendable now. */
export function quietHoursUntil(now: Date, timeZone: string): Date | null {
  const local = Temporal.Instant.fromEpochMilliseconds(now.getTime()).toZonedDateTimeISO(timeZone);
  if (local.hour >= QUIET_END_HOUR && local.hour < QUIET_START_HOUR) return null;
  const day = local.hour < QUIET_END_HOUR ? local : local.add({ days: 1 });
  const start = day.with({ hour: QUIET_END_HOUR, minute: 0, second: 0, millisecond: 0, microsecond: 0, nanosecond: 0 });
  return new Date(start.epochMilliseconds);
}

export function decideText(input: GateInput): GateDecision {
  const { job, now } = input;
  const caller = isCallerKind(job.kind);

  // 1. policy: owner kinds go from the platform sender, caller kinds from the business's own sender.
  if (caller !== (job.sender.scope === "tenant")) return { kind: "skip", reason: "not_allowed" };

  // 2. still current (caller texts only).
  if (caller) {
    const v = job.visit;
    if (!v) return { kind: "skip", reason: "superseded" };
    // The version is the visit start and its cancelled flag: a move, a cancel or a re-book since enqueue changes it.
    if (v.versionAtEnqueue !== v.currentVersion) return { kind: "skip", reason: "superseded" };
    if (Date.parse(v.startsAt) <= now.getTime()) return { kind: "skip", reason: "too_late" };
  }

  // 3. recipient.
  if (job.withheld || !job.toE164 || normalizePhone(job.toE164) !== job.toE164) {
    return { kind: "skip", reason: "bad_number" };
  }

  // 4. consent. The code text asks for the proof, so it needs none; a stopped phone is handled by step 5.
  if (job.kind !== "verify_code") {
    const ownerOk = job.memberPhoneState === "verified" || job.memberPhoneState === "stopped";
    if (!caller && !ownerOk) return { kind: "skip", reason: "no_consent" };
    if (!job.consentGranted) return { kind: "skip", reason: "no_consent" };
  }

  // 5. suppressed.
  if (job.suppressed || job.memberPhoneState === "stopped") return { kind: "skip", reason: "opted_out" };

  // 6. quiet hours (caller texts only; an owner's urgent text is never held).
  if (caller) {
    const until = quietHoursUntil(now, job.tenantTimezone);
    if (until) return { kind: "hold", until, reason: "quiet_hours" };
  }

  // 7. sender ready.
  if (job.sender.state !== "ready") return { kind: "skip", reason: "sender_not_ready" };

  // 8. transport.
  if (!input.transportReady) {
    return { kind: "hold", until: new Date(now.getTime() + NOT_SET_UP_RECHECK_MS), reason: "not_set_up" };
  }
  return { kind: "send" };
}
