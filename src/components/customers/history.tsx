"use client";

import { useTenantStamp } from "@/components/app-shell/tenant-stamp";
import Link from "next/link";
import { useEffect, useRef, useState, useTransition } from "react";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Textarea } from "@/components/ui/textarea";
import { useUnsavedGuard } from "@/hooks/use-unsaved-guard";
import { addNote, deleteNote, editNote, mergeContacts, restoreNote, unmergeContact } from "@/modules/customers/actions";
import { useCustomerActions } from "./context";
import { failureMessage } from "./messages";
import type { HistoryVM } from "./model";

const NEW_NOTE_ID = "customer-note-new";

export function History({ contactId, leadId, history }: { contactId: string; leadId: string | null; history: HistoryVM[] }) {
  const refocusRef = useRef<string | null>(null);
  useEffect(() => {
    if (refocusRef.current) {
      document.getElementById(refocusRef.current)?.focus();
      refocusRef.current = null;
    }
  });
  return (
    <Card>
      <CardHeader>
        <CardTitle as="h3" className="text-base">History</CardTitle>
      </CardHeader>
      <CardContent className="flex min-w-0 flex-col gap-6">
        <AddNote contactId={contactId} leadId={leadId} />
        {history.length === 0 ? (
          <p className="text-sm text-muted-foreground">Nothing here yet.</p>
        ) : (
          <ol className="flex flex-col gap-4" aria-label="History, newest first">
            {history.map((h) => (
              <li key={h.id} className="flex min-w-0 flex-col gap-1 border-l-2 pl-3">
                {h.kind === "note" ? <NoteItem h={h} refocusRef={refocusRef} /> : <SystemItem h={h} contactId={contactId} />}
              </li>
            ))}
          </ol>
        )}
      </CardContent>
    </Card>
  );
}

function SystemItem({ h, contactId }: { h: HistoryVM; contactId: string }) {
  const { perform, focusHeading } = useCustomerActions();
  const tenantId = useTenantStamp();
  const [pending, startTransition] = useTransition();
  const undoMerge = h.undoMerge;

  function separate() {
    if (pending || !undoMerge) return;
    startTransition(async () => {
      // The button leaves the page with the merge line's new state: focus goes to the heading first.
      const r = await perform(() => unmergeContact({ tenantId, contactId: undoMerge.fromId }), {
        success: "Merge undone.",
        undo: () => () => mergeContacts({ tenantId, fromId: undoMerge.fromId, intoId: contactId }),
      });
      if (r.ok) focusHeading();
    });
  }

  return (
    <>
      <p className="min-w-0 text-sm break-words">
        {h.callId ? (
          <Link
            href={`/calls/${h.callId}`}
            className="inline-flex min-h-11 items-center text-primary underline underline-offset-4 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
          >
            {h.text}
            <span className="sr-only">: open the call</span>
          </Link>
        ) : (
          h.text
        )}
      </p>
      <p className="tabular text-xs text-muted-foreground">
        {h.when}
        {h.mergeUndone ? ", undone" : ""}
      </p>
      {undoMerge && (
        <div>
          <Button type="button" variant="outline" className="min-h-11" aria-disabled={pending} onClick={separate}>
            Undo merge<span className="sr-only"> with {undoMerge.label}</span>
          </Button>
        </div>
      )}
    </>
  );
}

function ctrlEnter(e: React.KeyboardEvent<HTMLTextAreaElement>, submit: () => void) {
  if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) {
    e.preventDefault();
    submit();
  }
}

