"use client";

import { useActionState } from "react";
import { Button } from "@/components/ui/button";
import { setFollowUpStatus, type FollowUpActionState } from "@/modules/calls/actions";
import type { FollowUpStatus } from "@/modules/calls/types";

export function FollowUpControl({ callId, current }: { callId: string; current: FollowUpStatus }) {
  const [state, action, pending] = useActionState<FollowUpActionState, FormData>(setFollowUpStatus, null);
  const next: { status: FollowUpStatus; label: string; variant: "default" | "outline" }[] =
    current === "needs_action"
      ? [{ status: "done", label: "Mark followed up", variant: "default" }]
      : current === "done"
        ? [{ status: "needs_action", label: "Reopen follow-up", variant: "outline" }]
        : [{ status: "needs_action", label: "Flag for follow-up", variant: "outline" }];

  return (
    <form action={action} className="flex flex-wrap items-center gap-3">
      <input type="hidden" name="callId" value={callId} />
      {next.map((n) => (
        <Button key={n.status} type="submit" name="status" value={n.status} variant={n.variant} disabled={pending} className="min-h-11">
          {pending ? "Saving…" : n.label}
        </Button>
      ))}
      <p role="status" aria-live="polite" className={state?.ok === false ? "text-sm text-destructive" : "text-sm text-muted-foreground"}>
        {state?.message}
      </p>
    </form>
  );
}
