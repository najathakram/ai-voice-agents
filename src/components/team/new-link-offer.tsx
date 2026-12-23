"use client";

import { useState } from "react";
import { Button } from "@/components/ui/button";
import { requestNewLink } from "@/modules/team/actions";

/**
 * "Send me a new link" on the expired-link page. It takes no address: the email goes to the address the invitation was
 * sent to, and the words say only what the page can know.
 */
export function NewLinkOffer({ invitationId }: { invitationId: string }) {
  const [state, setState] = useState<"idle" | "sending" | "sent" | "failed">("idle");
  return (
    <div className="flex flex-col gap-2">
      <Button
        type="button"
        className="min-h-11 w-full"
        disabled={state === "sending" || state === "sent"}
        onClick={async () => {
          setState("sending");
          try {
            await requestNewLink({ invitationId });
            setState("sent");
          } catch {
            setState("failed");
          }
        }}
      >
        {state === "sending" ? "Sending" : "Send me a new link"}
      </Button>
      <p role="status" className="text-sm text-muted-foreground">
        {state === "sent" ? "If your invitation is still open, a new link is on its way to the address it was sent to. It can take a minute." : ""}
        {state === "failed" ? "Your request could not be sent. Try again." : ""}
      </p>
    </div>
  );
}
