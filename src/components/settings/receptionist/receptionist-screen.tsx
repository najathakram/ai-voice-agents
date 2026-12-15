"use client";

import { useId, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { approvePriceRule, publishKnowledge, removeFaq, saveFaq, savePriceRule, saveTransfer } from "@/modules/receptionist/agent-actions";
import { agentMessage, centsToDollars, slugId, UNIT_LABEL, type AgentResult } from "@/modules/receptionist/agent-screen";
import type { PriceRow, TransferView } from "@/modules/receptionist/agent-queries";
import { PRICE_UNITS, type PriceUnit } from "@/modules/receptionist/types";
import type { PublishView } from "@/modules/receptionist/publish-server";
import { PublishSection } from "./publish-section";

export interface ReceptionistScreenProps {
  isOwner: boolean;
  faqs: { id: string; question: string; answer: string }[];
  /** The draft's revision, or null when there is no draft. */
  revision: number | null;
  hasDraft: boolean;
  isLive: boolean;
  /** Null when the knowledge could not be read. */
  knowledgeReadable: boolean;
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
const money = (c: number) => `$${centsToDollars(c)}`;

/** Runs one action; the one status line says what happened. */
function useRun() {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState<{ text: string; error: boolean } | null>(null);
  async function run(fn: () => Promise<AgentResult & { field?: string }>, done: string, then?: () => void): Promise<boolean> {
    setBusy(true);
    try {
      const r = await fn();
      setStatus(r.ok ? { text: done, error: false } : { text: agentMessage(r.code), error: true });
      if (r.ok) then?.();
      // After a failure too: the page shows what the database holds now (a refused save changed nothing).
      router.refresh();
      return r.ok;
    } catch {
      setStatus({ text: agentMessage("failed"), error: true });
      return false;
    } finally {
      setBusy(false);
    }
  }
  return { busy, status, run };
}

function Status({ status, id }: { status: { text: string; error: boolean } | null; id: string }) {
  // One always-mounted live region (L-015).
  return (
    <p id={id} role="status" className={`min-h-5 text-sm ${status?.error ? "text-destructive" : "text-muted-foreground"}`}>
      {status?.text ?? ""}
    </p>
  );
}

export function ReceptionistScreen(p: ReceptionistScreenProps) {
  return (
    <div className="flex max-w-2xl flex-col gap-6">
      <div className="flex flex-col gap-1">
        <h1 className="text-2xl font-semibold">Receptionist</h1>
        <p className="text-sm text-muted-foreground">
          What your receptionist knows and says. Changes here do not reach live calls until an owner publishes them below.
          {p.isOwner ? "" : " Managers can write drafts; an owner publishes and approves."}
        </p>
      </div>
      <Faqs {...p} />
      <Prices isOwner={p.isOwner} prices={p.prices} today={p.today} />
      <Transfer isOwner={p.isOwner} transfer={p.transfer} />
      <PublishSection isOwner={p.isOwner} view={p.publish} timezone={p.timezone} />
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

function Faqs(p: ReceptionistScreenProps) {
  const ids = useId();
  const { busy, status, run } = useRun();
  const [editing, setEditing] = useState<{ id: string | null; question: string; answer: string } | null>(null);
  const canPublish = p.isOwner && p.hasDraft;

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
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 id="faq-heading" className="text-lg font-semibold">Questions and answers</h2>
        <Badge variant={p.hasDraft ? "outline" : "secondary"} data-testid="faq-state">
          {p.hasDraft ? "Draft: not published" : p.isLive ? "Published" : "Nothing published yet"}
        </Badge>
      </div>
      <p className="text-sm text-muted-foreground">Facts your receptionist can tell callers, such as “Do you charge for estimates?”. It says only what you write here.</p>
      {p.faqs.length === 0 ? <p className="text-sm">No questions yet.</p> : null}
      <ul className="flex flex-col gap-3">
        {p.faqs.map((f) => (
          <li key={f.id} className="flex flex-col gap-1 rounded-md border p-3">
            <p className="font-medium break-words">{f.question}</p>
            <p className="text-sm break-words">{f.answer}</p>
            <div className="flex gap-2 pt-1">
              <Button type="button" variant="outline" className="min-h-11" disabled={busy} onClick={() => setEditing({ id: f.id, question: f.question, answer: f.answer })} aria-label={`Edit: ${f.question}`}>
                Edit
              </Button>
              <Button type="button" variant="outline" className="min-h-11" disabled={busy} aria-label={`Remove: ${f.question}`} onClick={() => run(() => removeFaq({ id: f.id, revision: p.revision }), "Question removed from the draft.")}>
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
            void run(() => saveFaq({ id, question: editing.question, answer: editing.answer, revision: p.revision }), "Saved as a draft.", () => setEditing(null));
          }}
        >
          <div className="flex flex-col gap-1.5">
            <Label htmlFor={`${ids}-q`}>Question</Label>
            <Input id={`${ids}-q`} className="h-11" maxLength={200} required {...bad(status, `${ids}-st`)} value={editing.question} onChange={(e) => setEditing({ ...editing, question: e.target.value })} />
          </div>
          <div className="flex flex-col gap-1.5">
            <Label htmlFor={`${ids}-a`}>Answer</Label>
            <Textarea id={`${ids}-a`} maxLength={600} required {...bad(status, `${ids}-st`)} value={editing.answer} onChange={(e) => setEditing({ ...editing, answer: e.target.value })} />
          </div>
          <div className="flex gap-2">
            <Button type="submit" className="min-h-11" disabled={busy}>Save draft</Button>
            <Button type="button" variant="outline" className="min-h-11" disabled={busy} onClick={() => setEditing(null)}>Cancel</Button>
          </div>
        </form>
      ) : (
        <div>
          <Button type="button" variant="outline" className="min-h-11" onClick={() => setEditing({ id: null, question: "", answer: "" })}>Add a question</Button>
        </div>
      )}
      <div className="flex flex-col gap-1">
        <div>
          <Button type="button" className="min-h-11" disabled={!canPublish || busy} aria-describedby={`${ids}-pub`} onClick={() => run(() => publishKnowledge(), "Published.")}>
            Publish
          </Button>
        </div>
        <p id={`${ids}-pub`} className="text-sm text-muted-foreground">
          {!p.isOwner ? "Only an owner can publish." : !p.hasDraft ? "Nothing to publish. Add or change a question first." : "Makes the draft your published questions and answers. Callers hear them after an owner publishes in the section below."}
        </p>
      </div>
      <Status status={status} id={`${ids}-st`} />
    </section>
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
  const { busy, status, run } = useRun();
  const [editing, setEditing] = useState<PriceDraft | null>(null);
  const [field, setField] = useState<string | null>(null);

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
      <p className="text-sm text-muted-foreground">Your receptionist quotes only approved prices. It never makes up a price, so a service with no approved price gets a callback instead.</p>
      {prices.length === 0 ? <p className="text-sm">No prices yet.</p> : null}
      <ul className="flex flex-col gap-3">
        {prices.map((r) => (
          <li key={r.id} className="flex flex-col gap-1 rounded-md border p-3" data-testid="price-row">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <p className="font-medium break-words">{r.label}</p>
              <Badge variant={r.status === "approved" ? "default" : "outline"}>{r.status === "approved" ? "Approved: can be quoted" : "Draft: not quoted"}</Badge>
            </div>
            <p className="text-sm">
              {money(r.minCents)} to {money(r.maxCents)} {UNIT_LABEL[r.unit as PriceUnit] ?? r.unit}, from {r.validFrom}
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
                  setField(null);
                  setEditing({ id: r.id, label: r.label, unit: r.unit as PriceUnit, minDollars: centsToDollars(r.minCents), maxDollars: centsToDollars(r.maxCents), assumptions: r.assumptions ?? "", validFrom: r.validFrom });
                }}
              >
                {r.status === "approved" ? "Change" : "Edit"}
              </Button>
              {r.status === "draft" ? (
                <Button type="button" className="min-h-11" disabled={!isOwner || busy} aria-label={`Approve: ${r.label}`} onClick={() => run(() => approvePriceRule(r.id), "Approved. Your receptionist can quote it.")}>
                  Approve
                </Button>
              ) : null}
              {r.status === "draft" && !isOwner ? <span className="text-sm text-muted-foreground">Only an owner can approve.</span> : null}
              {r.status === "approved" ? <span className="text-sm text-muted-foreground">A change is saved as a new draft; this price stays until an owner approves the new one. With the same start date it replaces this price; with a new start date the newest price in force is quoted.</span> : null}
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
              async () => {
                const r = await savePriceRule(editing);
                if (!r.ok) setField(r.field ?? null);
                return r;
              },
              "Saved as a draft. It is not quoted until an owner approves it.",
              () => setEditing(null),
            );
          }}
        >
          <div className="flex flex-col gap-1.5">
            <Label htmlFor={`${ids}-l`}>Service</Label>
            <Input id={`${ids}-l`} className="h-11" maxLength={120} required {...bad(status, `${ids}-st`, field === "label")} value={editing.label} onChange={(e) => set({ label: e.target.value })} />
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
              <Input id={`${ids}-min`} className="h-11" inputMode="decimal" required {...bad(status, `${ids}-st`, field === "min")} value={editing.minDollars} onChange={(e) => set({ minDollars: e.target.value })} />
            </div>
            <div className="flex flex-col gap-1.5">
              <Label htmlFor={`${ids}-max`}>To ($)</Label>
              <Input id={`${ids}-max`} className="h-11" inputMode="decimal" required {...bad(status, `${ids}-st`, field === "max")} value={editing.maxDollars} onChange={(e) => set({ maxDollars: e.target.value })} />
            </div>
          </div>
          <div className="flex flex-col gap-1.5">
            <Label htmlFor={`${ids}-d`}>Starts on</Label>
            <Input id={`${ids}-d`} className="h-11" type="date" required {...bad(status, `${ids}-st`, field === "validFrom")} value={editing.validFrom} onChange={(e) => set({ validFrom: e.target.value })} />
          </div>
          <div className="flex flex-col gap-1.5">
            <Label htmlFor={`${ids}-as`}>What the price includes (optional)</Label>
            <Textarea id={`${ids}-as`} maxLength={400} value={editing.assumptions} onChange={(e) => set({ assumptions: e.target.value })} />
          </div>
          <div className="flex gap-2">
            <Button type="submit" className="min-h-11" disabled={busy}>Save draft</Button>
            <Button type="button" variant="outline" className="min-h-11" disabled={busy} onClick={() => setEditing(null)}>Cancel</Button>
          </div>
        </form>
      ) : (
        <div>
          <Button type="button" variant="outline" className="min-h-11" onClick={() => { setField(null); setEditing({ label: "", unit: "job", minDollars: "", maxDollars: "", assumptions: "", validFrom: today }); }}>
            Add a price
          </Button>
        </div>
      )}
      <Status status={status} id={`${ids}-st`} />
    </section>
  );
}

