"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { Mail, MapPin, Phone } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { CustomerActionsProvider, useCustomerActions, type CustomerActions } from "./context";
import { EditDetailsDialog, type DetailsDraft } from "./edit-details-dialog";
import { DELETE_BUTTON_ID, EDIT_DETAILS_BUTTON_ID, MERGE_BUTTON_ID } from "./focus";
import { DeleteDialog } from "./delete-dialog";
import { History } from "./history";
import { JobCard } from "./job-card";
import { MergeDialog } from "./merge-dialog";
import type { DetailVM } from "./model";
import { StageBadge } from "./stage-badge";

const NOT_ADDED = <span className="text-muted-foreground italic">Not added</span>;

export function CustomerDetail({ d }: { d: DetailVM }) {
  const base = useCustomerActions();
  // Everything done on this screen is a change to this customer: the toast can name them if another is open later.
  const actions = useMemo<CustomerActions>(
    () => ({ ...base, perform: (op, opts) => base.perform(op, { customer: { id: d.id, label: d.title }, ...opts }) }),
    [base, d.id, d.title],
  );
  return (
    <CustomerActionsProvider value={actions}>
      <DetailBody d={d} />
    </CustomerActionsProvider>
  );
}

function DetailBody({ d }: { d: DetailVM }) {
  const [editing, setEditing] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [merge, setMerge] = useState<{ q: string } | null>(null);
  // What was typed in the edit dialog when the person went on to merge: kept here, so cancelling the merge
  // brings the edit dialog back with it. Cleared when the merge goes through or the edit starts fresh.
  const [draft, setDraft] = useState<DetailsDraft | null>(null);
  const merged = useRef(false);
  // On a phone the detail opens at its top, with the next-step form (Set the next step, Due date, Save) under the tab bar. Scroll so
  // the form ends just above the bar (once per customer, only while the page is still at the top, so a refresh after a save never
  // moves it); the name stays one swipe up.
  const jobRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    // A tap on the server-drawn page hydrates this card inside the tap's own pointerdown, and this effect runs right there.
    // Scrolling then moves the button from under the finger and the click lands on something else (Q118).
    if (/^(pointer|mouse|touch|key|click|focus)/.test(window.event?.type ?? "")) return;
    if (!window.matchMedia("(max-width: 767px)").matches || window.scrollY >= 120) return;
    jobRef.current?.querySelector("form")?.scrollIntoView({ block: "end" });
  }, [d.id]);

  return (
    <div className="flex min-w-0 flex-col gap-6">
      <Card>
        <CardContent className="flex min-w-0 flex-col gap-4">
          <div className="flex min-w-0 flex-wrap items-start justify-between gap-x-4 gap-y-2">
            <div className="min-w-0">
              <h2 className="text-2xl font-semibold tracking-tight break-words">{d.title}</h2>
              <p className="text-sm text-muted-foreground">
                {d.nameKnown ? "" : "Name not known yet. "}First seen {d.since}
              </p>
            </div>
            {d.current && <StageBadge stage={d.current.stage} />}
          </div>

          <dl className="grid grid-cols-[auto_minmax(0,1fr)] items-center gap-x-3 gap-y-1 text-sm">
            <dt className="flex items-center gap-1.5 text-muted-foreground"><Phone className="size-4" aria-hidden="true" /><span className="sr-only">Phone</span></dt>
            <dd className="flex min-w-0 flex-wrap items-center gap-x-3">
              {d.phones.length > 0 ? (
                <ul aria-label="Phone numbers" className="flex min-w-0 flex-col">
                  {d.phones.map((p) => (
                    <li key={p.e164} className="flex min-w-0 flex-wrap items-center gap-x-3">
                      <span className="tabular">{p.display}</span>
                      {!p.primary && <span className="text-xs text-muted-foreground">From a merged customer</span>}
                      <a
                        href={`tel:${p.e164}`}
                        className="inline-flex min-h-11 items-center text-primary underline underline-offset-4 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
                      >
                        Call<span className="sr-only"> {p.display}</span>
                      </a>
                    </li>
                  ))}
                </ul>
              ) : (
                <span className="text-muted-foreground italic">No number</span>
              )}
            </dd>
            <dt className="flex items-center gap-1.5 text-muted-foreground"><Mail className="size-4" aria-hidden="true" /><span className="sr-only">Email</span></dt>
            <dd className="min-w-0 break-words">{d.email ?? NOT_ADDED}</dd>
            <dt className="flex items-center gap-1.5 text-muted-foreground"><MapPin className="size-4" aria-hidden="true" /><span className="sr-only">Address</span></dt>
            <dd className="min-w-0 break-words">{d.address ?? NOT_ADDED}</dd>
          </dl>

          <div className="flex flex-wrap gap-2">
            <Button id={EDIT_DETAILS_BUTTON_ID} type="button" variant="outline" className="min-h-11" onClick={() => {
              setDraft(null);
              setEditing(true);
            }}>Edit details</Button>
            {d.canMerge && (
              <Button id={MERGE_BUTTON_ID} type="button" variant="outline" className="min-h-11" onClick={() => {
                merged.current = false;
                setDraft(null);
                setMerge({ q: "" });
              }}>
                Merge with another customer
              </Button>
            )}
            {d.canDelete && (
              <Button id={DELETE_BUTTON_ID} type="button" variant="outline" className="min-h-11 text-danger" onClick={() => setDeleting(true)}>
                Delete this customer&apos;s records
              </Button>
            )}
          </div>
        </CardContent>
      </Card>

      <div ref={jobRef}>
        <JobCard contactId={d.id} contactTitle={d.title} job={d.current} openJobs={d.openJobs} today={d.today} members={d.members} />
      </div>

      {d.older.length > 0 && (
        <details className="rounded-xl border bg-card px-6 py-2 text-sm">
          <summary className="flex min-h-11 cursor-pointer items-center font-medium focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring">
            Older jobs ({d.older.length})
          </summary>
          <ul className="flex flex-col gap-3 pt-2 pb-3">
            {d.older.map((j) => (
              <li key={j.id} className="flex min-w-0 flex-col gap-1 border-t pt-3">
                <div className="flex flex-wrap items-center gap-2">
                  <StageBadge stage={j.stage} />
                  <span className="tabular text-xs text-muted-foreground">Started {j.started}</span>
                </div>
                <p className="break-words">{j.scope ?? <span className="text-muted-foreground italic">What they want: not known yet</span>}</p>
              </li>
            ))}
          </ul>
        </details>
      )}

      <History contactId={d.id} leadId={d.current?.id ?? null} history={d.history} />

      <EditDetailsDialog
        open={editing}
        onOpenChange={setEditing}
        d={d}
        draft={draft}
        onMerge={(q, typed) => {
          merged.current = false;
          setDraft(typed);
          setEditing(false);
          setMerge({ q });
        }}
      />
      {d.canDelete && <DeleteDialog open={deleting} onOpenChange={setDeleting} contactId={d.id} title={d.title} />}
      {d.canMerge && (
        <MergeDialog
          open={merge !== null}
          onOpenChange={(o) => {
            if (o) return;
            setMerge(null);
            // Cancelled (not merged): the edit dialog comes back with what was typed.
            if (draft && !merged.current) setEditing(true);
            else setDraft(null);
          }}
          onMerged={() => {
            merged.current = true;
          }}
          intoId={d.id}
          intoTitle={d.title}
          initialQuery={merge?.q ?? ""}
        />
      )}
    </div>
  );
}
