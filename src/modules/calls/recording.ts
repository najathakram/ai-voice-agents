import type { CallDetail } from "./queries";

export const SIGNED_URL_SECONDS = 300;

const COPY = {
  none: "No recording exists for this call.",
  pending: "The recording is being saved. It will appear here soon.",
  failed: "The recording could not be saved from the phone service.",
  deleted: "The recording was deleted under your retention policy.",
  withheld: "This call was not recorded because the caller declined recording.",
  unavailable: "The recording could not be loaded.",
} as const;

export type RecordingPanel =
  | { kind: "message"; text: string }
  | { kind: "unavailable"; text: string }
  | { kind: "player" };

/** What the recording box shows. "No recording exists" is said only when the record says there is none. */
export function recordingPanel(call: {
  consentState: CallDetail["consentState"];
  recordingState: CallDetail["recordingState"];
  hasUrl: boolean;
}): RecordingPanel {
  if (call.consentState === "refused") return { kind: "message", text: COPY.withheld };
  switch (call.recordingState) {
    case "available":
      return call.hasUrl ? { kind: "player" } : { kind: "unavailable", text: COPY.unavailable };
    case "pending":
    case "failed":
    case "deleted":
    case "none":
      return { kind: "message", text: COPY[call.recordingState] };
    case "withheld":
      return { kind: "message", text: COPY.withheld };
  }
}
