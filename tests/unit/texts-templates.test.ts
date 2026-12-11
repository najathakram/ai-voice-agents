import { describe, expect, it } from "vitest";
import { CONSENT_SCRIPT_VERSION, consentQuestion } from "@/modules/texts/consent-script";
import { formatTextDate, formatTextTime, renderText, segmentCount } from "@/modules/texts/templates";
import type { TextJob } from "@/modules/texts/types";
import { makeCallerJob, makeOwnerJob } from "../support/fake-sms";

const LONGEST = "Northside Plumbing Heating Cooling and Air Services"; // longer than the 40 character cap
const callerKinds = ["caller_confirmation", "caller_moved", "caller_cancelled"] as const;

function caller(kind: (typeof callerKinds)[number], language: "en" | "es", over: Partial<TextJob> = {}): string {
  const text = renderText(makeCallerJob({ kind, language, businessName: LONGEST, businessPhoneE164: "+15125550142", ...over }));
  if (!text) throw new Error("no text");
  return text;
}

describe("caller texts", () => {
  for (const language of ["en", "es"] as const) {
    for (const kind of callerKinds) {
      it(`${language} ${kind}: no currency sign or amount, no en or em dash, names the business, ends with STOP wording`, () => {
        const text = caller(kind, language, { businessName: "Northside Plumbing" });
        expect(text).not.toMatch(/[$€£¥]/);
        expect(text).not.toMatch(/\b\d+(\.\d{2})\b|\busd\b|dollars?\b/i);
        expect(text).not.toMatch(/[–—]/);
        expect(text.startsWith("Northside Plumbing:")).toBe(true);
        const last = text.split(/(?<=\.)\s+/).at(-1)!;
        expect(last).toMatch(/STOP/);
      });
    }
  }

  it("matches the chair's English words exactly", () => {
    expect(caller("caller_confirmation", "en", { businessName: "Northside Plumbing" })).toBe(
      "Northside Plumbing: your visit is booked for Fri Dec 18 at 9:30 am. To change it, call (512) 555-0142. Msg and data rates may apply. Reply STOP to opt out, HELP for help.",
    );
    expect(caller("caller_moved", "en", { businessName: "Northside Plumbing" })).toBe(
      "Northside Plumbing: your visit is now Fri Dec 18 at 9:30 am. Reply STOP to opt out.",
    );
    expect(caller("caller_cancelled", "en", { businessName: "Northside Plumbing" })).toBe(
      "Northside Plumbing: your visit on Fri Dec 18 at 9:30 am is cancelled. To book again, call (512) 555-0142. Reply STOP to opt out.",
    );
  });

  it("en at most 2 segments, es at most 3 with longest variables", () => {
    for (const kind of callerKinds) {
      expect(segmentCount(caller(kind, "en"))).toBeLessThanOrEqual(2);
      expect(segmentCount(caller(kind, "es"))).toBeLessThanOrEqual(3);
    }
  });

  it("a moved or cancelled text that is the first text carries the rates and the STOP and HELP words, once", () => {
    for (const kind of ["caller_moved", "caller_cancelled"] as const) {
      const en = caller(kind, "en", { firstText: true, businessName: "Northside Plumbing" });
      expect(en).toContain("Msg and data rates may apply. Reply STOP to opt out, HELP for help.");
      expect(en.match(/STOP/g)).toHaveLength(1);
      const es = caller(kind, "es", { firstText: true, businessName: "Northside Plumbing" });
      expect(es).toContain("Pueden aplicar tarifas de mensajes y datos. Responda STOP para cancelar mensajes, HELP para ayuda.");
      expect(es.match(/STOP/g)).toHaveLength(1);
      expect(segmentCount(caller(kind, "en", { firstText: true }))).toBeLessThanOrEqual(2);
      expect(segmentCount(caller(kind, "es", { firstText: true }))).toBeLessThanOrEqual(3);
      expect(caller(kind, "en", { firstText: true, businessName: "Northside Plumbing" })).not.toMatch(/[–—]/);
    }
    expect(caller("caller_moved", "en", { firstText: true, businessName: "Northside Plumbing" })).toBe(
      "Northside Plumbing: your visit is now Fri Dec 18 at 9:30 am. Msg and data rates may apply. Reply STOP to opt out, HELP for help.",
    );
  });

  it("a moved or cancelled text that is not the first keeps the short line", () => {
    for (const kind of ["caller_moved", "caller_cancelled"] as const) {
      const en = caller(kind, "en", { firstText: false, businessName: "Northside Plumbing" });
      expect(en.endsWith("Reply STOP to opt out.")).toBe(true);
      expect(en).not.toMatch(/HELP|rates/);
      const es = caller(kind, "es", { firstText: false, businessName: "Northside Plumbing" });
      expect(es.endsWith("Responda STOP para cancelar mensajes.")).toBe(true);
      expect(es).not.toMatch(/HELP|tarifas/);
    }
  });

  it("the confirmation is the same whether or not it is the first text", () => {
    for (const language of ["en", "es"] as const) {
      expect(caller("caller_confirmation", language, { firstText: true })).toBe(caller("caller_confirmation", language, { firstText: false }));
    }
  });

  it("curly quotes become straight; accented names go out as written within one extra segment", () => {
    for (const kind of callerKinds) {
      const curly = caller(kind, "en", { businessName: "Joe\u2019s Plumbing and Heating Services Incorporated" });
      expect(curly).not.toMatch(/[\u2018\u2019]/);
      expect(curly.startsWith("Joe's Plumbing")).toBe(true);
      expect(segmentCount(curly)).toBeLessThanOrEqual(2);
      expect(segmentCount(caller(kind, "es", { businessName: "Joe\u2019s Plumbing and Heating Services Incorporated" }))).toBeLessThanOrEqual(3);
      for (const name of ["Plomería García", "\u0141\u00f3d\u017a Plumbing Heating and Cooling Services"]) {
        expect(segmentCount(caller(kind, "en", { businessName: name }))).toBeLessThanOrEqual(3);
        expect(segmentCount(caller(kind, "es", { businessName: name }))).toBeLessThanOrEqual(4);
      }
    }
    expect(caller("caller_moved", "en", { businessName: "Plomería García" }).startsWith("Plomería García:")).toBe(true);
    expect(caller("caller_moved", "es", { businessName: "Plomería García" }).startsWith("Plomería García:")).toBe(true);
  });

  it("the business name is capped so the segment promise holds", () => {
    expect(caller("caller_moved", "en").startsWith(`${LONGEST.slice(0, 40).trim()}:`)).toBe(true);
  });

  it("dates and times are written in the business time zone, with plain am and pm", () => {
    expect(formatTextDate("2026-12-18T14:30:00.000Z", "America/New_York", "en")).toBe("Fri Dec 18");
    expect(formatTextDate("2026-12-18T14:30:00.000Z", "America/New_York", "es")).toBe("vie 18 dic");
    expect(formatTextTime("2026-12-18T14:30:00.000Z", "America/New_York")).toBe("9:30 am");
    expect(formatTextTime("2026-12-18T05:05:00.000Z", "America/Los_Angeles")).toBe("9:05 pm");
    expect(formatTextTime("2026-12-18T17:00:00.000Z", "America/New_York")).toBe("12:00 pm");
  });

  it("an unknown business number drops the call sentence on purpose (the filed sample texts must include this variant)", () => {
    for (const kind of ["caller_confirmation", "caller_cancelled"] as const) {
      expect(caller(kind, "en", { businessPhoneE164: null })).not.toMatch(/call/i);
      expect(caller(kind, "es", { businessPhoneE164: null })).not.toMatch(/llame/i);
      expect(caller(kind, "en")).toMatch(/call \(512\) 555-0142/);
    }
  });

  it("leaves the call-the-business sentence out when the business number is not known, rather than inventing one", () => {
    const text = renderText(makeCallerJob({ businessPhoneE164: null }))!;
    expect(text).not.toMatch(/call/i);
  });
});

