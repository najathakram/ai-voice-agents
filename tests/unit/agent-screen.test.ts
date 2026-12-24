import { describe, expect, it } from "vitest";
import { KnowledgeContentSchema } from "@/modules/receptionist/types";
import { agentMessage, centsToDollars, codeFromDbError, codeFromPublishReason, transferNote, dollarsToCents, emptyContent, isTransferNumber, isUsCanadaPlainNumber, parsePriceForm, priceRange, parseTransferForm, slugId } from "@/modules/receptionist/agent-screen";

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
  it("a price over the limit says the limit, not the format (Q83 M9)", () => {
    const ok = { label: "Roof", unit: "job", minDollars: "100", maxDollars: "250", assumptions: "", validFrom: "2026-12-15" };
    expect(parsePriceForm({ ...ok, minDollars: "99999999" })).toEqual({ ok: false, field: "min", message: "The most you can enter is $9,999,999." });
    expect(parsePriceForm({ ...ok, maxDollars: "$10,000,000.50" })).toEqual({ ok: false, field: "max", message: "The most you can enter is $9,999,999." });
    expect(parsePriceForm({ ...ok, minDollars: "0,125" })).toMatchObject({ field: "min", message: expect.stringContaining("lowest price in dollars") });
    expect(parsePriceForm({ ...ok, minDollars: "1200", maxDollars: "$1,500.00" })).toMatchObject({ ok: true });
    expect(parsePriceForm({ ...ok, minDollars: "abc" })).toMatchObject({ field: "min", message: expect.stringContaining("lowest price in dollars") });
  });
  it("a price with equal bounds reads as one amount (P59)", () => {
    expect(priceRange(8900, 8900)).toBe("$89.00");
    expect(priceRange(10000, 25000)).toBe("$100.00 to $250.00");
  });
  it("dollars become integer cents, nothing else passes", () => {
    expect(dollarsToCents("125")).toBe(12500);
    expect(dollarsToCents("$125.5")).toBe(12550);
    expect(dollarsToCents("0.05")).toBe(5);
    expect(dollarsToCents("1,200")).toBe(120000);
    expect(dollarsToCents("$1,200")).toBe(120000);
    expect(dollarsToCents("1,200.50")).toBe(120050);
    // A comma is only a thousands separator: a figure that could be read two ways is refused, never guessed.
    for (const bad of ["", "-1", "1.234", "abc", "1e3", "1.200", "1,20", "1,2000", "12,00", "1,2,3", "10000000", "0,125", "00,125", "0,000"]) expect(dollarsToCents(bad)).toBeNull();
    expect(centsToDollars(12505)).toBe("125.05");
  });
  it("price form: max below min, bad unit and bad date are refused", () => {
    const ok = { label: "Drain clearing", unit: "job", minDollars: "100", maxDollars: "250", assumptions: "", validFrom: "2026-12-15" };
    expect(parsePriceForm(ok)).toMatchObject({ ok: true, minCents: 10000, maxCents: 25000, assumptions: null });
    expect(parsePriceForm({ ...ok, minDollars: "1,200", maxDollars: "$2,500" })).toMatchObject({ ok: true, minCents: 120000, maxCents: 250000 });
    expect(parsePriceForm({ ...ok, maxDollars: "99" })).toEqual({ ok: false, field: "max", message: "The highest price cannot be lower than the lowest price." });
    expect(parsePriceForm({ ...ok, minDollars: "1.200" })).toMatchObject({ ok: false, field: "min", message: expect.stringContaining("lowest price in dollars") });
    expect(parsePriceForm({ ...ok, maxDollars: "abc" })).toMatchObject({ ok: false, field: "max", message: expect.stringContaining("highest price in dollars") });
    expect(parsePriceForm({ ...ok, unit: "week" })).toMatchObject({ ok: false, field: "unit" });
    expect(parsePriceForm({ ...ok, validFrom: "12/15/2026" })).toMatchObject({ ok: false, field: "validFrom" });
    expect(parsePriceForm({ ...ok, label: " " })).toMatchObject({ ok: false, field: "label", message: "Enter the service name, up to 120 characters." });
  });
  it("transfer form reads a number the way Business settings does, and says what is wrong per field", () => {
    expect(parseTransferForm({ label: " Office ", phone: "(512) 555-0190" })).toEqual({ ok: true, label: "Office", phone: "+15125550190" });
    expect(parseTransferForm({ label: "Office", phone: "+15550100123" })).toMatchObject({ ok: true, phone: "+15550100123" });
    expect(parseTransferForm({ label: "Office", phone: "not a number" })).toMatchObject({ ok: false, field: "phone", message: expect.stringContaining("US or Canada") });
    expect(parseTransferForm({ label: " ", phone: "(512) 555-0190" })).toMatchObject({ ok: false, field: "label" });
  });
  it("transfer numbers must be E.164", () => {
    expect(isTransferNumber(" +15550100123 ")).toBe(true);
    expect(isTransferNumber("555-0100")).toBe(false);
  });
  it("transfer numbers must be US or Canada and not premium-rate", () => {
    for (const ok of ["+15125550190", "+15550100123", "+12125550190", "+14165550190"]) expect(isUsCanadaPlainNumber(ok), ok).toBe(true);
    for (const no of ["+19005550190", "+12129760190", "+442071838750", "+911", "+1911555019", "+19115550190", "+1212555019"]) expect(isUsCanadaPlainNumber(no), no).toBe(false);
    // Caribbean and Atlantic codes share +1 but are not the US or Canada; non-geographic codes go nowhere; US territories stay.
    for (const no of ["+12425550123", "+15005550123", "+18765550123", "+15235550123", "+14565550123"]) expect(isUsCanadaPlainNumber(no), no).toBe(false);
    for (const ok of ["+17875550123", "+19395550123", "+13405550123", "+15125550190", "+15305550123", "+15315550123"]) expect(isUsCanadaPlainNumber(ok), ok).toBe(true);
    // The server save path (saveTransfer) parses with this same function.
    expect(parseTransferForm({ label: "Office", phone: "+12425550123" })).toMatchObject({ ok: false, field: "phone" });
    expect(parseTransferForm({ label: "Office", phone: "+17875550123" })).toMatchObject({ ok: true, phone: "+17875550123" });
    expect(parseTransferForm({ label: "Office", phone: "(900) 555-0190" })).toMatchObject({ ok: false, field: "phone", message: expect.stringContaining("900") });
    expect(parseTransferForm({ label: "Office", phone: "+44 20 7183 8750" })).toMatchObject({ ok: false, field: "phone" });
  });
  it("two tabs: approving a draft that is gone is not_found, not invalid", () => {
    expect(codeFromDbError({ code: "55000", message: "not_draft" })).toBe("not_found");
    expect(codeFromDbError({ code: "55000", message: "something else" })).toBe("invalid");
  });
  it("a price or draft changed by someone else says so truthfully (the screen reloads, so no copy advice)", () => {
    expect(agentMessage("changed")).toBe("This changed after the page loaded. Check the new version, then try again.");
    expect(agentMessage("changed")).not.toContain("Your text is still here");
  });
  it("database errors map to plain codes", () => {
    expect(codeFromDbError({ code: "42501" })).toBe("forbidden");
    expect(codeFromDbError({ code: "55006" })).toBe("stale");
    expect(codeFromDbError({ code: "P0002", message: "no_draft" })).toBe("no_draft");
    expect(codeFromDbError({ code: "22023", message: "number_unavailable" })).toBe("number_unavailable");
    expect(codeFromDbError({ code: "XX000" })).toBe("failed");
  });
});

