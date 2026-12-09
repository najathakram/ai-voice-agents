import { cn } from "@/lib/utils";
import { STAGE_LABEL, type Stage } from "@/modules/customers/types";

const TONE: Record<Stage, string> = {
  new: "bg-info-soft text-info",
  contacted: "bg-muted text-muted-foreground",
  visit_booked: "bg-info-soft text-info",
  quoted: "bg-warning-soft text-warning",
  won: "bg-success-soft text-success",
  lost: "bg-muted text-muted-foreground",
};

export function StageBadge({ stage }: { stage: Stage }) {
  return (
    <span className={cn("inline-flex items-center rounded-md px-2 py-0.5 text-xs font-medium whitespace-nowrap", TONE[stage])}>
      {STAGE_LABEL[stage]}
    </span>
  );
}
