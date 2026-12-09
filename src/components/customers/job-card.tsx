"use client";

import { useEffect, useOptimistic, useRef, useState, useTransition } from "react";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { cn } from "@/lib/utils";
import { assignLead, completeNextStep, createJob, saveJobDetails, setNextStep, setStage, undoCreateJob } from "@/modules/customers/actions";
import { dueLabel } from "@/modules/customers/present";
import { MAIN_LINE, STAGE_LABEL, type Stage } from "@/modules/customers/types";
import { useCustomerActions } from "./context";
import { NEW_JOB_UNDO_REFUSED } from "./messages";
import type { JobVM, MemberVM } from "./model";
import { StageBadge } from "./stage-badge";

const DUE_TONE = { overdue: "text-danger", today: "text-warning", later: "text-muted-foreground" } as const;
const QUICK_PICKS = ["Call back", "Send quote", "Book a visit"] as const;
const NOT_KNOWN = <span className="text-muted-foreground italic">Not known yet</span>;

const selectClass =
  "h-11 w-full min-w-0 rounded-md border border-input bg-transparent px-3 text-base shadow-xs outline-none focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring md:text-sm dark:bg-input/30";

export function JobCard({ contactId, job, today, members }: { contactId: string; job: JobVM | null; today: string; members: MemberVM[] }) {
  const { perform } = useCustomerActions();
  const [creating, startCreate] = useTransition();

  function newJob() {
    if (creating) return;
    startCreate(async () => {
      await perform(() => createJob({ contactId }), {
        success: "New job added.",
        undo: (r) => () => undoCreateJob({ leadId: r.leadId }),
        undoRefused: NEW_JOB_UNDO_REFUSED,
      });
    });
  }

  return (
    <Card>
      <CardHeader>
        <div className="flex min-w-0 flex-wrap items-center justify-between gap-2">
          <CardTitle as="h3" className="text-base">{job ? "Current job" : "Job"}</CardTitle>
          <Button type="button" variant="outline" className="min-h-11" aria-disabled={creating} onClick={newJob}>
            New job
          </Button>
        </div>
      </CardHeader>
      <CardContent className="flex min-w-0 flex-col gap-6">
        {job ? (
          <JobBody key={job.id} job={job} today={today} members={members} />
        ) : (
          <p className="text-sm text-muted-foreground">No job yet. Add one when this customer asks for work.</p>
        )}
      </CardContent>
    </Card>
  );
}

