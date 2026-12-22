import { describe, expect, it } from "vitest";
import { refusesRecording } from "@/modules/calls/refusal-words";
import { FIXED_LINES } from "@/modules/receptionist/fixed-lines";

describe("refusesRecording", () => {
  it.each([
    "Don't record me",
    "I don't want to be recorded",
    "I do not want this recorded",
    "please stop recording",
    "Please don't record this call",
    "I'd rather not be recorded",
    "I'd prefer not to be recorded",
    "I'd rather you didn't record this",
    "can you not record this",
    "I do not consent to being recorded",
    "I don't agree to recording",
    "I don’t like being recorded",
    "don't keep the recording",
    "I don't want you to keep the recording",
    "delete the recording",
    "please no recording",
    "I don't want this call to be recorded",
    "Stop the recording",
    "Turn off the recording",
    "I'm not okay with being recorded",
    "I refuse to be recorded",
    "Don't keep it",
    "No, please don't keep it",
    // Kept from the first version of the pattern: a bare object that still ends the clause.
    "Please don't record this.",
    "don't record anything",
  ])("a refusal: %s", (said) => expect(refusesRecording(said)).toBe(true));

  it.each([
    "I don't mind being recorded",
    "That's fine, record it",
    "I don't care if you record",
    "is this being recorded?",
    "I want a copy of the recording",
    "my security camera won't stop recording",
    "the cameras don't record at night",
    "my cameras don't record.",
    "I need a new DVR, it stopped recording",
    "do not record my name wrong",
    "No",
    "I don't like talking to a recording",
    "I don't want to hear a recording",
    "I don't want to lose the recording",
    "The cameras outside don't record.",
    "The new ones don't record",
    "How do I get my camera to stop recording?",
    "my system says do not record",
    "turn off the recording on my camera",
    FIXED_LINES.recording_notice.en,
  ])("not a refusal: %s", (said) => expect(refusesRecording(said)).toBe(false));
});
