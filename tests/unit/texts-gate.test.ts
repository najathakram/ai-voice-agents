import { describe, expect, it } from "vitest";
import { decideText, quietHoursUntil } from "@/modules/texts/gate";
import { makeCallerJob, makeOwnerJob, NOON } from "../support/fake-sms";

const ok = (job = makeCallerJob(), now = NOON) => decideText({ now, job, transportReady: true });

describe("decideText: the one ordered gate", () => {
  it("sends a caller confirmation that passes every step", () => {
    expect(ok()).toEqual({ kind: "send" });
  });

  it("order: no consent beats quiet hours", () => {
    const night = new Date("2026-12-10T05:00:00.000Z"); // midnight in New York
    expect(decideText({ now: night, job: makeCallerJob({ consentGranted: false }), transportReady: true })).toEqual({ kind: "skip", reason: "no_consent" });
    // And with consent the same hour is held, not skipped.
    expect(decideText({ now: night, job: makeCallerJob(), transportReady: true }).kind).toBe("hold");
  });

  // Which consent row covers which visit is decided in SQL (private.caller_consent_for: the visit's own conversation
  // or call, for that number; pgTAP 008 proves an older call does not cover a new visit). The gate takes its answer.
  it("consent from an older call does not cover a new visit", () => {
    expect(ok(makeCallerJob({ consentGranted: false }))).toEqual({ kind: "skip", reason: "no_consent" });
  });

  it("2026-03-08 07:30 America/New_York holds until 08:00 local", () => {
    const now = new Date("2026-03-08T11:30:00.000Z"); // 07:30 EDT, the morning clocks went forward
    const d = decideText({ now, job: makeCallerJob({ visit: { ...makeCallerJob().visit!, startsAt: "2026-03-09T14:00:00.000Z" } }), transportReady: true });
    expect(d).toEqual({ kind: "hold", until: new Date("2026-03-08T12:00:00.000Z"), reason: "quiet_hours" });
  });

  it("holds from 9 pm until 8 am the next morning and sends at 8 am sharp", () => {
    expect(quietHoursUntil(new Date("2026-12-11T02:00:00.000Z"), "America/New_York")).toEqual(new Date("2026-12-11T13:00:00.000Z"));
    expect(quietHoursUntil(new Date("2026-12-10T13:00:00.000Z"), "America/New_York")).toBeNull();
    expect(quietHoursUntil(new Date("2026-12-11T01:59:59.000Z"), "America/New_York")).toBeNull();
  });

  it("withheld and non E.164 skip bad_number", () => {
    expect(ok(makeCallerJob({ withheld: true }))).toEqual({ kind: "skip", reason: "bad_number" });
    expect(ok(makeCallerJob({ toE164: "5125550142" }))).toEqual({ kind: "skip", reason: "bad_number" });
    expect(ok(makeCallerJob({ toE164: null }))).toEqual({ kind: "skip", reason: "bad_number" });
  });

  it("owner urgent never held at 23:00", () => {
    const late = new Date("2026-12-11T04:00:00.000Z"); // 23:00 in New York
    expect(decideText({ now: late, job: makeOwnerJob(), transportReady: true })).toEqual({ kind: "send" });
  });

  it("visit start passed skips too_late", () => {
    const after = new Date("2026-12-18T15:00:00.000Z");
    expect(decideText({ now: after, job: makeCallerJob(), transportReady: true })).toEqual({ kind: "skip", reason: "too_late" });
  });

  it("a visit that changed since enqueue skips superseded", () => {
    const base = makeCallerJob();
    expect(ok(makeCallerJob({ visit: { ...base.visit!, currentVersion: base.visit!.versionAtEnqueue + 1 } }))).toEqual({ kind: "skip", reason: "superseded" });
    expect(ok(makeCallerJob({ visit: null }))).toEqual({ kind: "skip", reason: "superseded" });
  });

  it("suppressed skips opted_out, and a stopped owner phone too", () => {
    expect(ok(makeCallerJob({ suppressed: true }))).toEqual({ kind: "skip", reason: "opted_out" });
    expect(ok(makeOwnerJob({ memberPhoneState: "stopped" }))).toEqual({ kind: "skip", reason: "opted_out" });
  });

  it("an unverified owner phone gets no urgent text but does get its code", () => {
    expect(ok(makeOwnerJob({ memberPhoneState: "unverified" }))).toEqual({ kind: "skip", reason: "no_consent" });
    const code = makeOwnerJob({ kind: "verify_code", memberPhoneState: "unverified", consentGranted: false, vars: { ...makeOwnerJob().vars, code: "123456" } });
    expect(ok(code)).toEqual({ kind: "send" });
  });

  it("a sender that is not ready skips, and a missing transport holds as not_set_up", () => {
    expect(ok(makeCallerJob({ sender: { scope: "tenant", state: "pending", messagingServiceSid: "MG1" } }))).toEqual({ kind: "skip", reason: "sender_not_ready" });
    const d = decideText({ now: NOON, job: makeCallerJob(), transportReady: false });
    expect(d.kind).toBe("hold");
    if (d.kind === "hold") expect(d.reason).toBe("not_set_up");
  });

  it("policy: an owner kind from a tenant sender, or a caller kind from the platform sender, is not allowed", () => {
    expect(ok(makeOwnerJob({ sender: { scope: "tenant", state: "ready", messagingServiceSid: "MG1" } }))).toEqual({ kind: "skip", reason: "not_allowed" });
    expect(ok(makeCallerJob({ sender: { scope: "platform", state: "ready", messagingServiceSid: "MG1" } }))).toEqual({ kind: "skip", reason: "not_allowed" });
  });
});