describe("owner texts", () => {
  it("urgent call: exactly the chair's words, with the callback number", () => {
    expect(renderText(makeOwnerJob({ businessName: "Northside Plumbing" }))).toBe(
      "Northside Plumbing urgent call at 12:00 pm: gas smell reported. Call back (512) 555-0123. Details: https://app.example.test/calls/abc. Reply STOP to stop text alerts.",
    );
  });

  it("urgent call with no number says so, and every fixed reason has a label in both languages", () => {
    const base = makeOwnerJob();
    const none = renderText({ ...base, vars: { ...base.vars, callbackE164: null } })!;
    expect(none).toContain("No number left.");
    for (const reason of ["gas_smell", "carbon_monoxide", "caller_emergency", "booking_waiting"] as const) {
      for (const language of ["en", "es"] as const) {
        const t = renderText({ ...base, language, vars: { ...base.vars, reason } })!;
        expect(t).toMatch(/STOP/);
        expect(t).not.toMatch(/[–—]/);
      }
    }
  });

  it("the code text names the product and carries only the code", () => {
    const base = makeOwnerJob({ kind: "verify_code" });
    expect(renderText({ ...base, vars: { ...base.vars, code: "123456" } })).toBe("oiee: your code is 123456. It expires in 10 minutes. Reply STOP to stop text alerts.");
    expect(renderText(base)).toBeNull();
  });
});

describe("consent question consent-v1", () => {
  it("is word for word the chair's wording in both languages", () => {
    expect(CONSENT_SCRIPT_VERSION).toBe("consent-v1");
    expect(consentQuestion("en", "Northside Plumbing", "0142")).toBe(
      "Can Northside Plumbing text you about this visit at the number ending in 0142? It's about 1 to 3 texts. Message and data rates may apply, and you can reply STOP at any time. Is that OK?",
    );
    expect(consentQuestion("es", "Northside Plumbing", "0142")).toBe(
      "¿Puede Northside Plumbing enviarle mensajes de texto sobre esta visita al número que termina en 0142? Son de 1 a 3 mensajes. Pueden aplicar tarifas de mensajes y datos, y puede responder STOP en cualquier momento. ¿Está bien?",
    );
  });
});
