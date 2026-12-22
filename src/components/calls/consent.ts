/** What the call details say about recording consent. The record only knows a yes, a no, or nothing yet. */
export function consentLabel(state: "unknown" | "granted" | "refused"): string {
  return state === "granted" ? "Given" : state === "refused" ? "Declined" : "No answer on file";
}

/** What a list shows in place of a summary. A refused call never gets one (Q88). */
export function noSummaryLabel(refused: boolean | undefined): string {
  return refused ? "No summary kept" : "No summary yet";
}
