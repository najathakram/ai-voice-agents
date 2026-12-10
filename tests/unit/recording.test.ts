import { describe, expect, it } from "vitest";
import { recordingPanel } from "@/modules/calls/recording";

describe("recordingPanel (A8: say only what the record says)", () => {
  it("says no recording exists only when the record says none", () => {
    expect(recordingPanel({ consentState: "unknown", recordingState: "none", hasUrl: false })).toEqual({
      kind: "message",
      text: "No recording exists for this call.",
    });
  });

  it("a recording that exists but has no link is a load failure with Try again, never 'no recording'", () => {
    const panel = recordingPanel({ consentState: "granted", recordingState: "available", hasUrl: false });
    expect(panel).toEqual({ kind: "unavailable", text: "The recording could not be loaded." });
  });

  it("a recording with a link is a player", () => {
    expect(recordingPanel({ consentState: "granted", recordingState: "available", hasUrl: true })).toEqual({ kind: "player" });
  });

  it("keeps the other honest messages", () => {
    expect(recordingPanel({ consentState: "refused", recordingState: "none", hasUrl: false }).kind).toBe("message");
    expect(recordingPanel({ consentState: "unknown", recordingState: "pending", hasUrl: false })).toMatchObject({ kind: "message", text: expect.stringContaining("not been stored yet") });
    expect(recordingPanel({ consentState: "unknown", recordingState: "failed", hasUrl: false })).toMatchObject({ kind: "message", text: "The recording could not be retrieved." });
    expect(recordingPanel({ consentState: "unknown", recordingState: "deleted", hasUrl: false })).toMatchObject({ kind: "message", text: expect.stringContaining("deleted") });
  });
});
