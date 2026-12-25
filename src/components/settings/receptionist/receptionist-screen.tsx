"use client";

import { useEffect, useId, useRef, useState, useTransition } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useTenantStamp } from "@/components/app-shell/tenant-stamp";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Label } from "@/components/ui/label";
import { SignedOutNotice } from "@/components/session/signed-out-notice";
import { useUnsavedGuard } from "@/hooks/use-unsaved-guard";
import { sessionEnded } from "@/lib/session";
import { Textarea } from "@/components/ui/textarea";
import { approvePriceRule, publishKnowledge, removeFaq, retirePriceRule, saveFaq, savePriceRule, saveTransfer, saveWording, turnOffTransfer } from "@/modules/receptionist/agent-actions";
import { agentMessage, centsToDollars, priceRange, slugId, transferNote, UNIT_LABEL, type AgentResult, type Opening } from "@/modules/receptionist/agent-screen";
import type { PriceRow, StoredWording, TransferView } from "@/modules/receptionist/agent-queries";
import { PRICE_UNITS, type PriceUnit } from "@/modules/receptionist/types";
import type { PublishView } from "@/modules/receptionist/publish-server";
import { PublishSection } from "./publish-section";

export interface ReceptionistScreenProps {
  isOwner: boolean;
  faqs: { id: string; question: string; answer: string }[];
  /** The draft's revision, or null when there is no draft. */
  revision: number | null;
  draftId: string | null;
  /** The knowledge row on screen (draft, else live); a save names it. */
  baseId: string | null;
  hasDraft: boolean;
  isLive: boolean;
  /** Null when the knowledge could not be read. */
  knowledgeReadable: boolean;
  /** Q150: the stored greeting and notice; null when the facts cannot be read. */
  wording: StoredWording | null;
  opening: Opening | null;
  prices: PriceRow[] | null;
  transfer: TransferView | null | undefined;
  today: string;
  publish: PublishView | null;
  timezone: string;
}

const selectClass =
  "h-11 w-full min-w-0 rounded-md border border-input bg-background px-3 text-base shadow-xs outline-none focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring md:text-sm";
const card = "flex flex-col gap-4 rounded-lg border bg-card p-4";
const bad = (status: { error: boolean } | null, id: string, on = true) => (status?.error && on ? { "aria-invalid": true as const, "aria-describedby": id } : {});
type FieldError = { field: string; message: string } | null;
/** A refused field: marked invalid and tied to its one sentence (see FieldNote). */
const badField = (fe: FieldError, field: string, id: string) => (fe?.field === field ? { "aria-invalid": true as const, "aria-describedby": id } : {});
function FieldNote({ fe, field, id }: { fe: FieldError; field: string; id: string }) {
  return fe?.field === field ? <p id={id} role="alert" className="text-sm text-destructive">{fe.message}</p> : null;
}

type StatusLine = { text: string; error: boolean; ended?: boolean } | null;

/** Runs one action; the one status line says what happened. A refused field says so next to the field instead. */
function useRun() {
  const router = useRouter();
  const [refreshing, startRefresh] = useTransition();
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState<StatusLine>(null);
  const [fieldError, setFieldError] = useState<FieldError>(null);
  async function run(fn: () => Promise<AgentResult>, done: string, then?: () => void): Promise<boolean> {
    setBusy(true);
    setFieldError(null);
    try {
      let r: AgentResult;
      try {
        r = await fn();
      } catch {
        r = { ok: false, code: "failed" }; // a redirect to sign-in comes back as a thrown error
      }
      // An ended session answers "failed" too: ask the browser, keep the typed text and offer the sign-in link (Q65).
      if (!r.ok && r.code === "failed" && (await sessionEnded())) {
        setStatus({ text: "", error: true, ended: true });
        return false;
      }
      if (!r.ok && r.field && r.message) {
        setFieldError({ field: r.field, message: r.message });
        setStatus(null);
      } else setStatus(r.ok ? { text: done, error: false } : { text: agentMessage(r.code), error: true });
      if (r.ok) then?.();
      // After a failure too: the page shows what the database holds now (a refused save changed nothing). Not after a stale
      // refusal (or a page for another business): a refresh would remount the form and drop the typed text, so the message says what to do.
      if (r.ok || (r.code !== "stale" && r.code !== "stale_tenant")) startRefresh(() => router.refresh());
      return r.ok;
    } finally {
      setBusy(false);
    }
  }
  const clearDone = () => setStatus((s) => (s?.error ? s : null));
  return { busy, refreshing, status, fieldError, run, clearDone, clearFieldError: () => setFieldError(null) };
}

