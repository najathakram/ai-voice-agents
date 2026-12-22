"use client";

import { useTenantStamp } from "@/components/app-shell/tenant-stamp";
import { useEffect, useOptimistic, useRef, useState, useTransition } from "react";
import { Check } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { useUnsavedGuard } from "@/hooks/use-unsaved-guard";
import { cn } from "@/lib/utils";
import { assignLead, completeNextStep, createJob, saveJobDetails, setNextStep, setStage, undoCreateJob } from "@/modules/customers/actions";
import { dueLabel } from "@/modules/customers/present";
import { MAIN_LINE, STAGE_LABEL, type Stage } from "@/modules/customers/types";
import { useCustomerActions } from "./context";
import { NEW_JOB_BUTTON_ID, restoreFocusTo } from "./focus";
import { failureMessage, NEW_JOB_UNDO_REFUSED } from "./messages";
import type { JobVM, MemberVM } from "./model";
import { useLoadedVersion } from "./loaded-version";
import { SavedNow } from "./saved-now";
import { StageBadge } from "./stage-badge";

const DUE_TONE = { overdue: "text-danger", today: "text-warning", later: "text-muted-foreground" } as const;
const QUICK_PICKS = ["Call back", "Send quote", "Book a visit"] as const;
const NOT_KNOWN = <span className="text-muted-foreground italic">Not known yet</span>;

const selectClass =
  "h-11 w-full min-w-0 rounded-md border border-input bg-transparent px-3 text-base shadow-xs outline-none focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring md:text-sm dark:bg-input/30";

export function JobCard({
  contactId,
  contactTitle,
  job,
  openJobs,
  today,
  members,
}: {
  contactId: string;
  contactTitle: string;
  job: JobVM | null;
  /** Every open job of this customer. More than one shows the switcher. */
  openJobs: JobVM[];
  today: string;
  members: MemberVM[];
}) {
  const { perform, openJob } = useCustomerActions();
  const tenantId = useTenantStamp();
  const [creating, startCreate] = useTransition();
  const [confirming, setConfirming] = useState(false);

  function askOrCreate() {
    if (creating) return;
    if (openJobs.length > 0) setConfirming(true);
    else newJob();
  }

  function newJob() {
    if (creating) return;
    startCreate(async () => {
      await perform(() => createJob({ tenantId, contactId }), {
        success: "New job added.",
        undo: (r) => () => undoCreateJob({ tenantId, leadId: r.leadId }),
        undoRefused: NEW_JOB_UNDO_REFUSED,
      });
    });
  }

  return (
    <Card>
      <CardHeader>
        <div className="flex min-w-0 flex-wrap items-center justify-between gap-2">
          <CardTitle as="h3" className="text-base">{job ? "Current job" : "Job"}</CardTitle>
          <Button id={NEW_JOB_BUTTON_ID} type="button" variant="outline" className="min-h-11" aria-disabled={creating} onClick={askOrCreate}>
            New job
          </Button>
        </div>
      </CardHeader>
      <CardContent className="flex min-w-0 flex-col gap-6">
        {openJobs.length > 1 && job && (
          <div role="group" aria-label="Open jobs" className="flex min-w-0 flex-wrap gap-1.5">
            {openJobs.map((j) => (
              <button
                key={j.id}
                type="button"
                aria-pressed={j.id === job.id}
                onClick={() => j.id !== job.id && openJob(j.id)}
                className={cn(
                  "inline-flex min-h-11 max-w-full min-w-0 items-center rounded-md border px-3 text-sm font-medium transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring",
                  j.id === job.id ? "border-primary bg-primary text-primary-foreground" : "bg-card text-muted-foreground hover:bg-muted/40",
                )}
              >
                <span className="max-w-64 truncate">{j.label}</span>
              </button>
            ))}
          </div>
        )}
        {job ? (
          <JobBody key={job.id} job={job} today={today} members={members} otherOpen={openJobs.some((j) => j.id !== job.id)} />
        ) : (
          <p className="text-sm text-muted-foreground">No job yet. Add one when this customer asks for work.</p>
        )}
      </CardContent>
      <Dialog open={confirming} onOpenChange={setConfirming}>
        <DialogContent aria-describedby="new-job-desc" onCloseAutoFocus={restoreFocusTo(NEW_JOB_BUTTON_ID)}>
          <DialogHeader>
            <DialogTitle>{contactTitle} already has an open job</DialogTitle>
            <DialogDescription id="new-job-desc">Start another job as well? You can switch between open jobs on this page.</DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button type="button" variant="outline" className="min-h-11" onClick={() => setConfirming(false)}>Cancel</Button>
            <Button
              type="button"
              className="min-h-11"
              aria-disabled={creating}
              onClick={() => {
                setConfirming(false);
                newJob();
              }}
            >
              Start another job
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </Card>
  );
}

