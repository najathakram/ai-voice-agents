"use client";

import { useId, useState } from "react";
import { useRouter } from "next/navigation";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { restoreFocusTo } from "@/components/customers/focus";
import { formatDateTime } from "@/lib/format";
import { publishReceptionist, rollBackReceptionist } from "@/modules/receptionist/agent-actions";
import { agentMessage } from "@/modules/receptionist/agent-screen";
import type { PublishView } from "@/modules/receptionist/publish-server";

const card = "flex flex-col gap-4 rounded-lg border bg-card p-4";
const PUBLISH_ID = "receptionist-publish";
const ROLLBACK_ID = "receptionist-rollback";

type Ask = "publish" | "rollback";

/** What callers hear, kept in step with the receptionist: live version, unpublished changes, Publish and Roll back (owners). */
export function PublishSection({ isOwner, view, timezone }: { isOwner: boolean; view: PublishView | null; timezone: string }) {
  const ids = useId();
  const router = useRouter();
  const [ask, setAsk] = useState<Ask | null>(null);
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState<{ text: string; error: boolean } | null>(null);

  const heading = (
    <h2 id="publish-heading" className="text-lg font-semibold">
      What callers hear
    </h2>
  );
  if (!view) {
    return (
      <section aria-labelledby="publish-heading" className={card}>
        {heading}
        <p className="text-sm text-muted-foreground">This could not be loaded. Reload the page to try again.</p>
      </section>
    );
  }
  if (view.missing) {
    return (
      <section aria-labelledby="publish-heading" className={card} data-testid="publish-section">
        {heading}
        <p className="text-sm" data-testid="publish-missing">
          {view.missing === "agent"
            ? "Your receptionist is not connected to the phone service yet. The platform admin connects it. Nothing is needed from you."
            : "The phone service key has not been added yet. The platform admin adds it. Nothing is needed from you."}
        </p>
      </section>
    );
  }

  async function go() {
    const which = ask;
    setBusy(true);
    try {
      const r = await (which === "rollback" ? rollBackReceptionist() : publishReceptionist());
      setStatus(r.ok ? { text: which === "rollback" ? "Rolled back. Callers hear the previous version." : "Published. Callers hear the new version.", error: false } : { text: agentMessage(r.code), error: true });
      setAsk(null);
      router.refresh();
    } catch {
      setStatus({ text: agentMessage("failed"), error: true });
      setAsk(null);
    } finally {
      setBusy(false);
    }
  }

  const canPublish = isOwner && view.hasKnowledge && view.hasChanges;
  const why = !isOwner
    ? "Only an owner can publish or roll back."
    : !view.hasKnowledge
      ? "Publish your questions and answers first. Only published facts go to callers."
      : !view.hasChanges
        ? "Nothing new to publish."
        : "Sends your published questions and answers to callers.";

  return (
    <section aria-labelledby="publish-heading" className={card} data-testid="publish-section">
      <div className="flex flex-wrap items-center justify-between gap-2">
        {heading}
        <Badge variant={view.live ? "default" : "outline"} data-testid="publish-state">
          {view.live ? `Live: version ${view.live.version}` : "Nothing live yet"}
        </Badge>
      </div>
      <p className="text-sm">
        {view.live ? `Callers hear version ${view.live.version}, published ${formatDateTime(view.live.publishedAt, timezone)}.` : "Your receptionist has not been published yet."}{" "}
        {view.hasKnowledge ? (view.hasChanges ? "You have published changes that callers do not hear yet." : "Callers hear everything you have published.") : "You have no published questions and answers yet."}
      </p>
      <p className="text-sm text-muted-foreground">
        Live transfer to a person is not on yet. Your receptionist takes a message and offers a callback instead. Approved prices apply on calls straight away.
      </p>
      {isOwner ? (
        <div className="flex flex-wrap items-center gap-2">
          <Button id={PUBLISH_ID} type="button" className="min-h-11" disabled={!canPublish || busy} aria-describedby={`${ids}-why`} onClick={() => setAsk("publish")}>
            Publish
          </Button>
          {view.canRollBack ? (
            <Button id={ROLLBACK_ID} type="button" variant="outline" className="min-h-11" disabled={busy} onClick={() => setAsk("rollback")}>
              Roll back to the previous version
            </Button>
          ) : null}
        </div>
      ) : null}
      <p id={`${ids}-why`} className="text-sm text-muted-foreground">
        {why}
      </p>
      <p role="status" className={`min-h-5 text-sm ${status?.error ? "text-destructive" : "text-muted-foreground"}`}>
        {status?.text ?? ""}
      </p>
      <Dialog open={ask !== null} onOpenChange={(o) => !busy && !o && setAsk(null)}>
        <DialogContent onCloseAutoFocus={restoreFocusTo(ask === "rollback" ? ROLLBACK_ID : PUBLISH_ID)} data-testid="publish-dialog">
          <DialogHeader>
            <DialogTitle>{ask === "rollback" ? "Roll back to the previous version?" : "Publish to callers?"}</DialogTitle>
            <DialogDescription>
              {ask === "rollback"
                ? "Callers will hear the previous version again. Your later changes stop reaching callers until you publish again. Calls already in progress are not changed."
                : `Callers will hear your published greeting, questions and answers${view.live ? `, replacing version ${view.live.version}` : ""}. Calls already in progress are not changed. Live transfer stays off.`}
            </DialogDescription>
          </DialogHeader>
          <DialogFooter className="gap-2 sm:gap-2">
            <Button type="button" variant="outline" className="min-h-11" disabled={busy} onClick={() => setAsk(null)}>
              Cancel
            </Button>
            <Button type="button" className="min-h-11" disabled={busy} onClick={go}>
              {ask === "rollback" ? "Roll back" : "Publish"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </section>
  );
}