describe("P60 transfer note", () => {
  const t = (over: Partial<NonNullable<Parameters<typeof transferNote>[0]>>) => ({ live: null, next: null, changed: false, why: null, ...over });
  it("says plainly whether live transfer is on, where it goes, and why not", () => {
    expect(transferNote(t({ live: "Front desk", next: "Front desk" }))).toBe("Live transfer is on, to Front desk.");
    expect(transferNote(t({ next: "Front desk", changed: true }))).toBe("Live transfer to Front desk starts when you publish.");
    expect(transferNote(t({ why: "no_number" }))).toBe("Live transfer is off: you have not set a transfer number.");
    expect(transferNote(t({ why: "callback" }))).toBe("Live transfer is off: emergencies are set to callback.");
    expect(transferNote(t({ why: "number_unavailable" }))).toBe("Live transfer is off: that number cannot be used.");
  });
  it("after the number was changed or switched off, calls still go to the published one until Publish", () => {
    expect(transferNote(t({ live: "Front desk", next: "Cell", changed: true }))).toBe("Calls still transfer to Front desk until you publish.");
    expect(transferNote(t({ live: "Front desk", next: null, changed: true, why: "no_number" }))).toBe("Calls still transfer to Front desk until you publish.");
  });
  it("a refused restore of a release with another transfer number says why", () => {
    expect(codeFromPublishReason("transfer_changed")).toBe("transfer_changed");
    expect(agentMessage("transfer_changed")).toMatch(/transfer number/);
    expect(codeFromPublishReason("transfer_not_allowed")).toBe("cannot_restore");
  });
});
