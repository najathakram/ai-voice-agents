/** Today treats a business as live once setup is done, or once it has answered a call in the last 7 days (an onboarding business can take test calls). */
export function isLive(status: "onboarding" | "active" | "suspended", answered7d: number): boolean {
  return status !== "onboarding" || answered7d > 0;
}
