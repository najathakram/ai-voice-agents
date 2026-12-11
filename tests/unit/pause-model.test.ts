import { describe, expect, it } from "vitest";
import { pauseMessage, parseHistory, parseIds, parseOk, parsePauseNow, parsePauseState, parseRoutingRow, parseScheduled } from "@/modules/pause/model";

describe("pause answers", () => {
  it("parses the state a member reads", () => {
    const s = parsePauseState({
      paused: true, kind: "scheduled", until: "2026-12-27T05:00:00+00:00", pause_id: "p1", since: "2026-12-24T05:00:00+00:00",
      voicemail_number: "+15550100123", timezone: "America/New_York", now: "2026-12-25T10:00:00+00:00", next: null,
    });
    expect(s).toMatchObject({ paused: true, kind: "scheduled", voicemailNumber: "+15550100123", next: null });
  });

  it("does not guess from an error or a shape it does not know", () => {
    expect(parsePauseState({ error: "not_found" })).toBeNull();
    expect(parsePauseState(null)).toBeNull();
    expect(parseRoutingRow({ adapter_status: "maybe" })).toBeNull();
  });

  it("maps not_found to forbidden and keeps the other codes", () => {
    expect(parsePauseNow({ error: "not_found" })).toEqual({ ok: false, code: "forbidden" });
    expect(parsePauseNow({ error: "needs_voicemail_number" })).toEqual({ ok: false, code: "needs_voicemail_number" });
    expect(parseIds({ error: "expired" })).toEqual({ ok: false, code: "expired" });
    expect(parseScheduled({ error: "invalid", field: "last_day" })).toEqual({ ok: false, code: "invalid", field: "last_day" });
    expect(parseScheduled({ error: "overlaps" })).toEqual({ ok: false, code: "overlaps" });
    expect(parseOk({ error: "in_progress" })).toEqual({ ok: false, code: "in_progress" });
    expect(parseOk("garbage")).toEqual({ ok: false, code: "failed" });
  });

  it("reads the ids a resume ended, for Undo", () => {
    expect(parseIds({ ok: true, ids: ["a", "b"] })).toEqual({ ok: true, ids: ["a", "b"] });
    expect(parsePauseNow({ ok: true, id: "x", already: false })).toEqual({ ok: true, id: "x", already: false });
  });

  it("history rows keep who and when", () => {
    const h = parseHistory([{ id: 4, at: "2026-12-11T15:00:00+00:00", action: "pause.started", actor_kind: "user", actor_email: "owner@synthetic.test", first_day: null, last_day: null }]);
    expect(h).toEqual([{ id: 4, at: "2026-12-11T15:00:00+00:00", action: "pause.started", actorKind: "user", actorEmail: "owner@synthetic.test", firstDay: null, lastDay: null }]);
    expect(parseHistory("nope")).toEqual([]);
  });

  it("every failure is said in plain words, with no dashes and no raw codes", () => {
    for (const code of ["forbidden", "needs_voicemail_number", "invalid", "too_long", "too_many", "overlaps", "expired", "in_progress", "failed"] as const) {
      const m = pauseMessage(code);
      expect(m.length).toBeGreaterThan(10);
      expect(m).not.toMatch(/[–—]/);
      expect(m).not.toMatch(/_/);
    }
  });
});
