import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { SKILL_BOOKING_V2 } from "@/modules/receptionist/skills";

/** The owner approves the text in the draft; the code must carry exactly that text (Q45, ADR-q45-voice-booking.md). */
describe("booking prompt draft", () => {
  const doc = readFileSync("docs/agent/receptionist-prompt.v2.draft.md", "utf8").replace(/\r\n/g, "\n");
  const between = doc.split("<!-- SKILL_BOOKING_V2:BEGIN -->\n")[1]?.split("\n<!-- SKILL_BOOKING_V2:END -->")[0];

  it("SKILL_BOOKING_V2 equals the text between the markers, byte for byte", () => {
    expect(between).toBeDefined();
    expect(SKILL_BOOKING_V2).toBe(between);
  });

  it("has no en or em dash", () => {
    expect(SKILL_BOOKING_V2).not.toMatch(/[–—]/);
  });
});
