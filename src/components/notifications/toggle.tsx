"use client";

import { Switch } from "radix-ui";
import { cn } from "@/lib/utils";

/**
 * A switch with a 44 px touch area. The visible track is 48 by 28; an invisible layer around it widens the target.
 * Name it with `aria-labelledby` or `aria-label`; a disabled switch must say why in nearby text.
 */
export function Toggle({
  checked,
  onCheckedChange,
  disabled,
  busy,
  describedBy,
  ...name
}: {
  checked: boolean;
  onCheckedChange: (next: boolean) => void;
  disabled?: boolean;
  /** A save is running: said to screen readers, and the switch keeps the keyboard focus (`disabled` would drop it). The caller ignores taps. */
  busy?: boolean;
  describedBy?: string;
  id?: string;
  "aria-label"?: string;
  "aria-labelledby"?: string;
}) {
  return (
    <Switch.Root
      {...name}
      checked={checked}
      onCheckedChange={onCheckedChange}
      disabled={disabled}
      aria-disabled={busy || undefined}
      aria-describedby={describedBy}
      className={cn(
        "relative inline-flex h-7 w-12 shrink-0 items-center rounded-full border-2 p-0.5 transition-colors outline-none after:absolute after:-inset-2 after:content-[''] focus-visible:ring-[3px] focus-visible:ring-ring disabled:cursor-not-allowed disabled:opacity-50 aria-disabled:opacity-50",
        checked ? "border-primary bg-primary" : "border-muted-foreground bg-muted",
      )}
    >
      <Switch.Thumb
        className={cn(
          "pointer-events-none block size-5 rounded-full transition-transform data-[state=checked]:translate-x-5 data-[state=unchecked]:translate-x-0",
          checked ? "bg-primary-foreground" : "bg-muted-foreground",
        )}
      />
    </Switch.Root>
  );
}
