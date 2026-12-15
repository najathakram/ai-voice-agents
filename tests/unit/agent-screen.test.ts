import { describe, expect, it } from "vitest";
import { KnowledgeContentSchema } from "@/modules/receptionist/types";
import { centsToDollars, codeFromDbError, dollarsToCents, emptyContent, isTransferNumber, parsePriceForm, slugId } from "@/modules/receptionist/agent-screen";

describe("agent screen model", () => {
  it("an empty knowledge document passes the same schema the database mirrors", () => {
    expect(KnowledgeContentSchema.safeParse(emptyContent("Acme (synthetic)")).success).toBe(true);
  });
  it("slugId is valid, at most 40 chars, and unique", () => {
    expect(slugId("Do you give free estimates?", [])).toBe("do-you-give-free-estimates");
    expect(slugId("???", [])).toBe("item");
    expect(slugId("Hours", ["hours", "hours-2"])).toBe("hours-3");
    expect(slugId("x".repeat(80), [])).toMatch(/^[a-z0-9-]{1,40}$/);
  });
  it("dollars become integer cents, nothing else passes", () => {
    expect(dollarsToCents("125")).toBe(12500);
    expect(dollarsToCents("$125.5")).toBe(12550);
    expect(dollarsToCents("0.05")).toBe(5);
    for (const bad of ["", "-1", "1.234", "abc", "1e3", "1,000"]) expect(dollarsToCents(bad)).toBeNull();
    expect(centsToDollars(12505)).toBe("125.05");
  });
  it("price form: max below min, bad unit and bad date are refused", () => {
    const ok = { label: "Drain clearing", unit: "job", minDollars: "100", maxDollars: "250", assumptions: "", validFrom: "2026-12-15" };
    expect(parsePriceForm(ok)).toMatchObject({ ok: true, minCents: 10000, maxCents: 25000, assumptions: null });
    expect(parsePriceForm({ ...ok, maxDollars: "99" })).toEqual({ ok: false, field: "max" });
    expect(parsePriceForm({ ...ok, unit: "week" })).toEqual({ ok: false, field: "unit" });
    expect(parsePriceForm({ ...ok, validFrom: "12/15/2026" })).toEqual({ ok: false, field: "validFrom" });
    expect(parsePriceForm({ ...ok, label: " " })).toEqual({ ok: false, field: "label" });
  });
  it("transfer numbers must be E.164", () => {
    expect(isTransferNumber(" +15550100123 ")).toBe(true);
    expect(isTransferNumber("555-0100")).toBe(false);
  });
  it("database errors map to plain codes", () => {
    expect(codeFromDbError({ code: "42501" })).toBe("forbidden");
    expect(codeFromDbError({ code: "55006" })).toBe("stale");
    expect(codeFromDbError({ code: "P0002", message: "no_draft" })).toBe("no_draft");
    expect(codeFromDbError({ code: "22023", message: "number_unavailable" })).toBe("number_unavailable");
    expect(codeFromDbError({ code: "XX000" })).toBe("failed");
  });
});
