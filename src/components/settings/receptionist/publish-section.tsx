"use client";

import { useTenantStamp } from "@/components/app-shell/tenant-stamp";
import { useId, useRef, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { restoreFocusTo } from "@/components/customers/focus";
import { formatDateTime } from "@/lib/format";
import { publishReceptionist, rollBackReceptionist, saveWording } from "@/modules/receptionist/agent-actions";
import { agentMessage, transferNote, openingLabel, type Opening } from "@/modules/receptionist/agent-screen";
import type { PublishView } from "@/modules/receptionist/publish-server";

const card = "flex flex-col gap-4 rounded-lg border bg-card p-4";
const PUBLISH_ID = "receptionist-publish";
const ROLLBACK_ID = "receptionist-rollback";

type Ask = "publish" | "rollback";

const UNFINISHED = {
  publish: "The last update did not finish. Callers may hear either version.",
  rollback: "The roll back did not finish. Callers may hear either version. Roll back again to finish it, or publish to send your latest version.",
} as const;

/** What callers hear, kept in step with the receptionist: live version, unpublished changes, Publish and Roll back (owners). */
export function PublishSection({
  isOwner,
  view,
  timezone,
  opening,
  revision,
  baseId,
  typing = false,
}: {
  isOwner: boolean;
  view: PublishView | null;
  timezone: string;
  /** Q143: the words the call opens with; owners and managers (whoever sees this screen) may both save a draft. */
  opening: Opening | null;
  revision: number | null;
  baseId: string | null;
  /** A question is half typed: a new draft would drop it. */
  typing?: boolean;
}) {
  const ids = useId();
  const router = useRouter();
  const tenantId = useTenantStamp();
  const [ask, setAsk] = useState<Ask | null>(null);
  // `ask` is already null while the dialog closes, so the button to give focus back to is kept here.
  const lastAsk = useRef<Ask>("publish");
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState<{ text: string; error: boolean } | null>(null);

  const statusRef = useRef<HTMLParagraphElement>(null);
  const statusLine = (
    <p ref={statusRef} tabIndex={-1} role="status" className={`min-h-5 text-sm outline-none ${status?.error ? "text-destructive" : "text-muted-foreground"}`}>
      {status?.text ?? ""}
    </p>
  );
  async function saveStandardNotice(greeting: string) {
    setBusy(true);
    setStatus(null);
    try {
      const r = await saveWording({ tenantId, greeting, recordingNotice: "", revision, baseId });
      setStatus(r.ok ? { text: "Saved as a draft with the standard notice. Approve it, then publish.", error: false } : { text: agentMessage(r.code), error: true });
      // The button goes away with the old notice; focus stays on what happened.
      if (r.ok) statusRef.current?.focus();
      if (r.ok || (r.code !== "stale" && r.code !== "stale_tenant")) router.refresh();
    } catch {
      setStatus({ text: agentMessage("failed"), error: true });
    } finally {
      setBusy(false);
    }
  }
  const words = opening ? (
    <div className="flex flex-col gap-2">
      <p className="text-sm [overflow-wrap:anywhere]" data-testid="opening">
        <span className="font-medium">{openingLabel(opening, view?.liveOpening)}</span> “{opening.text}”
      </p>
      {opening.ownNotice ? (
        <div>
          <Button type="button" variant="outline" className="min-h-11" disabled={busy || typing} aria-describedby={typing ? `${ids}-typing` : undefined} onClick={() => saveStandardNotice(opening.greeting)}>
            Use the standard notice
          </Button>
        </div>
      ) : null}
      {opening.ownNotice && typing ? (
        <p id={`${ids}-typing`} className="text-sm text-muted-foreground">Save or cancel the question you are typing first.</p>
      ) : null}
    </div>
  ) : null;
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
        {words}
        {view.unfinished ? (
          <p className="text-sm" data-testid="publish-summary">
            {UNFINISHED[view.unfinished]}
          </p>
        ) : null}
        <p className="text-sm" data-testid="publish-missing">
          {view.missing === "agent"
            ? <>Your receptionist can be published once your oiee number is connected. We connect it after you go live. <Link href="/setup" className="underline underline-offset-4">See setup</Link>.</>
            : "The phone service key has not been added yet. The platform admin adds it. Nothing is needed from you."}
        </p>
        {opening ? statusLine : null}
      </section>
    );
  }

  async function go() {
    const which = ask;
    setBusy(true);
    setStatus(null);
    try {
      const r = await (which === "rollback" ? rollBackReceptionist(tenantId) : publishReceptionist(tenantId));
      setStatus(r.ok ? { text: which === "rollback" ? (resend ? "Done. Callers hear the version that is published now." : "Rolled back. Callers hear the previous version.") : "Published. Callers hear the new version from their next call.", error: false } : { text: agentMessage(r.code), error: true });
      setAsk(null);
      if (r.ok || r.code !== "stale_tenant") router.refresh();
    } catch {
      setStatus({ text: agentMessage("failed"), error: true });
      setAsk(null);
    } finally {
      setBusy(false);
    }
  }

  const open = (kind: Ask) => {
    lastAsk.current = kind;
    setAsk(kind);
  };
  const canPublish = isOwner && view.hasKnowledge && !view.problem && (view.hasChanges || view.unfinished);
  const why = !isOwner
    ? "Only an owner can publish or roll back."
    : view.problem
      ? view.problem
      : !view.hasKnowledge
      ? "Approve a draft first. Only what is approved goes to callers."
      : !view.hasChanges
        ? "Nothing new to publish."
        : view.unfinished
          ? "Sends your latest approved greeting, questions and answers to callers."
          : "Sends your approved greeting, questions and answers to callers.";
  // After an unfinished publish the roll back sends the version still published in our records again.
  const resend = view.unfinished === "publish";
  const rollLabel = resend ? "Send the last published version again" : view.unfinished === "rollback" ? "Roll back again" : "Roll back to the previous version";

  return (
    <section aria-labelledby="publish-heading" className={card} data-testid="publish-section">
      <div className="flex flex-wrap items-center justify-between gap-2">
        {heading}
        <Badge variant={view.live ? "default" : "outline"} data-testid="publish-state">
          {view.unfinished ? "Update not finished" : view.live ? `Live: version ${view.live.version}` : "Nothing live yet"}
        </Badge>
      </div>
      {words}
      <p className="text-sm" data-testid="publish-summary">
        {view.unfinished
          ? UNFINISHED[view.unfinished]
          : `${view.live ? `Callers hear version ${view.live.version}, published ${formatDateTime(view.live.publishedAt, timezone)}.` : "Nothing has been sent to the phone service from here yet."} ${
              !view.hasKnowledge ? "You have not approved anything yet." : view.live ? (view.hasChanges ? "You have changes to publish." : "Callers hear everything you have approved.") : ""
            }`}
      </p>
      <p className="text-sm text-muted-foreground" data-testid="publish-transfer">
        {view.transfer ? `${transferNote(view.transfer)} ` : ""}Approved prices and business hours apply on calls straight away.
      </p>
      {isOwner ? (
        <div className="flex flex-wrap items-center gap-2">
          <Button id={PUBLISH_ID} type="button" className="min-h-11" disabled={!canPublish || busy} aria-describedby={`${ids}-why`} onClick={() => open("publish")}>
            Publish
          </Button>
          {view.canRollBack ? (
            <Button id={ROLLBACK_ID} type="button" variant="outline" className="min-h-11" disabled={busy} onClick={() => open("rollback")}>
              {rollLabel}
            </Button>
          ) : null}
        </div>
      ) : null}
      <p id={`${ids}-why`} className="text-sm text-muted-foreground">
        {why}
      </p>
      {statusLine}
      <Dialog open={ask !== null} onOpenChange={(o) => !busy && !o && setAsk(null)}>
        <DialogContent onCloseAutoFocus={(e) => restoreFocusTo(lastAsk.current === "rollback" ? ROLLBACK_ID : PUBLISH_ID)(e)} data-testid="publish-dialog">
          <DialogHeader>
            <DialogTitle>{ask === "rollback" ? `${rollLabel}?` : "Publish to callers?"}</DialogTitle>
            <DialogDescription className="[overflow-wrap:anywhere]">
              {ask === "rollback"
                ? resend
                  ? "Callers will hear the version that was last published again, with its greeting, questions and answers. The update that did not finish is not sent. Your newer changes stay unsent until you publish."
                  : "Callers will hear the previous version again, with its greeting, questions and answers. Changes you published since then stop reaching callers until you publish again."
                : `Callers will hear your approved greeting, questions and answers from their next call${view.live ? `, replacing version ${view.live.version}` : ""}.${view.transfer ? (view.transfer.next ? ` Live transfer goes to ${view.transfer.next}.` : " Live transfer stays off.") : ""}${view.nextOpening ? ` The call opens with: “${view.nextOpening}”` : ""}`}
            </DialogDescription>
          </DialogHeader>
          <DialogFooter className="gap-2 sm:gap-2">
            <Button type="button" variant="outline" className="min-h-11" disabled={busy} onClick={() => setAsk(null)}>
              Cancel
            </Button>
            <Button type="button" className="min-h-11" disabled={busy} onClick={go}>
              {busy ? (ask === "rollback" ? "Rolling back..." : "Publishing...") : ask === "rollback" ? "Roll back" : "Publish"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </section>
  );
}