function Transfer({ isOwner, transfer }: { isOwner: boolean; transfer: TransferView | null | undefined }) {
  const ids = useId();
  const { busy, status, run } = useRun();
  const [label, setLabel] = useState(transfer?.label ?? "");
  const [phone, setPhone] = useState(transfer?.phone ?? "");

  return (
    <section aria-labelledby="transfer-heading" className={card} data-testid="transfer-section">
      <h2 id="transfer-heading" className="text-lg font-semibold">Transfer number</h2>
      <p className="text-sm text-muted-foreground">
        The one number a caller can be put through to. Use the full number with country code, such as +15550100123. It cannot be one of your oiee numbers.
      </p>
      {transfer === undefined ? (
        <p className="text-sm text-muted-foreground">The saved number could not be loaded. Reload the page to try again.</p>
      ) : isOwner ? (
        <form
          className="flex flex-col gap-3"
          onSubmit={(e) => {
            e.preventDefault();
            void run(() => saveTransfer({ label, phone }), "Transfer number saved.");
          }}
        >
          <div className="flex flex-col gap-1.5">
            <Label htmlFor={`${ids}-n`}>Name</Label>
            <Input id={`${ids}-n`} className="h-11" maxLength={80} required {...bad(status, `${ids}-st`)} value={label} onChange={(e) => setLabel(e.target.value)} />
          </div>
          <div className="flex flex-col gap-1.5">
            <Label htmlFor={`${ids}-p`}>Phone number</Label>
            <Input id={`${ids}-p`} className="h-11" inputMode="tel" required {...bad(status, `${ids}-st`)} placeholder="+15550100123" value={phone} onChange={(e) => setPhone(e.target.value)} />
          </div>
          <div>
            <Button type="submit" className="min-h-11" disabled={busy}>Save number</Button>
          </div>
        </form>
      ) : (
        <p className="text-sm" data-testid="transfer-readonly">
          {transfer ? `${transfer.label}: ${transfer.phone}` : "No number set."} Only an owner can change it.
        </p>
      )}
      <Status status={status} id={`${ids}-st`} />
    </section>
  );
}
