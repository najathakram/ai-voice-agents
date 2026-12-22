import { describe, expect, it } from "vitest";
import { FIXED_LINES } from "@/modules/receptionist/fixed-lines";
import { KnowledgeContentSchema } from "@/modules/receptionist/types";

// Q131: a business's own notice must say that the call is recorded. Synthetic sentences only.
const accepts = (notice: string) => KnowledgeContentSchema.shape.recordingNotice.safeParse(notice).success;

const REFUSED = [
  "This call is not recorded.",
  "This call isn't recorded.",
  "This call isn\u2019t being recorded.",
  "Calls aren't recorded here.",
  "This call won't be recorded.",
  "This call will never be recorded.",
  "We never record calls.",
  "We do not record this call.",
  "We don't keep a recording of this call.",
  "There is no recording of this call.",
  "No recording is made.",
  "No calls are recorded.",
  "Nothing on this call is recorded.",
  "None of our calls are recorded.",
  "Recording is off.",
  "Call recording is turned off.",
  "This call is off the record.",
  "This call is unrecorded.",
  "Not recorded: this call.",
  "Recorded? This call is not.",
  "This call is recorded? No.",
  "This call is recorded. No it isn't.",
  "This call may be recorded. In fact we never record calls.",
  "This call may be recorded, but it usually is not.",
  "This call may be recorded but not by us.",
  "This call is recorded only if you ask.",
  "This call is recorded if you say yes.",
  "This call is recorded for no one.",
  "If you want this call recorded, say so.",
  "Your privacy matters, so nothing is saved.",
  "Thanks for calling.",
  "Esta llamada no se graba.",
  "No grabamos las llamadas.",
];

const ACCEPTED = [
  FIXED_LINES.recording_notice.en,
  "This call is recorded.",
  "This call may be recorded.",
  "This call may be recorded to help us serve you.",
  "Calls are recorded.",
  "All calls may be monitored or recorded for quality and training purposes.",
  "Please note that this call is being recorded.",
  "Please be aware this call is recorded for our records.",
  "For quality purposes, this call may be recorded.",
  "We record this call so we can help you.",
  "We may record calls for training.",
  "We're recording this call.",
  "Your call will be recorded and transcribed.",
  "You are being recorded.",
  "Just so you know, this call\u2019s being recorded.",
  "This call is recorded. If you don\u2019t want to be recorded, please tell us.",
  "This call is recorded, but you can ask us not to keep it.",
  "This call is recorded, if you object, just say so.",
  "This call may be recorded. If you prefer not to be recorded, let us know.",
  "This call is recorded. If you'd rather we did not keep it, tell me.",
  "This call is recorded. Tell us if you don't want us to keep it.",
  "This call is recorded. If you do not wish to be recorded, hang up now.",
  "This call is recorded. You can opt out at any time.",
  "This call may be recorded. If you would rather not be recorded, just say so.",
  "This call is recorded. You can ask us not to record this call.",
  "We may be recording this call.",
  "This call is recorded; if you don't want that, say so and we won't keep the recording.",
];

describe("Q131: a business's own recording notice", () => {
  it.each(REFUSED)("is refused: %s", (notice) => {
    expect(accepts(notice)).toBe(false);
  });

  it.each(ACCEPTED)("is accepted: %s", (notice) => {
    expect(accepts(notice)).toBe(true);
  });

  it("the refusal tells the owner the standard sentence to use", () => {
    const r = KnowledgeContentSchema.shape.recordingNotice.safeParse("Recording is off.");
    expect(r.error?.issues[0]?.message).toContain(FIXED_LINES.recording_notice.en);
  });
});
