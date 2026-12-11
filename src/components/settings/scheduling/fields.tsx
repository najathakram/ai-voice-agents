import type { ReactNode } from "react";
import { Label } from "@/components/ui/label";

/** Native select, styled like the Input (44 px tall, visible focus). Same class as the Business and Team screens. */
export const selectClass =
  "h-11 w-full min-w-0 rounded-md border border-input bg-background px-3 text-base shadow-xs outline-none transition-[color,box-shadow] focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring disabled:cursor-not-allowed disabled:opacity-60 aria-invalid:border-destructive md:text-sm";

/** The ids a control uses so its hint and its error are read with it. */
export function describedBy(id: string, hint: string | undefined, error: string | undefined): string | undefined {
  const parts = [hint ? `${id}-hint` : null, error ? `${id}-err` : null].filter(Boolean);
  return parts.length > 0 ? parts.join(" ") : undefined;
}

/** A label, the control, an optional hint and an optional error. The control sets `id`, `aria-invalid` and `aria-describedby` itself. */
export function Field({
  id,
  label,
  hint,
  error,
  className,
  children,
}: {
  id: string;
  label: string;
  hint?: string;
  error?: string;
  className?: string;
  children: ReactNode;
}) {
  return (
    <div className={`flex flex-col gap-1.5 ${className ?? ""}`}>
      <Label htmlFor={id}>{label}</Label>
      {children}
      {hint && (
        <p id={`${id}-hint`} className="text-sm text-muted-foreground">
          {hint}
        </p>
      )}
      {error && (
        <p id={`${id}-err`} className="text-sm text-destructive">
          {error}
        </p>
      )}
    </div>
  );
}

/** Puts focus back on the control marked `data-return="<key>"` (the one that opened a dialog). Safe when it is gone. */
export function focusReturn(key: string): () => void {
  return () => document.querySelector<HTMLElement>(`[data-return="${key}"]`)?.focus();
}
