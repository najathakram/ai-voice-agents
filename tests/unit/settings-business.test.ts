import { describe, expect, it } from "vitest";
import {
  businessMessage,
  normalizeVoicemail,
  parseSaveAnswer,
  voicemailForInput,
  SAVED_MESSAGE,
  UNDONE_MESSAGE,
  VOICEMAIL_FORMAT_MESSAGE,
} from "@/modules/settings/business";
import { TIMEZONE_CHOICES, timezoneOptions } from "@/modules/settings/timezones";

describe("normalizeVoicemail", () => {
  it("turns what people type into E.164 and keeps E.164 as it is", () => {
    expect(normalizeVoicemail("(555) 010-0123")).toEqual({ ok: true, value: "+15550100123" });
    expect(normalizeVoicemail("(512) 555-0142")).toEqual({ ok: true, value: "+15125550142" });
    expect(normalizeVoicemail("+15125550142")).toEqual({ ok: true, value: "+15125550142" });
    expect(normalizeVoicemail("+15550100123")).toEqual({ ok: true, value: "+15550100123" });
  });
  it("accepts the fictional 555 01xx numbers the seeds and tests use", () => {
    expect(normalizeVoicemail("(212) 555-0123")).toEqual({ ok: true, value: "+12125550123" });
  });
  it("empty clears the number", () => {
    expect(normalizeVoicemail("")).toEqual({ ok: true, value: null });
    expect(normalizeVoicemail("   ")).toEqual({ ok: true, value: null });
    expect(normalizeVoicemail(null)).toEqual({ ok: true, value: null });
  });
  it("refuses text, short numbers and extensions", () => {
    for (const bad of ["call me", "555-0100", "12", "+0123456789", "(512) 555-0142 ext 5"]) {
      expect(normalizeVoicemail(bad)).toEqual({ ok: false });
    }
  });
});

describe("voicemailForInput", () => {
  it("shows a stored number the way people type it, and nothing for none", () => {
    expect(voicemailForInput("+15125550142")).toBe("(512) 555-0142");
    expect(voicemailForInput(null)).toBe("");
  });
});

describe("parseSaveAnswer", () => {
  const ok = {
    ok: true,
    updated_at: "2026-12-11T10:00:00.123456+00:00",
    changed: ["name"],
    previous: { name: "Old", timezone: "America/New_York", voicemail_number: null },
  };
  it("keeps the version string exactly as the database wrote it", () => {
    expect(parseSaveAnswer(ok)).toEqual({
      ok: true,
      updatedAt: "2026-12-11T10:00:00.123456+00:00",
      changed: ["name"],
      previous: { name: "Old", timezone: "America/New_York", voicemailNumber: null },
    });
  });
  it("shows not_found as forbidden, so the screen never learns which it was", () => {
    expect(parseSaveAnswer({ error: "not_found" })).toEqual({ ok: false, code: "forbidden" });
  });
  it("maps stale and invalid with the field", () => {
    expect(parseSaveAnswer({ error: "stale" })).toEqual({ ok: false, code: "stale" });
    expect(parseSaveAnswer({ error: "invalid", field: "voicemail_number" })).toEqual({ ok: false, code: "invalid", field: "voicemail_number" });
  });
  it("treats anything unexpected as failed, never as saved", () => {
    expect(parseSaveAnswer(null)).toEqual({ ok: false, code: "failed" });
    expect(parseSaveAnswer({ ok: true })).toEqual({ ok: false, code: "failed" });
    expect(parseSaveAnswer({ error: "something else" })).toEqual({ ok: false, code: "failed" });
    expect(parseSaveAnswer({ ...ok, changed: ["password"] })).toEqual({ ok: false, code: "failed" });
  });
});

describe("shipped copy", () => {
  it("is plain: sentence case, no en or em dashes, no raw error words", () => {
    const all = [
      SAVED_MESSAGE,
      UNDONE_MESSAGE,
      VOICEMAIL_FORMAT_MESSAGE,
      businessMessage("stale"),
      businessMessage("forbidden"),
      businessMessage("failed"),
      businessMessage("invalid", "name"),
      businessMessage("invalid", "timezone"),
      businessMessage("invalid", "voicemail_number"),
      businessMessage("invalid"),
    ];
    for (const text of all) {
      expect(text).not.toMatch(/[\u2013\u2014]/);
      expect(text).not.toMatch(/rpc|sql|exception|undefined/i);
      expect(text[0]).toBe(text[0]!.toUpperCase());
    }
  });
  it("tells the owner to use their own voicemail when the number is refused", () => {
    expect(businessMessage("invalid", "voicemail_number")).toContain("your own voicemail");
  });
});

describe("timezoneOptions", () => {
  it("offers a saved zone that is not a usual choice, first, so the box never shows a wrong zone", () => {
    expect(timezoneOptions("America/New_York")).toHaveLength(TIMEZONE_CHOICES.length);
    const odd = timezoneOptions("Europe/Dublin");
    expect(odd[0]).toEqual({ value: "Europe/Dublin", label: "Europe/Dublin" });
    expect(odd).toHaveLength(TIMEZONE_CHOICES.length + 1);
  });
});
