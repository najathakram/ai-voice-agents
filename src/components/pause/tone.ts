import type { PauseView } from "@/modules/pause/types";

/** Semantic token classes for a pause view's tone (docs/24: amber for action required, green only for success). */
export const TONE_CLASS: Record<PauseView["tone"], string> = {
  neutral: "border bg-card text-card-foreground",
  progress: "border bg-muted text-foreground",
  paused: "border-success/40 bg-success-soft text-foreground",
  warning: "border-warning/40 bg-warning-soft text-foreground",
};
