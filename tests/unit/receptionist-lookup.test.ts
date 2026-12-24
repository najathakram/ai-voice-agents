import { describe, expect, it } from "vitest";
import { sha256Hex } from "@/modules/receptionist/i18n";
import { findFacts, hoursTargets, overlap } from "@/modules/receptionist/lookup";
import { KnowledgeContentSchema, type KnowledgeContent, type TranslationRow } from "@/modules/receptionist/types";

const content: KnowledgeContent = KnowledgeContentSchema.parse({
  companyName: "Acme Plumbing",
  greeting: "Thanks for calling Acme.",
  recordingNotice: null,
  about: "Family owned plumbers since 1998.",
  services: [
    { id: "drains", name: "Drain cleaning", description: "We clear clogged kitchen and bathroom drains.", offered: true },
    { id: "water-heaters", name: "Water heater repair", description: "Tank and tankless water heaters.", offered: true },
    { id: "roofing", name: "Roofing", description: "", offered: false },
  ],
  serviceArea: { summary: "We serve Springfield and nearby towns.", zips: ["62701"] },
  faqs: [
    { id: "estimates", question: "Do you give free estimates?", answer: "Yes, estimates are free for most jobs." },
    { id: "payment", question: "What payment methods do you take?", answer: "We take cards and checks." },
  ],
  policies: [{ id: "cancel", topic: "Cancellation", text: "Please give us 24 hours notice to cancel a visit." }],
  emergency: { script: "", escalateTo: "callback" },
  neverSay: [],
});

const PUBLISHED = "2026-12-05T00:00:00Z";
const tr = (path: string, en: string, es: string, over: Partial<TranslationRow> = {}): TranslationRow => ({
  path,
  enSha256: sha256Hex(en),
  esText: es,
  reviewedBy: "u1",
  reviewedAt: "2026-12-01T00:00:00Z",
  ...over,
});

describe("findFacts (English)", () => {
  it("about and area answer with their one field", () => {
    expect(findFacts(content, "about", "", "en", [], PUBLISHED)).toEqual({
      kind: "ok",
      facts: [{ id: "about", text: "Family owned plumbers since 1998." }],
    });
    expect(findFacts(content, "area", "do you come to Springfield", "en", [], PUBLISHED)).toMatchObject({ kind: "ok" });
  });

  it("scores services by word overlap and skips services that are not offered", () => {
    const r = findFacts(content, "services", "my water heater is leaking", "en", [], PUBLISHED);
    expect(r).toMatchObject({ kind: "ok", facts: [{ id: "water-heaters" }] });
    expect(findFacts(content, "services", "roofing", "en", [], PUBLISHED)).toEqual({ kind: "no_match" });
  });

  it("an empty question lists offered services, at most three facts", () => {
    const r = findFacts(content, "services", "", "en", [], PUBLISHED);
    expect(r.kind === "ok" && r.facts.map((f) => f.id)).toEqual(["drains", "water-heaters"]);
    const many = { ...content, faqs: Array.from({ length: 6 }, (_, i) => ({ id: `q${i}`, question: "price question", answer: `a${i}` })) };
    const m = findFacts(many, "faq", "price", "en", [], PUBLISHED);
    expect(m.kind === "ok" && m.facts).toHaveLength(3);
  });

  it("a faq answer is the answer text", () => {
    const r = findFacts(content, "faq", "are estimates free", "en", [], PUBLISHED);
    expect(r).toEqual({ kind: "ok", facts: [{ id: "estimates", text: "Yes, estimates are free for most jobs." }] });
  });

  it("no overlap is no_match", () => {
    expect(findFacts(content, "faq", "do you sell pizza", "en", [], PUBLISHED)).toEqual({ kind: "no_match" });
  });

  it("a topic with nothing in it is no_match", () => {
    const empty = { ...content, policies: [] };
    expect(findFacts(empty, "policies", "", "en", [], PUBLISHED)).toEqual({ kind: "no_match" });
  });
});

