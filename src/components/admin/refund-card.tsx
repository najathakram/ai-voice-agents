"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { formatDateTime } from "@/lib/format";
import { formatCents } from "@/modules/billing/money";
import { approveRefund, closeRefund, confirmFirstCall, releaseRefund, reopenRefund } from "@/modules/platform/actions";
import { platformMessage } from "@/modules/platform/model";
import { LABEL_TEXT, MISSING_CALLS_TEXT, emptyListText, lengthText, refundFailText, releaseAmount, type RefundReview } from "@/modules/platform/refund-review";

type Ask = "approve" | "confirm" | "close" | "release" | "reopen";

/**
 * The setup fee refund of one business, read live: the calls that may be real, and the moves a platform admin has (one confirm
 * dialog each). The database decides every move; `false` from it is a stale screen, which clears the pick and reloads.
 * Lists no caller number, summary or transcript.
 */
export function RefundCard({ tenantId, name, timeZone, review, windowOver }: { tenantId: string; name: string; timeZone: string; review: RefundReview | null; windowOver: boolean }) {
  const router = useRouter();
  const [picked, setPicked] = useState<string | null>(null);
  const [ask, setAsk] = useState<Ask | null>(null);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const [failed, setFailed] = useState(false);
  // The refused move needed the call list: its words point at the list only while the list is still there.
  const [listNote, setListNote] = useState(false);
  const [dollars, setDollars] = useState(review ? (review.amount_cents / 100).toFixed(2) : "");

  if (!review) {
    return (
      <section aria-labelledby="refund-card" className="rounded-lg border bg-card p-4" data-testid="refund-card">
        <h2 id="refund-card" className="text-base font-semibold">
          Setup fee refund
        </h2>
        <p className="mt-1 text-sm text-destructive">The setup fee refund could not be loaded. Reload the page to try again.</p>
      </section>
    );
  }

  const amount = formatCents(review.amount_cents);
  const state = review.state;
  const call = review.candidates.find((c) => c.id === picked) ?? null;
  const canDecide = state === "proposed" || state === "held";
  const canApprove = state === "proposed" || state === "failed";
  const showList = state === "eligible" || canDecide;
  const empty = emptyListText(review);

  const released = releaseAmount(dollars);
  const hasCalls = review.candidates.length > 0;

  function say(text: string, isFailure = false, needsList = false) {
    setMessage(text);
    setFailed(isFailure);
    setListNote(needsList);
  }

  async function run() {
    if (busy || !ask) return;
    setBusy(true);
    try {
      const r =
        ask === "approve"
          ? await approveRefund({ tenantId, refundId: review!.id, from: state === "failed" ? "failed" : "proposed", factsKey: review!.facts_key })
          : ask === "confirm"
            ? await confirmFirstCall({ tenantId, refundId: review!.id, from: state === "held" ? "held" : "proposed", callId: picked ?? "" })
            : ask === "close"
              ? await closeRefund({ tenantId, refundId: review!.id })
              : ask === "release"
                ? await releaseRefund({ tenantId, refundId: review!.id, amountCents: released.cents ?? 0 })
                : await reopenRefund({ tenantId, refundId: review!.id, from: state === "canceled" ? "canceled" : "ended_live" });
      setAsk(null);
      if (!r.ok) {
        const needsList = showList && (ask === "approve" || ask === "confirm");
        say(ask === "release" && r.code === "invalid" ? "That amount is more than is left of the setup fee payment. Lower it and try again." : refundFailText(r.code, needsList), true, needsList && r.code === "stale");
        setPicked(null);
        router.refresh();
        return;
      }
      say(ask === "approve" ? `Refund of ${amount} approved. It goes to Stripe at the next run.` : "Saved.");
      setPicked(null);
      router.refresh();
    } catch {
      setAsk(null);
      say(platformMessage("failed"), true);
    } finally {
      setBusy(false);
    }
  }

  const dialog: Record<Ask, { title: string; body: string; go: string; destructive?: boolean }> = {
    approve: {
      title: `Refund ${amount} to ${name}?`,
      body: `${review.complete ? "" : `${MISSING_CALLS_TEXT} `}We send it to Stripe at the next run, usually within 15 minutes. You cannot undo this here. The monthly plan keeps running.`,
      go: `Refund ${amount}`,
    },
    confirm: {
      title: `End the refund for ${name}?`,
      body: `You picked the call on ${call ? `${formatDateTime(call.started_at, timeZone)}, ${lengthText(call.seconds)}` : "the list"}. The owner will be told we answered a real customer call. Only do this if you are sure it was not a test. You can check again later.`,
      go: "End the refund",
      destructive: true,
    },
    close: {
      title: `Close the refund for ${name} without a refund?`,
      body: "The owner will be told no new refund will be sent. You can check again later.",
      go: "Close without refund",
      destructive: true,
    },
    release: {
      title: `Send the refund for ${name} back for approval?`,
      body: `It goes back to Waiting for your decision, for ${formatCents(released.cents ?? 0)}.`,
      go: "Send back for approval",
    },
    reopen: {
      title: `Check ${name} again?`,
      body: "The refund goes back to waiting. The owner is not told. The next run proposes it again for a new decision.",
      go: "Check again",
    },
  };

  return (
    <section aria-labelledby="refund-card" className="flex flex-col gap-3 rounded-lg border bg-card p-4" data-testid="refund-card" data-refund-state={state}>
      <h2 id="refund-card" className="text-base font-semibold">
        Setup fee refund
      </h2>
      <p className="text-sm">
        {state === "proposed" || state === "failed"
          ? `${state === "failed" ? "The last refund attempt failed. " : ""}Waiting for your decision. ${amount} with tax. Paid ${formatDateTime(review.paid_at, timeZone)}. 14 days ended ${formatDateTime(review.window_ends_at, timeZone)}.`
          : state === "eligible"
            ? `Nothing to decide yet. 14 days ${windowOver ? "ended" : "end"} ${formatDateTime(review.window_ends_at, timeZone)}. ${amount} with tax.`
            : state === "held"
              ? `On hold (${(review.hold_reason ?? "needs a look").replaceAll("_", " ")}). ${amount} with tax.`
              : state === "ended_live"
                ? `Ended: a real call${review.first_real_call_at ? ` on ${formatDateTime(review.first_real_call_at, timeZone)}` : ""}${review.first_real_call_seconds !== null ? `, ${lengthText(review.first_real_call_seconds)}` : ""} was named. No refund.`
                : state === "canceled"
                  ? "Closed without a refund."
                  : state === "not_offered"
                    ? "No setup fee refund is offered."
                    : `Refund ${state}. ${amount} with tax.`}
      </p>
      <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1 text-sm text-muted-foreground">
        <dt>Phone service last checked</dt>
        <dd>{review.last_checked_at ? formatDateTime(review.last_checked_at, timeZone) : "Never"}</dd>
        <dt>Forwarding number</dt>
        <dd>{review.forwarding_set ? "Set" : "Not set"}</dd>
        {review.undecided > 0 && (
          <>
            <dt>Calls not sorted</dt>
            <dd>{review.undecided} (unfinished, failed or missing a length)</dd>
          </>
        )}
        {review.deleted > 0 && (
          <>
            <dt>Calls deleted</dt>
            <dd>{review.deleted}</dd>
          </>
        )}
      </dl>
      {showList && (
        <fieldset className="flex flex-col gap-1">
          <legend className="text-sm font-medium">Calls that may be real ({review.candidates.length})</legend>
          {empty && <p className="text-sm text-muted-foreground">{empty}</p>}
          {review.candidates.map((c) => (
            <label key={c.id} className="flex min-h-11 items-start gap-2 rounded-md border p-2 text-sm">
              <input type="radio" name="refund-call" className="mt-1" disabled={!canDecide || busy} checked={picked === c.id} onChange={() => setPicked(c.id)} />
              <span className="min-w-0">
                {formatDateTime(c.started_at, timeZone)}, {lengthText(c.seconds)}, {c.disposition.replaceAll("_", " ")}
                {c.labels.length > 0 && <span className="block text-muted-foreground">{c.labels.map((l) => LABEL_TEXT[l]).join(", ")}</span>}
              </span>
            </label>
          ))}
        </fieldset>
      )}
      {!review.complete && showList && <p className="text-sm text-muted-foreground">{MISSING_CALLS_TEXT}</p>}
      {state === "held" && (
        <div className="grid max-w-xs gap-2">
          <Label htmlFor="refund-amount">Amount to refund</Label>
          <Input
            id="refund-amount"
            inputMode="decimal"
            value={dollars}
            onChange={(e) => setDollars(e.target.value)}
            aria-invalid={released.issue !== null}
            aria-describedby={released.issue ? "refund-amount-note" : undefined}
            className="h-11 text-base md:text-sm"
          />
          {released.issue && (
            <p id="refund-amount-note" className="text-sm text-destructive">
              {released.issue}
            </p>
          )}
        </div>
      )}
      <div className="flex flex-wrap gap-2">
        {canApprove && (
          <Button type="button" className="min-h-11" disabled={busy} onClick={() => setAsk("approve")}>
            Approve refund of {amount}
          </Button>
        )}
        {canDecide && hasCalls && (
          <Button type="button" variant="outline" className="min-h-11" disabled={busy || !call} onClick={() => setAsk("confirm")}>
            No refund: this was a real call
          </Button>
        )}
        {state === "held" && (
          <>
            <Button type="button" variant="outline" className="min-h-11" disabled={busy || released.cents === null} onClick={() => setAsk("release")}>
              Send back for approval
            </Button>
            <Button type="button" variant="outline" className="min-h-11" disabled={busy} onClick={() => setAsk("close")}>
              Close without refund
            </Button>
          </>
        )}
        {(state === "ended_live" || state === "canceled") && (
          <Button type="button" variant="outline" className="min-h-11" disabled={busy} onClick={() => setAsk("reopen")}>
            Check again
          </Button>
        )}
      </div>
      {canDecide && hasCalls && !call && <p className="text-sm text-muted-foreground">Pick the call first to end the refund.</p>}
      <p role="status" className={failed ? "min-h-5 text-sm text-destructive" : "min-h-5 text-sm"}>
        {listNote && !(showList && hasCalls) ? platformMessage("stale") : message}
      </p>
      <Dialog open={ask !== null} onOpenChange={(o) => !busy && !o && setAsk(null)}>
        <DialogContent>
          {ask && (
            <>
              <DialogHeader>
                <DialogTitle>{dialog[ask].title}</DialogTitle>
                <DialogDescription>{dialog[ask].body}</DialogDescription>
              </DialogHeader>
              <DialogFooter className="gap-2 sm:gap-2">
                <Button type="button" variant="outline" className="min-h-11" disabled={busy} onClick={() => setAsk(null)}>
                  Cancel
                </Button>
                <Button type="button" variant={dialog[ask].destructive ? "destructive" : "default"} className="min-h-11" disabled={busy} onClick={run}>
                  {dialog[ask].go}
                </Button>
              </DialogFooter>
            </>
          )}
        </DialogContent>
      </Dialog>
    </section>
  );
}
