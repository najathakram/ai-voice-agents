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
    FIXED_LINES.recording_notice.en,
  ])("not a refusal: %s", (said) => expect(refusesRecording(said)).toBe(false));
});