describe("findFacts (Spanish)", () => {
  it("es with an English match but no translation is no_translation, never English text", () => {
    const r = findFacts(content, "faq", "are estimates free", "es", [], PUBLISHED);
    expect(r).toEqual({ kind: "no_translation" });
  });

  it("es with no English match is still no_match", () => {
    expect(findFacts(content, "faq", "do you sell pizza", "es", [], PUBLISHED)).toEqual({ kind: "no_match" });
  });

  it("serves the reviewed Spanish for the answer", () => {
    const en = "Yes, estimates are free for most jobs.";
    const r = findFacts(content, "faq", "are estimates free", "es", [tr("faqs[estimates].answer", en, "Sí, los presupuestos son gratis.")], PUBLISHED);
    expect(r).toEqual({ kind: "ok", facts: [{ id: "estimates", text: "Sí, los presupuestos son gratis." }] });
  });

  it("a stale translation (English changed) is no_translation", () => {
    const r = findFacts(content, "about", "", "es", [tr("about", "Old text.", "Texto viejo.")], PUBLISHED);
    expect(r).toEqual({ kind: "no_translation" });
  });

  it("a review after the publish is not served yet", () => {
    const en = content.about;
    const late = tr("about", en, "Plomeros familiares.", { reviewedAt: "2026-12-06T00:00:00Z" });
    expect(findFacts(content, "about", "", "es", [late], PUBLISHED)).toEqual({ kind: "no_translation" });
  });

  it("a service needs Spanish for every spoken field", () => {
    const name = tr("services[drains].name", "Drain cleaning", "Limpieza de drenajes");
    expect(findFacts(content, "services", "drain", "es", [name], PUBLISHED)).toEqual({ kind: "no_translation" });
    const desc = tr("services[drains].description", "We clear clogged kitchen and bathroom drains.", "Destapamos drenajes de cocina y baño.");
    const r = findFacts(content, "services", "drain", "es", [name, desc], PUBLISHED);
    expect(r).toEqual({ kind: "ok", facts: [{ id: "drains", text: "Limpieza de drenajes. Destapamos drenajes de cocina y baño." }] });
  });

  it("the best match must be translated; a weaker translated match never stands in", () => {
    const heaterName = tr("services[water-heaters].name", "Water heater repair", "Reparación de calentadores");
    const heaterDesc = tr("services[water-heaters].description", "Tank and tankless water heaters.", "Calentadores con y sin tanque.");
    // "drain cleaning" best matches drains (untranslated); water heater only matches weakly if at all.
    const r = findFacts(content, "services", "drain cleaning water", "es", [heaterName, heaterDesc], PUBLISHED);
    expect(r).toEqual({ kind: "no_translation" });
  });
});

describe("overlap", () => {
  it("ignores filler words and plural endings", () => {
    expect(overlap("do you clean drains", "Drain cleaning")).toBe(2);
    expect(overlap("the and of", "anything")).toBe(0);
  });
});

describe("hoursTargets", () => {
  const tz = "America/New_York";
  // Wednesday 2026-12-09 12:00 UTC = 07:00 in New York.
  const now = new Date("2026-12-09T12:00:00Z");
  it("no day named: today and tomorrow", () => {
    expect(hoursTargets("what are your hours", now, tz)).toEqual([
      { date: "2026-12-09", weekday: 3 },
      { date: "2026-12-10", weekday: 4 },
    ]);
  });
  it("a named day is its next occurrence, today included", () => {
    expect(hoursTargets("are you open Saturday?", now, tz)).toEqual([{ date: "2026-12-12", weekday: 6 }]);
    expect(hoursTargets("open on wednesday", now, tz)).toEqual([{ date: "2026-12-09", weekday: 3 }]);
  });
  it("Q147j: the weekend is Saturday and Sunday, in English and Spanish", () => {
    const weekend = [
      { date: "2026-12-12", weekday: 6 },
      { date: "2026-12-13", weekday: 0 },
    ];
    expect(hoursTargets("are you open this weekend", now, tz)).toEqual(weekend);
    expect(hoursTargets("¿abren el fin de semana?", now, tz)).toEqual(weekend);
  });
  it("Q147j: asked on a Sunday, the weekend is next Saturday and today", () => {
    expect(hoursTargets("are you open this weekend", new Date("2026-12-27T12:00:00Z"), tz)).toEqual([
      { date: "2027-01-02", weekday: 6 },
      { date: "2026-12-27", weekday: 0 },
    ]);
  });
  it("Spanish day names and accents", () => {
    expect(hoursTargets("¿abren el miércoles?", now, tz)).toEqual([{ date: "2026-12-09", weekday: 3 }]);
    expect(hoursTargets("abren el sabado", now, tz)).toEqual([{ date: "2026-12-12", weekday: 6 }]);
  });
  it("tomorrow, and the tenant's local date decides today", () => {
    expect(hoursTargets("open tomorrow", now, tz)).toEqual([{ date: "2026-12-10", weekday: 4 }]);
    // 03:00 UTC is still Tuesday night in New York.
    expect(hoursTargets("open today", new Date("2026-12-09T03:00:00Z"), tz)).toEqual([{ date: "2026-12-08", weekday: 2 }]);
  });
});
