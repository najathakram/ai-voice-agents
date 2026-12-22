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
    expect(recordingPanel({ consentState: "unknown", recordingState: "deleted", hasUrl: false })).toMatchObject({ kind: "message", text: expect.stringContaining("deleted") });
  });

  it("pending copy says it is being saved", () => {
    expect(recordingPanel({ consentState: "unknown", recordingState: "pending", hasUrl: false })).toEqual({
      kind: "message",
      text: "The recording is being saved. It will appear here soon.",
    });
  });

  it("failed copy has no retry control", () => {
    const panel = recordingPanel({ consentState: "unknown", recordingState: "failed", hasUrl: false });
    expect(panel).toEqual({ kind: "message", text: "The recording could not be saved from the phone service." });
    expect(panel.kind).not.toBe("unavailable");
    expect(JSON.stringify(panel)).not.toMatch(/try again/i);
  });

  it("the new copy has no en or em dashes", () => {
    for (const state of ["pending", "failed"] as const) {
      const panel = recordingPanel({ consentState: "unknown", recordingState: state, hasUrl: false });
      expect(JSON.stringify(panel)).not.toMatch(/[\u2013\u2014]/);
    }
  });

  it("Q88: a refused call says nothing is kept, and never that the call was not recorded", () => {
    const panel = recordingPanel({ consentState: "refused", recordingState: "withheld", hasUrl: false });
    expect(panel).toEqual({ kind: "message", text: "No recording is kept because the caller declined recording." });
  });
});
