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

  it.each([
    "Not sure, I smell gas",
    "I can't breathe, I smell gas",
    "I don't know, I smell gas",
    "I'm not kidding there's a gas leak",
    "No heat and I smell gas",
    "No I smell gas",
    "No the pipe burst",
    "No actually smoke is coming out of the vent",
    "I can't see smoke is coming out of the furnace",
    "The water is not stopping, basement flooding",
    "It's not a drill, house fire",
    "I don't smell gas now but the house is on fire",
    "There is a fire",
    "there is a fire alarm going off",
    "someone passed out",
    "he is not breathing",
    "I smell propane",
    "there is a propane leak",
    "CO2 alarm going off",
    "the CO detector just went off",
    "the carbon monoxide alarm won't stop",
    "we have burst pipes",
    "my pipes burst",
    "the pipe has burst",
    "gas is leaking",
    "there's gas leaking",
    "I smell some gas",
    "I can smell the gas",
    "we smell a lot of gas",
    "there is smoke in my house",
    // accepted false alarms
    "we had a gas leak last winter",
    "I don't think there is a gas leak",
    "you are on fire today, great work",
  ])("flags: %s", (text) => expect(safetyReason(caller(text))).not.toBeNull());

  it.each([
    "I don't smell gas",
    "I don’t smell gas",
    "I can't smell gas",
    "I don't really smell gas",
    "There is no gas smell",
    "It's not a gas leak",
    "We don't have any gas leak",
    "It is no longer flooding",
    "It isn't on fire",
    "there is no fire",
    "I don't smell propane",
    "nobody passed out",
    "someone passed out flyers last week",
    "there is a fire pit in the yard",
    "there is a fireplace to service",
    "there is a fire alarm to install",
    "CO2 alarm keeps chirping",
    "hot water smells like rotten eggs",
    "flooding last spring, quote a sump pump",
  ])("stays quiet: %s", (text) => expect(safetyReason(caller(text))).toBeNull());

  it("never matches what the assistant said", () => {
    expect(safetyReason([{ seq: 0, speaker: "assistant", startedAt: null, durationMs: null, text: "If you smell gas, leave the house and call 911." }])).toBeNull();
  });
});