function JobBody({ job: serverJob, today, members, otherOpen }: { job: JobVM; today: string; members: MemberVM[]; otherOpen: boolean }) {
  const { perform } = useCustomerActions();
  const tenantId = useTenantStamp();
  const [job, patch] = useOptimistic(serverJob, (cur, p: Partial<JobVM>) => ({ ...cur, ...p }));
  const [busy, startTransition] = useTransition();
  const [editingDetails, setEditingDetails] = useState(false);
  const refocus = useRef<string | null>(null);

  useEffect(() => {
    if (refocus.current) {
      document.getElementById(refocus.current)?.focus();
      refocus.current = null;
    }
  });

  const leadId = job.id;

  function changeStage(next: Stage) {
    if (busy || next === job.stage) return;
    const prev = job.stage;
    // Closing this job while another is open: the screen moves on to the other one, and the toast says so.
    const closing = otherOpen && (next === "won" || next === "lost");
    startTransition(async () => {
      patch({ stage: next });
      await perform(() => setStage({ tenantId, leadId, stage: next }), {
        success: closing
          ? `Marked ${next}. Showing the other open job.`
          : next === "lost"
            ? "Marked lost."
            : prev === "lost"
              ? "Reopened."
              : `Moved to ${STAGE_LABEL[next]}.`,
        undo: () => () => setStage({ tenantId, leadId, stage: prev }),
      });
    });
  }

  function changeOwner(userId: string) {
    if (busy) return;
    const prev = job.assignedUserId;
    const next = userId === "" ? null : userId;
    if (next === prev) return;
    startTransition(async () => {
      patch({ assignedUserId: next });
      await perform(() => assignLead({ tenantId, leadId, userId: next }), {
        success: next ? "Assigned." : "Nobody looks after this job now.",
        undo: () => () => assignLead({ tenantId, leadId, userId: prev }),
      });
    });
  }

  function done() {
    if (busy || !job.nextStep) return;
    // Done clears the step this screen showed. If a colleague saved a different step since, the database refuses.
    const shown = { text: job.nextStep, due: job.nextStepDue };
    document.getElementById("next-step-text")?.focus();
    startTransition(async () => {
      patch({ nextStep: null, nextStepDue: null });
      await perform(() => completeNextStep({ tenantId, leadId, expectedText: shown.text, expectedDue: shown.due }), {
        success: "Next step done.",
        named: "Marked done",
        job: leadId,
        undo: (r) => () => setNextStep({ tenantId, leadId, text: r.text, due: r.due }),
      });
    });
  }

  const lost = job.stage === "lost";
  const knownOwner = members.some((m) => m.userId === job.assignedUserId);
  const due = dueLabel(job.nextStepDue, today);
  const currentIndex = MAIN_LINE.indexOf(job.stage);

  return (
    <>
      <div role="group" aria-labelledby="next-heading" className="flex min-w-0 flex-col gap-3">
        <h4 id="next-heading" className="text-sm font-medium">Next step</h4>
        {job.nextStep ? (
          <div className="flex min-w-0 flex-wrap items-center justify-between gap-3 rounded-lg border bg-muted/30 p-3">
            <p className="min-w-0 text-sm break-words">
              <span className="font-medium">{job.nextStep}</span>
              {due && <span className={cn("tabular block text-xs", DUE_TONE[due.tone])}>{due.text}</span>}
            </p>
            <Button type="button" variant="outline" className="min-h-11" aria-disabled={busy} onClick={done}>
              Done<span className="sr-only">: {job.nextStep}</span>
            </Button>
          </div>
        ) : null}
        <NextStepForm job={serverJob} />
      </div>

      <div role="group" aria-labelledby="stage-heading" className="flex min-w-0 flex-col gap-3">
        <div className="flex min-w-0 flex-wrap items-center justify-between gap-2">
          <h4 id="stage-heading" className="text-sm font-medium">Stage</h4>
          {lost && <StageBadge stage="lost" />}
        </div>
        {/* A container query, not a viewport one (L-014): two across, then three, then the card is wide enough for all five. */}
        <div role="group" aria-label="Stage" className="@container min-w-0">
          <div className="grid grid-cols-2 gap-1.5 @[22rem]:grid-cols-3 @xl:grid-cols-5">
          {MAIN_LINE.map((s, i) => {
            const isCurrent = !lost && s === job.stage;
            const past = !lost && i < currentIndex;
            return (
              <button
                key={s}
                type="button"
                aria-current={isCurrent ? "step" : undefined}
                aria-disabled={busy}
                onClick={() => changeStage(s)}
                className={cn(
                  "inline-flex min-h-11 min-w-0 items-center justify-center gap-1 rounded-md border px-1.5 text-center text-sm leading-tight font-medium whitespace-nowrap transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring",
                  isCurrent ? "border-primary bg-primary text-primary-foreground" : past ? "bg-info-soft text-info" : "bg-card text-muted-foreground hover:bg-muted/40",
                )}
              >
                {past && <Check className="size-4 shrink-0" aria-hidden="true" />}
                {STAGE_LABEL[s]}
              </button>
            );
          })}
          </div>
        </div>
        <div>
          {lost ? (
            <Button type="button" variant="outline" className="min-h-11" aria-disabled={busy} onClick={() => changeStage("new")}>Reopen</Button>
          ) : (
            <Button type="button" variant="outline" className="min-h-11" aria-disabled={busy} onClick={() => changeStage("lost")}>Mark lost</Button>
          )}
        </div>
      </div>

      <div role="group" aria-labelledby="wants-heading" className="flex min-w-0 flex-col gap-3">
        <div className="flex min-w-0 flex-wrap items-center justify-between gap-2">
          <h4 id="wants-heading" className="text-sm font-medium">What they want</h4>
          {!editingDetails && (
            <Button id="edit-job-details" type="button" variant="ghost" className="min-h-11" onClick={() => setEditingDetails(true)}>
              Edit<span className="sr-only"> what they want</span>
            </Button>
          )}
        </div>
        {editingDetails ? (
          <DetailsForm
            job={job}
            onDone={() => {
              refocus.current = "edit-job-details";
              setEditingDetails(false);
            }}
          />
        ) : (
          <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-4 gap-y-2 text-sm">
            <dt className="text-muted-foreground">Work</dt>
            <dd className="break-words whitespace-pre-wrap">{job.scope ?? NOT_KNOWN}</dd>
            <dt className="text-muted-foreground">Site address</dt>
            <dd className="break-words">{job.siteAddress ?? NOT_KNOWN}</dd>
            <dt className="text-muted-foreground">Timeline</dt>
            <dd className="break-words">{job.timeline ?? NOT_KNOWN}</dd>
            <dt className="text-muted-foreground">Budget</dt>
            <dd className="break-words">{job.budgetNote ?? NOT_KNOWN}</dd>
          </dl>
        )}
        <p className="text-xs text-muted-foreground">{job.source ? `${job.source} ` : ""}Started {job.started}.</p>
      </div>

      <div className="flex min-w-0 flex-col gap-1.5">
        <label htmlFor="job-owner" className="text-sm font-medium">Looked after by</label>
        <select id="job-owner" className={selectClass} value={job.assignedUserId ?? ""} aria-disabled={busy} onChange={(e) => changeOwner(e.target.value)}>
          <option value="">Nobody yet</option>
          {job.assignedUserId && !knownOwner && <option value={job.assignedUserId}>Former team member</option>}
          {members.map((m) => (
            <option key={m.userId} value={m.userId}>{m.name}</option>
          ))}
        </select>
      </div>
    </>
  );
}

