import { describe, expect, it } from "vitest";
import { pickSpanish, resolveLang, sha256Hex } from "@/modules/receptionist/i18n";
import type { TranslationRow } from "@/modules/receptionist/types";

/** sha256 of "Año ñandú" as UTF-8. The same constant is asserted in supabase/tests/database/009_receptionist.test.sql. */
const ANO_NANDU_SHA256 = "f6609f46fd396b41042620956e4ccade2b2fc2e0b8ade59b044ad1c5a6bb6825";

const EN = "We fix drains.";
const row = (over: Partial<TranslationRow> = {}): TranslationRow => ({
  path: "about",
  enSha256: sha256Hex(EN),
  esText: "Arreglamos drenajes.",
  reviewedBy: "u1",
  reviewedAt: "2026-12-01T10:00:00Z",
  ...over,
});
const PUBLISHED = "2026-12-05T00:00:00Z";

describe("sha256Hex", () => {
  it("hashes the UTF-8 bytes of Año ñandú", () => {
    expect(sha256Hex("Año ñandú")).toBe(ANO_NANDU_SHA256);
  });
});

describe("resolveLang", () => {
  it("passes en and es through", () => {
    expect(resolveLang("en")).toEqual({ ok: true, lang: "en", reason: null });
    expect(resolveLang("es")).toEqual({ ok: true, lang: "es", reason: null });
    expect(resolveLang(" ES ")).toEqual({ ok: true, lang: "es", reason: null });
  });
  it("missing is English with lang_missing", () => {
    for (const v of [undefined, null, ""]) expect(resolveLang(v)).toEqual({ ok: true, lang: "en", reason: "lang_missing" });
  });
  it("anything else is bad_lang", () => {
    for (const v of ["fr", "es-MX", "english", 5, {}]) expect(resolveLang(v)).toEqual({ ok: false, lang: "en", reason: "bad_lang" });
  });
});

describe("pickSpanish", () => {
  it("serves a reviewed translation whose English hash is current", () => {
    expect(pickSpanish("about", EN, [row()], PUBLISHED)).toBe("Arreglamos drenajes.");
  });
  it("is stale (null) when the English changed after the review", () => {
    expect(pickSpanish("about", `${EN} Fast.`, [row()], PUBLISHED)).toBeNull();
  });
  it("ignores other paths", () => {
    expect(pickSpanish("serviceArea.summary", EN, [row()], PUBLISHED)).toBeNull();
  });
  it("ignores a review made after the publish", () => {
    expect(pickSpanish("about", EN, [row({ reviewedAt: "2026-12-06T00:00:00Z" })], PUBLISHED)).toBeNull();
  });
  it("a review at the publish instant is served (reviewed_at <= published_at)", () => {
    expect(pickSpanish("about", EN, [row({ reviewedAt: PUBLISHED })], PUBLISHED)).toBe("Arreglamos drenajes.");
  });
  it("compares at microsecond precision, as the database stores it", () => {
    const published = "2026-12-05T10:00:00.123456+00:00";
    expect(pickSpanish("about", EN, [row({ reviewedAt: "2026-12-05T10:00:00.123999+00:00" })], published)).toBeNull();
    expect(pickSpanish("about", EN, [row({ reviewedAt: "2026-12-05T10:00:00.123455+00:00" })], published)).toBe("Arreglamos drenajes.");
    expect(pickSpanish("about", EN, [row({ reviewedAt: "2026-12-05T09:00:00.5-01:00" })], published)).toBeNull();
    expect(pickSpanish("about", EN, [row({ reviewedAt: "2026-12-05T10:00:00.1+00" })], published)).toBe("Arreglamos drenajes.");
  });
  it("hashes the English exactly as given (padding is not trimmed)", () => {
    const padded = " We fix drains. ";
    expect(pickSpanish("about", padded, [row({ enSha256: sha256Hex(EN) })], PUBLISHED)).toBeNull();
    expect(pickSpanish("about", padded, [row({ enSha256: sha256Hex(padded) })], PUBLISHED)).toBe("Arreglamos drenajes.");
  });
  it("the newest review before published_at wins, in any row order", () => {
    const older = row({ esText: "viejo", reviewedAt: "2026-12-01T10:00:00Z" });
    const newer = row({ esText: "nuevo", reviewedAt: "2026-12-03T10:00:00Z" });
    const tooNew = row({ esText: "demasiado nuevo", reviewedAt: "2026-12-09T10:00:00Z" });
    expect(pickSpanish("about", EN, [older, tooNew, newer], PUBLISHED)).toBe("nuevo");
    expect(pickSpanish("about", EN, [newer, older, tooNew], PUBLISHED)).toBe("nuevo");
  });
  it("a Date works as published_at", () => {
    expect(pickSpanish("about", EN, [row()], new Date(PUBLISHED))).toBe("Arreglamos drenajes.");
  });
  it("no rows is null", () => {
    expect(pickSpanish("about", EN, [], PUBLISHED)).toBeNull();
  });
});