/**
 * The open form of an Edit-in-place list. Anything that would drop typed text (another Edit, Remove, Approve) asks first via
 * `ask`; a reload or tab close warns (Q71). `onChange` runs when a form opens or closes (clears a stale field error).
 */
function useEditing<T extends object>(onChange?: () => void) {
  const [editing, setEditing] = useState<T | null>(null);
  const [start, setStart] = useState<T | null>(null);
  const [asking, setAsking] = useState<(() => void) | null>(null);
  const dirty = editing !== null && JSON.stringify(editing) !== JSON.stringify(start);
  useUnsavedGuard(dirty);
  const begin = (next: T) => {
    setEditing(next);
    setStart(next);
    onChange?.();
  };
  const ask = (go: () => void) => (dirty ? setAsking(() => go) : go());
  return {
    editing,
    start,
    dirty,
    setEditing,
    asking,
    begin,
    ask,
    open: (next: T) => ask(() => begin(next)),
    close: () => {
      setEditing(null);
      onChange?.();
    },
    keep: () => setAsking(null),
    discard: () => {
      setEditing(null); // the typed text goes; `asking` may open another form
      asking?.();
      setAsking(null);
    },
  };
}

function DiscardDialog({ asking, keep, discard }: { asking: unknown; keep: () => void; discard: () => void }) {
  return (
    <Dialog open={asking !== null} onOpenChange={(o) => !o && keep()}>
      <DialogContent aria-describedby="discard-desc">
        <DialogHeader>
          <DialogTitle>Drop what you typed?</DialogTitle>
          <DialogDescription id="discard-desc">You have text here that is not saved. Going on drops it.</DialogDescription>
        </DialogHeader>
        <DialogFooter>
          <Button type="button" variant="outline" className="min-h-11" onClick={keep}>Keep editing</Button>
          <Button type="button" className="min-h-11" onClick={discard}>Drop it and go on</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function Status({ status, id, statusRef }: { status: StatusLine; id: string; statusRef?: React.Ref<HTMLParagraphElement> }) {
  // One always-mounted live region (L-015). tabIndex -1 lets a screen put focus here when the control that had it is gone.
  return (
    <>
      <p ref={statusRef} id={id} tabIndex={-1} role="status" className={`min-h-5 text-sm outline-none ${status?.error ? "text-destructive" : "text-muted-foreground"}`}>
        {status?.ended ? "" : (status?.text ?? "")}
      </p>
      {status?.ended ? <SignedOutNotice /> : null}
    </>
  );
}

export function ReceptionistScreen(p: ReceptionistScreenProps) {
  const [typing, setTyping] = useState(false);
  return (
    <div className="flex max-w-2xl flex-col gap-6">
      <div className="flex flex-col gap-1">
        <h1 className="text-2xl font-semibold">Receptionist</h1>
        <p className="text-sm text-muted-foreground">
          What your receptionist knows and says. Your greeting, questions and answers reach live calls only after an owner approves them here and publishes below. Approved prices are quoted from the next call.
          {p.isOwner ? "" : " Managers can write drafts; an owner approves and publishes."}
        </p>
      </div>
      <Wording isOwner={p.isOwner} wording={p.wording} revision={p.revision} baseId={p.baseId} hasDraft={p.hasDraft} typing={typing} />
      <Faqs {...p} onTyping={setTyping} />
      <Prices isOwner={p.isOwner} prices={p.prices} today={p.today} />
      <Transfer isOwner={p.isOwner} transfer={p.transfer} published={p.publish?.transfer ?? null} />
      <PublishSection isOwner={p.isOwner} view={p.publish} timezone={p.timezone} opening={p.opening} revision={p.revision} baseId={p.baseId} typing={typing} />
      <section aria-labelledby="hours-heading" className={card}>
        <h2 id="hours-heading" className="text-lg font-semibold">Business hours</h2>
        <p className="text-sm text-muted-foreground">Your receptionist answers with your opening hours and books visits inside them.</p>
        <div>
          <Button asChild variant="outline" className="min-h-11">
            <Link href="/settings/scheduling">Edit business hours</Link>
          </Button>
        </div>
      </section>
    </div>
  );
}

/** Q150: the greeting can always be changed; the recording notice only while it is refused (Q131). A change is a draft like any other (Approve, then Publish). */
export function Wording({ isOwner, wording, revision, baseId, hasDraft, typing }: { isOwner: boolean; wording: StoredWording | null; revision: number | null; baseId: string | null; hasDraft: boolean; typing: boolean }) {
  const ids = useId();
  const tenantId = useTenantStamp();
  const { busy, status, run, clearDone } = useRun();
  const statusRef = useRef<HTMLParagraphElement>(null);
  // "Saved as a draft" goes once that draft is gone (approved).
  const [hadDraft, setHadDraft] = useState(hasDraft);
  if (hadDraft !== hasDraft) {
    setHadDraft(hasDraft);
    if (!hasDraft) clearDone();
  }
  // Each field on its own: an untouched one follows the stored words.
  const [typedGreeting, setTypedGreeting] = useState<string | null>(null);
  const [typedNotice, setTypedNotice] = useState<string | null>(null);
  // The stored greeting the typing started from.
  const [greetingWas, setGreetingWas] = useState("");
  const greeting = typedGreeting ?? wording?.greeting ?? "";
  const recordingNotice = typedNotice ?? wording?.recordingNotice ?? "";
  const refused = (field: "greeting" | "recordingNotice") => wording?.problems.find((x) => x.field === field);
  const noticeShown = !!refused("recordingNotice");
  const changed = greeting.trim() !== (wording?.greeting ?? "") || (noticeShown && recordingNotice.trim() !== wording?.recordingNotice);
  useUnsavedGuard(changed);
  // The status line outlives the form: "Saved" is still said if the words cannot be read afterwards.
  if (!wording && !status) return null;
  return (
    <section aria-labelledby="wording-heading" className={card} data-testid="wording-section">
      <h2 id="wording-heading" className="text-lg font-semibold">Your greeting</h2>
      {wording ? (
        <form
          className="flex flex-col gap-3"
          onSubmit={(e) => {
            e.preventDefault();
            // Enter submits a one-field form even with no button.
            if (!changed || typing || busy) return;
            // The notice goes only when typed here: a page loaded earlier must not put an old one back.
            const notice = noticeShown ? (typedNotice ?? undefined) : undefined;
            const done = isOwner ? "Saved as a draft. Approve it below, then publish." : "Saved as a draft. An owner approves it below, then publishes.";
            // Another greeting was stored under the typed one: naming no row makes the server answer "stale".
            const seen = typedGreeting === null || greetingWas === wording.greeting ? baseId : null;
            void run(() => saveWording({ tenantId, greeting, recordingNotice: notice, revision, baseId: seen }), done, () => {
              setGreetingWas(greeting.trim());
              // Text typed while the save ran is kept.
              setTypedGreeting((v) => (v === greeting ? null : v));
              setTypedNotice((v) => (v === recordingNotice ? null : v));
              // Only when focus was lost (the button is disabled, then gone): a Tab pressed meanwhile is not pulled back.
              const at = document.activeElement;
              if (at === document.body || at?.matches(":disabled")) statusRef.current?.focus();
            });
          }}
        >
          <div className="flex flex-col gap-1.5">
            <Label htmlFor={`${ids}-g`}>Greeting</Label>
            <Input id={`${ids}-g`} className="h-11" maxLength={300} required aria-describedby={`${ids}-gn`} aria-invalid={refused("greeting") ? true : undefined} {...bad(status, `${ids}-st`, !noticeShown)} value={greeting} onChange={(e) => {
              if (!changed) setGreetingWas(wording.greeting);
              setTypedGreeting(e.target.value);
            }} />
            <p id={`${ids}-gn`} className={`text-sm ${refused("greeting") ? "text-destructive" : "text-muted-foreground"}`}>
              {refused("greeting")?.message ?? `${wording.greeting ? "" : "No greeting is saved yet. "}Callers hear this first once it is approved and published. The recording notice follows it.`}
            </p>
          </div>
          {noticeShown ? (
            <div className="flex flex-col gap-1.5">
              <Label htmlFor={`${ids}-r`}>Recording notice (leave empty for the standard one)</Label>
              <Textarea id={`${ids}-r`} maxLength={300} aria-invalid aria-describedby={`${ids}-rn`} value={recordingNotice} onChange={(e) => setTypedNotice(e.target.value)} />
              <p id={`${ids}-rn`} className="text-sm text-destructive">{refused("recordingNotice")!.message}</p>
            </div>
          ) : null}
          {/* No Save button on a clean form (docs/24). It stays while saving. */}
          {changed || busy ? (
            <>
              <div>
                <Button type="submit" className="min-h-11" disabled={busy || typing} aria-describedby={typing ? `${ids}-typing` : undefined}>Save as draft</Button>
              </div>
              {typing ? <p id={`${ids}-typing`} className="text-sm text-muted-foreground">Save or cancel the question you are typing first.</p> : null}
            </>
          ) : null}
        </form>
      ) : null}
      <Status status={status} id={`${ids}-st`} statusRef={statusRef} />
    </section>
  );
}

function Faqs(p: ReceptionistScreenProps & { onTyping: (typing: boolean) => void }) {
  const ids = useId();
  const { busy, status, run } = useRun();

  if (!p.knowledgeReadable) {
    return (
      <section aria-labelledby="faq-heading" className={card}>
        <h2 id="faq-heading" className="text-lg font-semibold">Questions and answers</h2>
        <p className="text-sm text-muted-foreground">These could not be loaded. Reload the page to try again.</p>
      </section>
    );
  }

  return (
    <section aria-labelledby="faq-heading" className={card} data-testid="faq-section">
      <FaqBody {...p} ids={ids} busy={busy} status={status} run={run} />
      <Status status={status} id={`${ids}-st`} />
    </section>
  );
}

function FaqBody(p: ReceptionistScreenProps & { onTyping: (typing: boolean) => void; ids: string; busy: boolean; status: StatusLine; run: ReturnType<typeof useRun>["run"] }) {
  const { ids, busy, status, run, onTyping } = p;
  const tenantId = useTenantStamp();
  const { editing, start, dirty, asking, begin, ask, open, close, setEditing, keep, discard } = useEditing<{ id: string | null; question: string; answer: string }>();
  // Q63: the form never saves an old copy. When the stored question changes under it, an untouched form closes; typed text
  // stays, and its save names no row, so the server answers "stale".
  const stored = p.faqs.find((f) => f.id === editing?.id);
  const old = !!editing?.id && (stored?.question !== start?.question || stored?.answer !== start?.answer);
  if (old && !dirty) close();
  useEffect(() => {
    onTyping(dirty);
    return () => onTyping(false);
  }, [dirty, onTyping]);
  // The form opens under the whole list: taking the focus also scrolls it into view.
  const questionRef = useRef<HTMLInputElement>(null);
  const formKey = editing ? (editing.id ?? "new") : null;
  useEffect(() => {
    if (formKey !== null) questionRef.current?.focus();
  }, [formKey]);
  const canPublish = p.isOwner && p.hasDraft;
  return (
    <>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 id="faq-heading" className="text-lg font-semibold">Questions and answers</h2>
        <Badge variant={p.hasDraft ? "outline" : "secondary"} data-testid="faq-state">
          {p.hasDraft ? "Draft: not approved" : p.isLive ? "Approved" : "Nothing approved yet"}
        </Badge>
      </div>
      <p className="text-sm text-muted-foreground">Facts your receptionist can tell callers, such as “Do you take walk-ins?”. It says only what you write here.</p>
      {p.faqs.length === 0 ? <p className="text-sm">No questions yet.</p> : null}
      <ul className="flex flex-col gap-3">
        {p.faqs.map((f) => (
          <li key={f.id} className="flex flex-col gap-1 rounded-md border p-3">
            <p className="font-medium break-words">{f.question}</p>
            <p className="text-sm break-words">{f.answer}</p>
            <div className="flex gap-2 pt-1">
              <Button type="button" variant="outline" className="min-h-11" disabled={busy} onClick={() => open({ id: f.id, question: f.question, answer: f.answer })} aria-label={`Edit: ${f.question}`}>
                Edit
              </Button>
              <Button type="button" variant="outline" className="min-h-11" disabled={busy} aria-label={`Remove: ${f.question}`} onClick={() => ask(() => void run(() => removeFaq({ tenantId, id: f.id, revision: p.revision, baseId: p.baseId }), "Question removed from the draft."))}>
                Remove
              </Button>
            </div>
          </li>
        ))}
      </ul>
      {editing ? (
        <form
          className="flex flex-col gap-3 rounded-md border p-3"
          onSubmit={(e) => {
            e.preventDefault();
            const id = editing.id ?? slugId(editing.question, p.faqs.map((f) => f.id));
            void run(() => saveFaq({ tenantId, id, question: editing.question, answer: editing.answer, revision: p.revision, baseId: old ? null : p.baseId }), "Saved as a draft.", close);
          }}
        >
          <div className="flex flex-col gap-1.5">
            <Label htmlFor={`${ids}-q`}>Question</Label>
            <Input ref={questionRef} id={`${ids}-q`} className="h-11" maxLength={200} required {...bad(status, `${ids}-st`)} value={editing.question} onChange={(e) => setEditing({ ...editing, question: e.target.value })} />
          </div>
          <div className="flex flex-col gap-1.5">
            <Label htmlFor={`${ids}-a`}>Answer</Label>
            <Textarea id={`${ids}-a`} maxLength={600} required {...bad(status, `${ids}-st`)} value={editing.answer} onChange={(e) => setEditing({ ...editing, answer: e.target.value })} />
          </div>
          <div className="flex gap-2">
            <Button type="submit" className="min-h-11" disabled={busy}>Save draft</Button>
            <Button type="button" variant="outline" className="min-h-11" disabled={busy} onClick={close}>Cancel</Button>
          </div>
        </form>
      ) : (
        <div>
          <Button type="button" variant="outline" className="min-h-11" onClick={() => begin({ id: null, question: "", answer: "" })}>Add a question</Button>
        </div>
      )}
      <div className="flex flex-col gap-1">
        <div>
          <Button type="button" className="min-h-11" disabled={!canPublish || busy} aria-describedby={`${ids}-pub`} onClick={() => ask(() => void run(() => publishKnowledge(tenantId, p.revision, p.draftId), "Approved. Now publish below so callers hear it."))}>
            Approve
          </Button>
        </div>
        <p id={`${ids}-pub`} className="text-sm text-muted-foreground">
          {!p.isOwner ? "Only an owner can approve." : !p.hasDraft ? "Nothing to approve. Save a change first." : "Approve this draft first. Callers hear it after you publish below."}
        </p>
      </div>
      <DiscardDialog asking={asking} keep={keep} discard={discard} />
    </>
  );
}

interface PriceDraft {
  id?: string;
  label: string;
  unit: PriceUnit;
  minDollars: string;
  maxDollars: string;
  assumptions: string;
  validFrom: string;
}

function Prices({ isOwner, prices, today }: { isOwner: boolean; prices: PriceRow[] | null; today: string }) {
  const ids = useId();
  const tenantId = useTenantStamp();
  const { busy, refreshing, status, fieldError: fe, run, clearFieldError } = useRun();
  const { editing, setEditing, asking, begin, open, close, keep, discard } = useEditing<PriceDraft>(clearFieldError);
  // Keyboard focus never drops to the page: a form that opens takes it (Service), a saved draft passes it to its Approve once the
  // refreshed list is in, and an approval passes it to the status line (the Approve button is gone by then).
  const serviceRef = useRef<HTMLInputElement>(null);
  const statusRef = useRef<HTMLParagraphElement>(null);
  const listRef = useRef<HTMLUListElement>(null);
  const savedLabel = useRef<string | null>(null);
  const formKey = editing ? (editing.id ?? "new") : null;
  useEffect(() => {
    if (formKey !== null) serviceRef.current?.focus();
  }, [formKey]);
  useEffect(() => {
    const label = savedLabel.current;
    if (refreshing || label === null) return;
    savedLabel.current = null;
    const approve = [...(listRef.current?.querySelectorAll<HTMLButtonElement>("button[data-approve]") ?? [])].find((b) => b.dataset.approve === label && !b.disabled);
    (approve ?? statusRef.current)?.focus();
  }, [refreshing]);
  const [retiring, setRetiring] = useState<PriceRow | null>(null);
  // Another approved price with the same name (the pricing tool matches by name) is what callers hear once this one is gone, or when its own start date comes.
  const sameName = (x: string, y: string) => x.trim().toLowerCase() === y.trim().toLowerCase();
  const others = retiring ? (prices?.filter((o) => o.status === "approved" && sameName(o.label, retiring.label) && o.id !== retiring.id) ?? []) : [];

  if (!prices) {
    return (
      <section aria-labelledby="price-heading" className={card}>
        <h2 id="price-heading" className="text-lg font-semibold">Prices</h2>
        <p className="text-sm text-muted-foreground">These could not be loaded. Reload the page to try again.</p>
      </section>
    );
  }
  const set = (patch: Partial<PriceDraft>) => setEditing((d) => (d ? { ...d, ...patch } : d));

  return (
    <section aria-labelledby="price-heading" className={card} data-testid="price-section">
      <h2 id="price-heading" className="text-lg font-semibold">Prices</h2>
      <p className="text-sm text-muted-foreground">
        Your receptionist quotes only approved prices. It never makes up a price, so a service with no approved price gets a callback instead. A change is saved as a new draft; the approved price stays until an owner approves the new one. With the same start date it replaces that price; with a new start date the newest price in force is quoted.
      </p>
      {prices.length === 0 ? <p className="text-sm">No prices yet.</p> : null}
      <ul ref={listRef} className="flex flex-col gap-3">
        {prices.map((r) => (
          <li key={r.id} className="flex flex-col gap-1 rounded-md border p-3" data-testid="price-row">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <p className="font-medium break-words">{r.label}</p>
              <Badge variant={r.status === "approved" ? "default" : "outline"}>{r.status === "approved" ? "Approved: can be quoted" : "Draft: not quoted"}</Badge>
            </div>
            <p className="text-sm">
              {priceRange(r.minCents, r.maxCents)} {UNIT_LABEL[r.unit as PriceUnit] ?? r.unit}, from {r.validFrom}
              {r.validTo ? ` to ${r.validTo}` : ""}
            </p>
            {r.assumptions ? <p className="text-sm text-muted-foreground break-words">{r.assumptions}</p> : null}
            <div className="flex flex-wrap items-center gap-2 pt-1">
              <Button
                type="button"
                variant="outline"
                className="min-h-11"
                disabled={busy}
                aria-label={`${r.status === "approved" ? "Change" : "Edit"}: ${r.label}`}
                onClick={() => {
                  open({ id: r.id, label: r.label, unit: r.unit as PriceUnit, minDollars: centsToDollars(r.minCents), maxDollars: centsToDollars(r.maxCents), assumptions: r.assumptions ?? "", validFrom: r.validFrom });
                }}
              >
                {r.status === "approved" ? "Change" : "Edit"}
              </Button>
              {r.status === "draft" ? (
                <Button type="button" className="min-h-11" disabled={!isOwner || busy} data-approve={r.label} aria-label={`Approve: ${r.label}`} onClick={() => run(() => approvePriceRule(tenantId, r.id, r.updatedAt), "Approved. Your receptionist can quote it.", () => statusRef.current?.focus())}>
                  Approve
                </Button>
              ) : null}
              <Button type="button" variant="outline" className="min-h-11" disabled={!isOwner || busy} aria-label={`${r.status === "approved" ? "Withdraw" : "Delete"}: ${r.label}`} onClick={() => setRetiring(r)}>
                {r.status === "approved" ? "Withdraw" : "Delete"}
              </Button>
              {!isOwner ? <span className="text-sm text-muted-foreground">Only an owner can {r.status === "draft" ? "approve or delete" : "withdraw"} it.</span> : null}
            </div>
          </li>
        ))}
      </ul>
      {editing ? (
        <form
          className="flex flex-col gap-3 rounded-md border p-3"
          onSubmit={(e) => {
            e.preventDefault();
            void run(
              () => savePriceRule(tenantId, editing),
              "Saved as a draft. It is not quoted until an owner approves it.",
              () => {
                savedLabel.current = editing.label;
                close();
              },
            );
          }}
        >
          <div className="flex flex-col gap-1.5">
            <Label htmlFor={`${ids}-l`}>Service</Label>
            <Input ref={serviceRef} id={`${ids}-l`} className="h-11" maxLength={120} required {...badField(fe, "label", `${ids}-e`)} value={editing.label} onChange={(e) => set({ label: e.target.value })} />
            <FieldNote fe={fe} field="label" id={`${ids}-e`} />
          </div>
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
            <div className="flex flex-col gap-1.5">
              <Label htmlFor={`${ids}-u`}>Charged</Label>
              <select id={`${ids}-u`} className={selectClass} value={editing.unit} onChange={(e) => set({ unit: e.target.value as PriceUnit })}>
                {PRICE_UNITS.map((u) => (
                  <option key={u} value={u}>{UNIT_LABEL[u]}</option>
                ))}
              </select>
            </div>
            <div className="flex flex-col gap-1.5">
              <Label htmlFor={`${ids}-min`}>From ($)</Label>
              <Input id={`${ids}-min`} className="h-11" inputMode="decimal" required {...badField(fe, "min", `${ids}-e`)} value={editing.minDollars} onChange={(e) => set({ minDollars: e.target.value })} />
              <FieldNote fe={fe} field="min" id={`${ids}-e`} />
            </div>
            <div className="flex flex-col gap-1.5">
              <Label htmlFor={`${ids}-max`}>To ($)</Label>
              <Input id={`${ids}-max`} className="h-11" inputMode="decimal" required {...badField(fe, "max", `${ids}-e`)} value={editing.maxDollars} onChange={(e) => set({ maxDollars: e.target.value })} />
              <FieldNote fe={fe} field="max" id={`${ids}-e`} />
            </div>
          </div>
          <div className="flex flex-col gap-1.5">
            <Label htmlFor={`${ids}-d`}>Starts on</Label>
            <Input id={`${ids}-d`} className="h-11" type="date" required {...badField(fe, "validFrom", `${ids}-e`)} value={editing.validFrom} onChange={(e) => set({ validFrom: e.target.value })} />
            <FieldNote fe={fe} field="validFrom" id={`${ids}-e`} />
          </div>
          <div className="flex flex-col gap-1.5">
            <Label htmlFor={`${ids}-as`}>What the price includes (optional)</Label>
            <Textarea id={`${ids}-as`} maxLength={400} {...badField(fe, "assumptions", `${ids}-e`)} value={editing.assumptions} onChange={(e) => set({ assumptions: e.target.value })} />
            <FieldNote fe={fe} field="assumptions" id={`${ids}-e`} />
          </div>
          <div className="flex gap-2">
            <Button type="submit" className="min-h-11" disabled={busy}>Save draft</Button>
            <Button type="button" variant="outline" className="min-h-11" disabled={busy} onClick={close}>Cancel</Button>
          </div>
        </form>
      ) : (
        <div>
          <Button type="button" variant="outline" className="min-h-11" onClick={() => begin({ label: "", unit: "job", minDollars: "", maxDollars: "", assumptions: "", validFrom: today })}>
            Add a price
          </Button>
        </div>
      )}
      <Status status={status} id={`${ids}-st`} statusRef={statusRef} />
      <DiscardDialog asking={asking} keep={keep} discard={discard} />
      <Dialog open={retiring !== null} onOpenChange={(o) => !o && setRetiring(null)}>
        <DialogContent aria-describedby="retire-desc">
          <DialogHeader>
            <DialogTitle>{retiring?.status === "approved" ? "Withdraw" : "Delete"} {retiring?.label}?</DialogTitle>
            <DialogDescription id="retire-desc">
              {retiring?.status === "approved" ? (
                <>
                  Your receptionist stops quoting this price from the next call, with no publish needed.{" "}
                  {others.length === 0
                    ? "Callers asking about this service get a callback instead."
                    : `Callers asking about this service will then hear ${others.map((o) => `"${o.label}", ${priceRange(o.minCents, o.maxCents)} ${UNIT_LABEL[o.unit as PriceUnit] ?? o.unit}, from ${o.validFrom} (once that date has come)`).join(" and ")}. You can withdraw ${others.length === 1 ? "it" : "them"} too.`}
                </>
              ) : (
                "This draft is deleted. It was never quoted, so callers hear no change."
              )}
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button type="button" variant="outline" className="min-h-11" onClick={() => setRetiring(null)}>Keep it</Button>
            <Button
              type="button"
              className="min-h-11"
              disabled={busy}
              onClick={() => {
                const r = retiring;
                setRetiring(null);
                if (r) void run(() => retirePriceRule(tenantId, r.id, r.status), r.status === "approved" ? "Price withdrawn. Your receptionist no longer quotes it." : "Draft deleted.");
              }}
            >
              {retiring?.status === "approved" ? "Withdraw" : "Delete"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </section>
  );
}

function Transfer({ isOwner, transfer, published }: { isOwner: boolean; transfer: TransferView | null | undefined; published: PublishView["transfer"] }) {
  const ids = useId();
  const tenantId = useTenantStamp();
  const { busy, refreshing, status, fieldError: fe, run } = useRun();
  // The Turn off button is gone once it worked, so the status line takes the focus.
  const statusRef = useRef<HTMLParagraphElement>(null);
  // What was typed, or null while untouched: an untouched form follows the stored number, so another owner's change shows.
  const [typedLabel, setTypedLabel] = useState<string | null>(null);
  const [typedPhone, setTypedPhone] = useState<string | null>(null);
  const label = typedLabel ?? transfer?.label ?? "";
  const phone = typedPhone ?? transfer?.phone ?? "";
  useUnsavedGuard(label !== (transfer?.label ?? "") || phone !== (transfer?.phone ?? ""));

  return (
    <section aria-labelledby="transfer-heading" className={card} data-testid="transfer-section">
      <h2 id="transfer-heading" className="text-lg font-semibold">Transfer number</h2>
      <p className="text-sm text-muted-foreground">
        The one number a caller can be put through to. Use a US or Canada number, written like (512) 555-0190 or +15125550190. It cannot be one of your oiee numbers.
      </p>
      {transfer === undefined ? (
        <p className="text-sm text-muted-foreground">The saved number could not be loaded. Reload the page to try again.</p>
      ) : (
        <p className="text-sm font-medium" data-testid="transfer-state">
          {transfer ? `Calls transfer to ${transfer.label}, ${transfer.phone}.` : "No transfer number set."}
        </p>
      )}
      {/* Off here, but the published receptionist still dials it until the next publish. */}
      {transfer === null && published?.live ? <p className="text-sm">{transferNote(published)}</p> : null}
      {transfer === undefined ? null : isOwner ? (
        <form
          className="flex flex-col gap-3"
          onSubmit={(e) => {
            e.preventDefault();
            void run(() => saveTransfer({ tenantId, label, phone, expectedPhone: transfer?.phone ?? null }), "Transfer number saved.", () => {
              setTypedLabel(null);
              setTypedPhone(null);
            });
          }}
        >
          <div className="flex flex-col gap-1.5">
            <Label htmlFor={`${ids}-n`}>Name</Label>
            <Input id={`${ids}-n`} className="h-11" maxLength={80} required {...badField(fe, "label", `${ids}-ne`)} value={label} onChange={(e) => setTypedLabel(e.target.value)} />
            <FieldNote fe={fe} field="label" id={`${ids}-ne`} />
          </div>
          <div className="flex flex-col gap-1.5">
            <Label htmlFor={`${ids}-p`}>Phone number</Label>
            <Input id={`${ids}-p`} className="h-11" inputMode="tel" required {...badField(fe, "phone", `${ids}-pe`)} value={phone} onChange={(e) => setTypedPhone(e.target.value)} />
            <FieldNote fe={fe} field="phone" id={`${ids}-pe`} />
          </div>
          <div className="flex flex-wrap gap-2">
            <Button type="submit" className="min-h-11" disabled={busy}>Save number</Button>
            {transfer ? (
              <Button type="button" variant="outline" className="min-h-11" disabled={busy || refreshing} onClick={() => void run(() => turnOffTransfer({ tenantId, expectedPhone: transfer.phone }), "Transfer number turned off. If your receptionist transfers calls now, it keeps doing so until you publish.", () => statusRef.current?.focus())}>
                Turn off
              </Button>
            ) : null}
          </div>
        </form>
      ) : (
        <p className="text-sm" data-testid="transfer-readonly">
          Only an owner can change it.
        </p>
      )}
      <Status status={status} id={`${ids}-st`} statusRef={statusRef} />
    </section>
  );
}