function JobBody({ job: serverJob, today, members }: { job: JobVM; today: string; members: MemberVM[] }) {
  const { perform } = useCustomerActions();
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
    startTransition(async () => {
      patch({ stage: next });
      await perform(() => setStage({ leadId, stage: next }), {
        success: next === "lost" ? "Marked lost." : prev === "lost" ? "Reopened." : `Moved to ${STAGE_LABEL[next]}.`,
        undo: () => () => setStage({ leadId, stage: prev }),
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
      await perform(() => assignLead({ leadId, userId: next }), {
        success: next ? "Assigned." : "Nobody looks after this job now.",
        undo: () => () => assignLead({ leadId, userId: prev }),
      });
    });
  }

  function done() {
    if (busy || !job.nextStep) return;
    document.getElementById("next-step-text")?.focus();
    startTransition(async () => {
      patch({ nextStep: null, nextStepDue: null });
      await perform(() => completeNextStep({ leadId }), {
        success: "Next step done.",
        undo: (r) => () => setNextStep({ leadId, text: r.text, due: r.due }),
      });
    });
  }

  const lost = job.stage === "lost";
  const knownOwner = members.some((m) => m.userId === job.assignedUserId);
  const due = dueLabel(job.nextStepDue, today);
  const currentIndex = MAIN_LINE.indexOf(job.stage);

  return (
    <>
      <div role="group" aria-labelledby="stage-heading" className="flex min-w-0 flex-col gap-3">
        <div className="flex min-w-0 flex-wrap items-center justify-between gap-2">
          <h4 id="stage-heading" className="text-sm font-medium">Stage</h4>
          {lost && <StageBadge stage="lost" />}
        </div>
        {/* A container query, not a viewport one (L-014): three across, then two, until the card is wide enough for all five. */}
        <div role="group" aria-label="Stage" className="@container min-w-0">
          <div className="grid grid-cols-3 gap-1.5 @xl:grid-cols-5">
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
                  "min-h-11 min-w-0 rounded-md border px-2 text-sm font-medium transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring",
                  isCurrent ? "border-primary bg-primary text-primary-foreground" : past ? "bg-info-soft text-info" : "bg-card text-muted-foreground hover:bg-muted/40",
                )}
              >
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
        <p className="text-xs text-muted-foreground">Written as the caller said it. Started {job.started}.</p>
      </div>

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
        ) : (
          <p className="text-sm text-muted-foreground">No next step.</p>
        )}
        <NextStepForm job={serverJob} />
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
  const [pending, startTransition] = useTransition();
  const [scope, setScope] = useState(job.scope ?? "");
  const [site, setSite] = useState(job.siteAddress ?? "");
  const [timeline, setTimeline] = useState(job.timeline ?? "");
  const [budget, setBudget] = useState(job.budgetNote ?? "");
  const [failed, setFailed] = useState(false);

  function submit(e: React.FormEvent) {
    e.preventDefault();
    if (pending) return;
    setFailed(false);
    const prev = { leadId: job.id, scope: job.scope, siteAddress: job.siteAddress, timeline: job.timeline, budgetNote: job.budgetNote };
    startTransition(async () => {
      const r = await perform(() => saveJobDetails({ leadId: job.id, scope, siteAddress: site, timeline, budgetNote: budget }), {
        success: "Job details saved.",
        undo: () => () => saveJobDetails(prev),
        quietFail: true,
      });
      if (r.ok) onDone();
      else setFailed(true);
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
      {failed && <p role="alert" className="text-sm text-danger">That did not save. Try again.</p>}
      <div className="flex flex-wrap gap-2">
        <Button type="submit" className="min-h-11" aria-disabled={pending}>{pending ? "Saving" : "Save"}</Button>
        <Button type="button" variant="outline" className="min-h-11" onClick={onDone}>Cancel</Button>
      </div>
    </form>
  );
}

function NextStepForm({ job }: { job: JobVM }) {
  const { perform } = useCustomerActions();
  const [pending, startTransition] = useTransition();
  const [text, setText] = useState(job.nextStep ?? "");
  const [date, setDate] = useState(job.nextStepDue ?? "");
  const [error, setError] = useState<string | null>(null);
  // When the saved step changes (a save, Done, Undo), the fields follow it. The input itself stays mounted, so focus stays put.
  const saved = `${job.nextStep ?? ""}|${job.nextStepDue ?? ""}`;
  const [seen, setSeen] = useState(saved);
  if (seen !== saved) {
    setSeen(saved);
    setText(job.nextStep ?? "");
    setDate(job.nextStepDue ?? "");
    setError(null);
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
    const prev = { leadId: job.id, text: job.nextStep, due: job.nextStepDue };
    const clearing = !text.trim();
    startTransition(async () => {
      const r = await perform(() => setNextStep({ leadId: job.id, text, due: date || null }), {
        success: clearing ? "Next step cleared." : "Next step saved.",
        undo: () => () => setNextStep(prev),
        quietFail: true,
      });
      if (!r.ok) setError("That did not save. Try again.");
    });
  }

  return (
    <form onSubmit={submit} className="flex flex-col gap-3" noValidate>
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
      <div>
        <Button type="submit" className="min-h-11" aria-disabled={pending}>{pending ? "Saving" : "Save next step"}</Button>
      </div>
    </form>
  );
}
