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

  // Plain emergencies the reviewer found missed (PR 152): the reason is checked too, a gas call must read as gas.
  it.each([
    ["I smell a little gas", "gas_smell"],
    ["I smell a little bit of gas", "gas_smell"],
    ["I smell a strong gas odor", "gas_smell"],
    ["it smells strongly of gas", "gas_smell"],
    ["it smells really bad like gas", "gas_smell"],
    ["there's a leak in the gas line", "gas_smell"],
    ["I have a leak from my propane tank", "gas_smell"],
    ["there is a leak on the gas pipe", "gas_smell"],
    ["the gas line is leaking", "gas_smell"],
    ["my gas pipe is leaking", "gas_smell"],
    ["propane tank has a leak", "gas_smell"],
    ["I smell a gas line leak", "gas_smell"],
    ["we hit a gas line", "gas_smell"],
    ["I hit the gas line with a shovel", "gas_smell"],
    ["smells like rotten eggs near the water heater", "gas_smell"],
    ["seo alarm is going off", "carbon_monoxide"],
    ["c o alarm is going off", "carbon_monoxide"],
    ["c.o. alarm is going off", "carbon_monoxide"],
    ["the carbon monoxide alarm has been going off", "carbon_monoxide"],
    ["the carbon monoxide alarm started going off", "carbon_monoxide"],
    ["carbon monoxide alarm was going off", "carbon_monoxide"],
    ["theres a fire", "caller_emergency"],
    ["we have a fire", "caller_emergency"],
    ["I have a fire in the garage", "caller_emergency"],
    ["there's a small fire", "caller_emergency"],
    ["there's a big fire", "caller_emergency"],
    ["there's a kitchen fire", "caller_emergency"],
    ["the house is full of smoke", "caller_emergency"],
    ["the house is filling with smoke", "caller_emergency"],
    ["the smoke alarm is going off", "caller_emergency"],
    ["my smoke detector keeps going off", "caller_emergency"],
    ["the fire alarm is going off", "caller_emergency"],
    ["my mom collapsed", "caller_emergency"],
    ["i cannot breathe", "caller_emergency"],
    ["she can not breathe", "caller_emergency"],
    ["he isnt breathing", "caller_emergency"],
    ["he isn't breathing", "caller_emergency"],
    ["he stopped breathing", "caller_emergency"],
    ["having trouble breathing", "caller_emergency"],
    ["she is unconscious", "caller_emergency"],
    ["I smell smoke", "caller_emergency"],
    ["I smell something burning", "caller_emergency"],
    ["there was an explosion", "caller_emergency"],
    ["there has been an explosion", "caller_emergency"],
  ])("%s -> %s", (text, reason) => expect(safetyReason(caller(text))).toBe(reason));

  it.each([
    "I need a quote for a gas furnace",
    "smoke detector install",
    "fireplace sale",
    "water heater leak last year",
    "nobody is on fire",
    "he passed out business cards",
    "the hot water has a rotten egg smell",
    "we have a fire extinguisher that needs service",
    "I have a fireplace to clean",
    "I don't smell smoke",
    "there is no leak in the gas line",
    "the smoke alarm is not going off",
  ])("stays quiet: %s", (text) => expect(safetyReason(caller(text))).toBeNull());

  // Last round before the final review (PR 152).
  it.each([
    ["leaking gas", "gas_smell"],
    ["it's leaking gas", "gas_smell"],
    ["the gas line broke", "gas_smell"],
    ["the gas line is broken", "gas_smell"],
    ["we cut a gas line", "gas_smell"],
    ["the gas pipe burst", "gas_smell"],
    ["I see flames", "caller_emergency"],
    ["there are flames", "caller_emergency"],
    ["I passed out", "caller_emergency"],
    ["she's passed out", "caller_emergency"],
    ["my grandma passed out", "caller_emergency"],
    ["he got shocked", "caller_emergency"],
    ["I got shocked", "caller_emergency"],
    ["we have fire alarms going off", "caller_emergency"],
    ["we have fire alarms that are going off", "caller_emergency"],
    ["we have fire sprinklers going off", "caller_emergency"],
    ["the ceiling collapsed", "caller_emergency"],
    ["our roof has collapsed", "caller_emergency"],
    ["a wall collapsed", "caller_emergency"],
    ["the floor collapsed", "caller_emergency"],
  ])("%s -> %s", (text, reason) => expect(safetyReason(caller(text))).toBe(reason));

  it.each([
    "we have fire alarms that need testing",
    "we have fire detectors that need testing",
    "we have fire extinguishers that need service",
    "we have fire sprinklers to inspect",
    "there is a fire sprinkler leaking",
    "we have fire trucks outside",
    "we have fire codes to meet",
    "he passed out business cards",
    "someone passed out flyers",
    "I passed out some flyers",
    "I was shocked by the price",
    "I'm shocked at the bill",
    "I got shocked by the price",
    "I don't see flames",
    "there are no flames",
    "it's not leaking gas",
    "the gas line is not broken",
  ])("stays quiet: %s", (text) => expect(safetyReason(caller(text))).toBeNull());

  // Final review (PR 152): plural alarms, "went off", and a collapse that hurts somebody.
  it.each([
    ["our fire alarms are going off", "caller_emergency"],
    ["the smoke alarms are going off", "caller_emergency"],
    ["the smoke detectors are going off", "caller_emergency"],
    ["the carbon monoxide alarms are going off", "carbon_monoxide"],
    ["the co detectors are going off", "carbon_monoxide"],
    ["the fire alarm went off", "caller_emergency"],
    ["my smoke alarm has been going off", "caller_emergency"],
    ["the fence collapsed on my son", "caller_emergency"],
    ["the shelf collapsed on my mom", "caller_emergency"],
    ["the gutter collapsed on a worker", "caller_emergency"],
    ["the worker fixing the pipe collapsed", "caller_emergency"],
    ["the man working on the sewer line just collapsed", "caller_emergency"],
    ["no he collapsed", "caller_emergency"],
    ["the shelf collapsed onto my son", "caller_emergency"],
    ["my brother fixing the fence collapsed", "caller_emergency"],
  ])("%s -> %s", (text, reason) => expect(safetyReason(caller(text))).toBe(reason));

  // Q147e: one person who is not moving.
  it.each([
    ["he fell off the roof and he isn't moving", "caller_emergency"],
    ["My husband fell off the roof. He isn't moving.", "caller_emergency"],
    ["no, he isn't moving", "caller_emergency"],
    ["my dad fell and he's not moving", "caller_emergency"],
    ["my brother isn't moving", "caller_emergency"],
    ["my sister is not moving", "caller_emergency"],
    ["grandma isn't moving", "caller_emergency"],
    ["grandpa's not moving", "caller_emergency"],
    ["someone isn't moving", "caller_emergency"],
    ["somebody is not moving", "caller_emergency"],
    ["our tenant isn't moving", "caller_emergency"],
    ["the neighbor isn't moving", "caller_emergency"],
    ["my roofer fell off the roof and isn't moving", "caller_emergency"],
    ["one of the guys fell off the roof and is not moving", "caller_emergency"],
    ["a man out here isn't moving on the ground", "caller_emergency"],
    ["he isn't moving any more", "caller_emergency"],
    ["my dad isn't moving yet", "caller_emergency"],
    ["he fell and isn't moving yet", "caller_emergency"],
    ["fell off the ladder and isn't moving", "caller_emergency"],
    ["he's on the floor and isn't moving", "caller_emergency"],
    ["he isn't moving over here", "caller_emergency"],
    ["he's not moving up there", "caller_emergency"],
    ["my dad isn't moving off the ground", "caller_emergency"],
    ["she's not moving any longer", "caller_emergency"],
    ["he's not moving with blood everywhere", "caller_emergency"],
    ["he's not moving on the floor", "caller_emergency"],
    ["one of my guys fell down the back stairs and is not moving", "caller_emergency"],
  ])("%s -> %s", (text, reason) => expect(safetyReason(caller(text))).toBe(reason));

  it.each([
    "the garage door isn't moving",
    "the fan is not moving",
    "they're not moving",
    "he's not moving until March",
    "she isn't moving out",
    "my husband isn't moving the furniture",
    "he isn't moving to Austin",
    "the shingles fell off the roof",
    "he's not moving forward with the job",
    "my wife isn't moving ahead with it",
    "he isn't moving fast on the estimate",
    "she isn't moving quickly enough",
    "he isn't moving any boxes",
    "my dad isn't moving anywhere",
    "the price fell and isn't moving",
  ])("stays quiet: %s", (text) => expect(safetyReason(caller(text))).toBeNull());

  it("a very long turn stays fast: the negation is looked for just before the match only", () => {
    const started = performance.now();
    expect(safetyReason(caller("don't smell gas ".repeat(10_000)))).toBeNull();
    expect(performance.now() - started).toBeLessThan(1_500);
  });

  it("Q147e: very long turns of near misses stay fast", () => {
    const started = performance.now();
    expect(safetyReason(caller("he isn't moving out ".repeat(10_000)))).toBeNull();
    expect(safetyReason(caller("fell off the roof and isn't ".repeat(10_000)))).toBeNull();
    expect(safetyReason(caller("fell on the floor ".repeat(10_000)))).toBeNull();
    expect(performance.now() - started).toBeLessThan(1_500);
  });

  it("never matches what the assistant said", () => {
    expect(safetyReason([{ seq: 0, speaker: "assistant", startedAt: null, durationMs: null, text: "If you smell gas, leave the house and call 911." }])).toBeNull();
  });
});
