import { TriangleAlert } from "lucide-react";
import { cn } from "@/lib/utils";
import { DETAILS_STILL_COMING_TEXT } from "@/modules/ops/thresholds";
import type { CallDisposition, CallStatus, FollowUpStatus } from "@/modules/calls/types";

const tone = {
  neutral: "bg-muted text-muted-foreground",
  success: "bg-success-soft text-success",
  warning: "bg-warning-soft text-warning",
  danger: "bg-danger-soft text-danger",
  info: "bg-info-soft text-info",
} as const;

function Pill({ t, children }: { t: keyof typeof tone; children: React.ReactNode }) {
  return (
    <span className={cn("inline-flex items-center gap-1.5 rounded-full px-2.5 py-0.5 text-xs font-medium whitespace-nowrap", tone[t])}>
      <span aria-hidden="true" className="size-1.5 shrink-0 rounded-full bg-current" />
      {children}
    </span>
  );
}

const DISPOSITION: Record<Exclude<CallDisposition, "unknown">, { label: string; t: keyof typeof tone }> = {
  lead_captured: { label: "Lead captured", t: "info" },
  booked: { label: "Booked", t: "success" },
  booking_pending: { label: "Waiting on a booking", t: "warning" },
  callback_requested: { label: "Callback requested", t: "warning" },
  transferred: { label: "Transferred", t: "info" },
  info_only: { label: "Information only", t: "neutral" },
  spam: { label: "Spam", t: "neutral" },
  abandoned: { label: "Caller hung up", t: "neutral" },
};

export function DispositionBadge({ value }: { value: CallDisposition }) {
  if (value === "unknown") return null;
  const d = DISPOSITION[value];
  return <Pill t={d.t}>{d.label}</Pill>;
}

export function StatusBadge({ value }: { value: CallStatus }) {
  if (value === "failed") return <Pill t="danger">Call failed</Pill>;
  if (value === "in_progress") return <Pill t="neutral">Processing</Pill>;
  return null;
}

/**
 * Muted label on a call that never got its full details and is over an hour old (the server decides with
 * detailsStillComing, so the client never reads the clock). Says nothing about when the details will arrive.
 */
export function DetailsBadge({ pending }: { pending: boolean }) {
  if (!pending) return null;
  return <Pill t="neutral">{DETAILS_STILL_COMING_TEXT}</Pill>;
}

/** Shown on a call that needs the owner (see needReason in modules/calls/triage). */
export function NeedBadge({ transferNotChecked = false }: { transferNotChecked?: boolean }) {
  return <Pill t="warning">{transferNotChecked ? "Transferred, not checked" : "Needs you"}</Pill>;
}

/** An emergency report (calls.urgency). Words and an icon, never colour alone. */
export function UrgentBadge() {
  return (
    <span className={cn("inline-flex items-center gap-1 rounded-md px-2 py-0.5 text-xs font-semibold whitespace-nowrap", "bg-urgent-soft text-urgent")}>
      <TriangleAlert className="size-3.5 shrink-0" aria-hidden="true" />
      Urgent
    </span>
  );
}

export function FollowUpBadge({ value }: { value: FollowUpStatus }) {
  if (value === "needs_action") return <Pill t="warning">Needs follow-up</Pill>;
  if (value === "done") return <Pill t="success">Followed up</Pill>;
  return null;
}
