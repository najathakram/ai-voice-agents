import { cn } from "@/lib/utils";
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
    <span className={cn("inline-flex items-center rounded-md px-2 py-0.5 text-xs font-medium whitespace-nowrap", tone[t])}>
      {children}
    </span>
  );
}

const DISPOSITION: Record<CallDisposition, { label: string; t: keyof typeof tone }> = {
  unknown: { label: "Not classified", t: "neutral" },
  lead_captured: { label: "Lead captured", t: "info" },
  booked: { label: "Booked", t: "success" },
  callback_requested: { label: "Callback requested", t: "warning" },
  transferred: { label: "Transferred", t: "info" },
  info_only: { label: "Information only", t: "neutral" },
  spam: { label: "Spam", t: "neutral" },
  abandoned: { label: "Caller hung up", t: "neutral" },
};

export function DispositionBadge({ value }: { value: CallDisposition }) {
  const d = DISPOSITION[value];
  return <Pill t={d.t}>{d.label}</Pill>;
}

export function StatusBadge({ value }: { value: CallStatus }) {
  if (value === "failed") return <Pill t="danger">Call failed</Pill>;
  if (value === "in_progress") return <Pill t="neutral">Processing</Pill>;
  return null;
}

export function FollowUpBadge({ value }: { value: FollowUpStatus }) {
  if (value === "needs_action") return <Pill t="warning">Needs follow-up</Pill>;
  if (value === "done") return <Pill t="success">Followed up</Pill>;
  return null;
}