function DetailsForm({ job, onDone }: { job: JobVM; onDone: () => void }) {
  const { perform } = useCustomerActions();
  const tenantId = useTenantStamp();
  const [pending, startTransition] = useTransition();
  const [scope, setScope] = useState(job.scope ?? "");
  const [site, setSite] = useState(job.siteAddress ?? "");
  const [timeline, setTimeline] = useState(job.timeline ?? "");
  const [budget, setBudget] = useState(job.budgetNote ?? "");
  const [failed, setFailed] = useState<string | null>(null);
  const [conflict, setConflict] = useState(false);
  const saved = JSON.stringify([job.scope ?? "", job.siteAddress ?? "", job.timeline ?? "", job.budgetNote ?? ""]);
  const version = useLoadedVersion(job.version, saved, job.id);
  const typed = JSON.stringify([scope, site, timeline, budget].map((v) => v.trim()));
  const [opened] = useState(typed);
  useUnsavedGuard(!pending && typed !== opened);

  function submit(e: React.FormEvent) {
    e.preventDefault();
    if (pending) return;
    setFailed(null);
    // After a refused save the person has been shown what is saved now: this save is on purpose.
    const expectedVersion = conflict ? job.version : version.loaded;
    if (conflict) version.acknowledge();
    setConflict(false);
    const prev = { leadId: job.id, scope: job.scope, siteAddress: job.siteAddress, timeline: job.timeline, budgetNote: job.budgetNote };
    startTransition(async () => {
      const r = await perform(() => saveJobDetails({ tenantId, leadId: job.id, scope, siteAddress: site, timeline, budgetNote: budget, expectedVersion }), {
        success: "Job details saved.",
        undo: () => () => saveJobDetails({ tenantId, ...prev }),
        quietFail: true,
      });
      if (r.ok) {
        version.adopt(r.version, JSON.stringify([scope.trim(), site.trim(), timeline.trim(), budget.trim()]));
        onDone();
      } else {
        setFailed(failureMessage(r.code));
        setConflict(!r.ok && r.code === "conflict");
      }
    });
  }

  return (
    <form onSubmit={submit} className="flex flex-col gap-3">
      <div className="flex flex-col gap-1.5">
        <label htmlFor="job-scope" className="text-sm font-medium">Work</label>
        <Textarea id="job-scope" value={scope} onChange={(e) => setScope(e.target.value)} maxLength={2000} />
      </div>
      <div className="flex flex-col gap-1.5">
        <label htmlFor="job-site" className="text-sm font-medium">Site address</label>
        <Input id="job-site" value={site} onChange={(e) => setSite(e.target.value)} maxLength={300} className="h-11" />
      </div>
      <div className="flex flex-col gap-1.5">
        <label htmlFor="job-timeline" className="text-sm font-medium">Timeline</label>
        <Input id="job-timeline" value={timeline} onChange={(e) => setTimeline(e.target.value)} maxLength={200} className="h-11" />
      </div>
      <div className="flex flex-col gap-1.5">
        <label htmlFor="job-budget" className="text-sm font-medium">Budget, as the caller said</label>
        <Input id="job-budget" value={budget} onChange={(e) => setBudget(e.target.value)} maxLength={200} className="h-11" />
      </div>
      {failed && <p role="alert" className="text-sm text-danger">{failed}</p>}
      {conflict && (
        <SavedNow
          rows={[
            { label: "Work", value: job.scope },
            { label: "Site address", value: job.siteAddress },
            { label: "Timeline", value: job.timeline },
            { label: "Budget", value: job.budgetNote },
          ]}
        />
      )}
      <div className="flex flex-wrap gap-2">
        <Button type="submit" className="min-h-11" aria-disabled={pending}>{pending ? "Saving" : "Save"}</Button>
        <Button type="button" variant="outline" className="min-h-11" onClick={onDone}>Cancel</Button>
      </div>
    </form>
  );
}

