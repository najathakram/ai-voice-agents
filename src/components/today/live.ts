import type { ServiceState } from "@/modules/billing/service-state";

export type TodayState = "stopped" | "live" | "setup";

/**
 * What Today may claim. "stopped": the business is out of service (Q104), so callers get the holding line; a state that could
 * not be read is not stopped. Otherwise "live" once setup is done, or once a call was answered in the last 7 days (an
 * onboarding business can take test calls), else "setup".
 */
export function todayState(status: "onboarding" | "active" | "suspended", answered7d: number, service: ServiceState): TodayState {
  if (service === "lapsed" || service === "suspended") return "stopped";
  return status !== "onboarding" || answered7d > 0 ? "live" : "setup";
}
