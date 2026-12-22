/** What the call details say about recording consent. The record only knows a yes, a no, or nothing yet. */
export function consentLabel(state: "unknown" | "granted" | "refused"): string {
  return state === "granted" ? "Given" : state === "refused" ? "Declined" : "No answer on file";
}
