import { Clock } from "lucide-react";
import { DELAYED_NOTE_TEXT } from "@/modules/ops/thresholds";

/**
 * The one calm line a business owner sees when new calls are late. Nothing at all when normal: no "Up to date",
 * no "Not checked yet", no numbers. Icon plus text (never colour alone), plain reading order, not a live region
 * (the screen already has its own status region, L-015). The Delayed state comes from the ops snapshot, which needs
 * two bad checks in a row, so one slow minute never shows this.
 */
export function DelayedNote({ delayed }: { delayed: boolean }) {
  if (!delayed) return null;
  return (
    <p data-delayed-note className="flex items-start gap-1.5 text-xs text-muted-foreground">
      <Clock className="mt-0.5 size-3.5 shrink-0" aria-hidden="true" />
      <span>{DELAYED_NOTE_TEXT}</span>
    </p>
  );
}