function AddNote({ contactId, leadId }: { contactId: string; leadId: string | null }) {
  const { perform } = useCustomerActions();
  const tenantId = useTenantStamp();
  const [body, setBody] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();
  useUnsavedGuard(body.trim() !== "");

  function save() {
    if (pending) return;
    if (!body.trim()) {
      setError("Write a note first.");
      return;
    }
    setError(null);
    startTransition(async () => {
      const r = await perform(() => addNote({ tenantId, contactId, leadId, body }), {
        success: "Note saved.",
        undo: (res) => () => deleteNote({ tenantId, eventId: res.eventId }),
        quietFail: true,
      });
      if (r.ok) setBody("");
      else setError(failureMessage(r.code));
    });
  }

  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        save();
      }}
      className="flex flex-col gap-2"
    >
      <label htmlFor={NEW_NOTE_ID} className="text-sm font-medium">Add a note</label>
      <Textarea
        id={NEW_NOTE_ID}
        value={body}
        onChange={(e) => setBody(e.target.value)}
        onKeyDown={(e) => ctrlEnter(e, save)}
        maxLength={2000}
        aria-invalid={error ? true : undefined}
        aria-describedby={error ? "note-error" : "note-hint"}
      />
      {error && <p id="note-error" role="alert" className="text-sm text-danger">{error}</p>}
      <div className="flex flex-wrap items-center gap-3">
        <Button type="submit" className="min-h-11" aria-disabled={pending}>{pending ? "Saving" : "Save"}</Button>
        <p id="note-hint" className="text-xs text-muted-foreground">Ctrl+Enter also saves.</p>
      </div>
    </form>
  );
}

function NoteItem({ h, refocusRef }: { h: HistoryVM; refocusRef: React.RefObject<string | null> }) {
  const { perform } = useCustomerActions();
  const tenantId = useTenantStamp();
  const [editing, setEditing] = useState(false);
  const [body, setBody] = useState(h.body ?? "");
  const [error, setError] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();
  const editId = `note-edit-${h.id}`;
  useUnsavedGuard(editing && body.trim() !== (h.body ?? "").trim());

  function save() {
    if (pending) return;
    if (!body.trim()) {
      setError("A note cannot be empty. Delete it instead.");
      return;
    }
    setError(null);
    const prev = h.body ?? "";
    startTransition(async () => {
      const r = await perform(() => editNote({ tenantId, eventId: h.id, body }), {
        success: "Note updated.",
        undo: () => () => editNote({ tenantId, eventId: h.id, body: prev }),
        quietFail: true,
      });
      if (r.ok) {
        refocusRef.current = editId;
        setEditing(false);
      } else {
        setError(failureMessage(r.code));
      }
    });
  }

  function remove() {
    if (pending) return;
    refocusRef.current = NEW_NOTE_ID;
    startTransition(async () => {
      await perform(() => deleteNote({ tenantId, eventId: h.id }), {
        success: "Note deleted.",
        undo: () => () => restoreNote({ tenantId, eventId: h.id }),
      });
    });
  }

  if (editing) {
    return (
      <form
        onSubmit={(e) => {
          e.preventDefault();
          save();
        }}
        className="flex flex-col gap-2"
      >
        <label htmlFor={`note-body-${h.id}`} className="text-sm font-medium">Edit note</label>
        <Textarea id={`note-body-${h.id}`} value={body} onChange={(e) => setBody(e.target.value)} onKeyDown={(e) => ctrlEnter(e, save)} maxLength={2000} autoFocus />
        {error && <p role="alert" className="text-sm text-danger">{error}</p>}
        <div className="flex flex-wrap gap-2">
          <Button type="submit" className="min-h-11" aria-disabled={pending}>{pending ? "Saving" : "Save"}</Button>
          <Button
            type="button"
            variant="outline"
            className="min-h-11"
            onClick={() => {
              refocusRef.current = editId;
              setBody(h.body ?? "");
              setEditing(false);
            }}
          >
            Cancel
          </Button>
        </div>
      </form>
    );
  }

  return (
    <>
      <p className="min-w-0 text-sm break-words whitespace-pre-wrap">{h.body}</p>
      <p className="tabular text-xs text-muted-foreground">
        {h.author ? `${h.author}, ` : ""}
        {h.when}
        {h.edited ? ", edited" : ""}
      </p>
      {h.canChange && (
        <div className="flex flex-wrap gap-1">
          <Button id={editId} type="button" variant="ghost" className="min-h-11" onClick={() => { setBody(h.body ?? ""); setEditing(true); }}>
            Edit<span className="sr-only"> note from {h.when}</span>
          </Button>
          <Button type="button" variant="ghost" className="min-h-11" aria-disabled={pending} onClick={remove}>
            Delete<span className="sr-only"> note from {h.when}</span>
          </Button>
        </div>
      )}
    </>
  );
}