function NextStepForm({ job }: { job: JobVM }) {
  const { perform } = useCustomerActions();
  const tenantId = useTenantStamp();
  const [pending, startTransition] = useTransition();
  const [text, setText] = useState(job.nextStep ?? "");
  const [date, setDate] = useState(job.nextStepDue ?? "");
  const [error, setError] = useState<string | null>(null);
  const [conflict, setConflict] = useState(false);
  const version = useLoadedVersion(job.version, `${job.nextStep ?? ""}|${job.nextStepDue ?? ""}`, job.id);
  // When the saved step changes (a save, Done, Undo), the fields follow it. The input itself stays mounted, so focus stays put.
  // A field follows the saved value only when it still holds the previous saved value: what the person has typed stays.
  const savedText = job.nextStep ?? "";
  const savedDue = job.nextStepDue ?? "";
  const [seen, setSeen] = useState({ text: savedText, due: savedDue });
  useUnsavedGuard(!pending && ((text.trim() !== "" && text.trim() !== savedText) || (date !== "" && date !== savedDue)));
  if (seen.text !== savedText || seen.due !== savedDue) {
    setSeen({ text: savedText, due: savedDue });
    const followText = text === seen.text;
    const followDate = date === seen.due;
    if (followText) setText(savedText);
    if (followDate) setDate(savedDue);
    if (followText && followDate) setError(null);
  }

  function submit(e: React.FormEvent) {
    e.preventDefault();
    if (pending) return;
    if (!text.trim() && date) {
      setError("Add the next step first.");
      return;
    }
    if (!text.trim() && !job.nextStep) {
      setError("Enter the next step.");
      return;
    }
    setError(null);
    const expectedVersion = conflict ? job.version : version.loaded;
    if (conflict) version.acknowledge();
    setConflict(false);
    const prev = { leadId: job.id, text: job.nextStep, due: job.nextStepDue };
    const clearing = !text.trim();
    startTransition(async () => {
      const r = await perform(() => setNextStep({ tenantId, leadId: job.id, text, due: date || null, expectedVersion }), {
        success: clearing ? "Next step cleared." : "Next step saved.",
        undo: () => () => setNextStep({ tenantId, ...prev }),
        quietFail: true,
      });
      if (r.ok) version.adopt(r.version, `${text.trim()}|${text.trim() ? date : ""}`);
      else {
        setError(failureMessage(r.code));
        setConflict(r.code === "conflict");
      }
    });
  }

  return (
    <form onSubmit={submit} className="flex scroll-mb-24 flex-col gap-3" noValidate>
      <div className="flex flex-col gap-1.5">
        <label htmlFor="next-step-text" className="text-sm font-medium">{job.nextStep ? "Change the next step" : "Set the next step"}</label>
        <Input id="next-step-text" value={text} onChange={(e) => setText(e.target.value)} maxLength={200} className="h-11" aria-invalid={error ? true : undefined} aria-describedby={error ? "next-step-error" : undefined} />
        <div className="flex flex-wrap gap-1.5" role="group" aria-label="Quick picks">
          {QUICK_PICKS.map((p) => (
            <Button key={p} type="button" variant="outline" className="min-h-11" onClick={() => setText(p)}>{p}</Button>
          ))}
        </div>
      </div>
      <div className="flex flex-col gap-1.5">
        <label htmlFor="next-step-due" className="text-sm font-medium">Due date</label>
        <Input id="next-step-due" type="date" value={date} onChange={(e) => setDate(e.target.value)} className="h-11 sm:w-48" />
      </div>
      {error && <p id="next-step-error" role="alert" className="text-sm text-danger">{error}</p>}
      {conflict && <SavedNow rows={[{ label: "Next step", value: job.nextStep }, { label: "Due", value: job.nextStepDue }]} />}
      <div>
        <Button type="submit" className="min-h-11" aria-disabled={pending}>{pending ? "Saving" : "Save next step"}</Button>
      </div>
    </form>
  );
}
