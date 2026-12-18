import { describe, expect, it } from "vitest";
import { safetyReason } from "@/modules/calls/safety-words";

const caller = (text: string) => [{ seq: 0, speaker: "caller" as const, startedAt: null, durationMs: null, text }];

describe("safetyReason", () => {
  it.each([
    ["I smell gas in the kitchen", "gas_smell"],
    ["not sure, but I smell gas", "gas_smell"],
    ["there is a strong odor of gas", "gas_smell"],
    ["I smell something like gas", "gas_smell"],
    ["it smells like rotten eggs by the stove", "gas_smell"],
    ["CO alarm going off", "carbon_monoxide"],
    ["sparks coming out of the outlet", "caller_emergency"],
    ["the CO detector is going off", "carbon_monoxide"],
    ["carbon monoxide alarm is going off", "carbon_monoxide"],
    ["my furnace is on fire", "caller_emergency"],
    ["the basement is flooding", "caller_emergency"],
    ["the panel is sparking", "caller_emergency"],
    ["we have no heat and it is freezing out", "caller_emergency"],
  ])("%s -> %s", (text, reason) => expect(safetyReason(caller(text))).toBe(reason));

  it.each([
    "what are your hours",
    "my furnace is making a noise",
    "we have no heat but it is a mild day",
    "I would like a quote for a fireplace",
    "hot water smells like rotten eggs",
    "I don't smell gas",
    "no gas smell, pilot keeps going out",
    "quote to install a CO detector",
    "CO alarm keeps chirping",
    "I live in Sparks",
    "fire in the fireplace",
    "flooding last spring, quote a sump pump",
  ])(
    "ordinary words do not match: %s",
    (text) => expect(safetyReason(caller(text))).toBeNull(),
  );

  it("never matches what the assistant said", () => {
    expect(safetyReason([{ seq: 0, speaker: "assistant", startedAt: null, durationMs: null, text: "If you smell gas, leave the house and call 911." }])).toBeNull();
  });
});
