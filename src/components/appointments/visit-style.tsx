import type { CSSProperties } from "react";
import { Check, CircleCheck, Clock, TriangleAlert } from "lucide-react";
import { cn } from "@/lib/utils";
import type { Presented } from "./present";
import { staffColorVar } from "./model";
import type { StaffColor } from "@/modules/scheduling/types";

/**
 * How a visit is drawn. Colour is never alone: the staff colour is a left edge, the state is a word (the label), a line
 * pattern (dashed, striped) and an icon.
 */

const STRIPES = "repeating-linear-gradient(135deg, transparent 0 6px, color-mix(in oklab, var(--muted-foreground) 20%, transparent) 6px 12px)";

export function surfaceFor(p: Presented, color: StaffColor): { className: string; style: CSSProperties } {
  const style: CSSProperties = { borderLeftColor: staffColorVar(color) };
  let className = "border border-l-4 bg-card text-foreground";
  if (p.style === "dashed") className = "border border-l-4 border-dashed border-input bg-card text-foreground";
  if (p.style === "striped") {
    className = "border border-l-4 bg-card text-foreground";
    style.backgroundImage = STRIPES;
  }
  if (p.style === "alert") {
    className = "border border-l-4 border-warning bg-warning-soft text-foreground";
    style.borderLeftColor = "var(--warning)";
  }
  if (p.style === "muted") className = "border border-l-4 bg-muted text-muted-foreground";
  return { className, style };
}

export function StatusIcon({ p, className }: { p: Presented; className?: string }) {
  const cls = cn("size-3.5 shrink-0", className);
  if (p.group === "needs_person") return <TriangleAlert className={cls} aria-hidden="true" />;
  if (p.group === "pending") return <Clock className={cls} aria-hidden="true" />;
  if (p.style === "muted") return <Check className={cls} aria-hidden="true" />;
  return <CircleCheck className={cls} aria-hidden="true" />;
}

export const FOCUS_RING = "focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-ring";
