"use client";

import { useState } from "react";
import { useCustomerActions } from "./context";

/** What a form holds: the version its text was loaded against, and the saved values it edits at that version. */
export interface LoadedState {
  version: number;
  saved: string;
}

/**
 * The page arrived with `props` (the row as saved now). A form moves to a newer version only when what it edits is
 * unchanged from what it loaded: the newer version was caused by other fields (a stage, an owner, a note). If the
 * saved values it edits changed, someone may have written them: the form keeps its version, the database refuses the
 * save and the person is told. `own` holds every version a change of the person's own to this job returned. Never goes back to an older version. The person's own changes elsewhere on the screen
 * earn no trust: only the form's own save (`afterOwnSave`) does.
 */
export function reconcile(state: LoadedState, props: LoadedState, own?: ReadonlySet<number>): LoadedState {
  // The person's own changes to this job (Done, the Undo of it) each answered with the version they left the row at.
  // The form steps over a version only when that exact next version is one of them: a version someone else wrote
  // is never skipped, so the database refuses the save and the person is told.
  let v = state.version;
  while (own?.has(v + 1)) v += 1;
  if (v > state.version) return { version: v, saved: state.saved };
  if (props.version > state.version && props.saved === state.saved) return props;
  // The refresh shows exactly the version the form holds: the saved values are what it is in step with now
  // (the server trims text the form may have kept untrimmed).
  if (props.version === state.version && props.saved !== state.saved) return props;
  return state;
}

/**
 * Where a form starts. Normally at the page's version. A form that comes back from another screen holding text typed
 * before it left (`carried`) starts at the version that text was typed against: it never adopts a newer one at mount
 * (L-025). If the page has moved on since, `reconcile` then keeps the old version and the save is refused.
 */
export function startState(props: LoadedState, carried?: LoadedState | null): LoadedState {
  return carried ?? props;
}

/** The form's own save went through and the database said which version the row is at now. */
export function afterOwnSave(version: number, saved: string): LoadedState {
  return { version, saved };
}

/**
 * The version a form's text was loaded against (A9, C1). `adopt` is called with the version a successful save of
 * this form returned. `acknowledge` is called once the person has been shown what is saved now after a refused save:
 * their next save is on purpose.
 */
export function useLoadedVersion(
  version: number,
  saved: string,
  jobId?: string,
  carried?: LoadedState | null,
): { loaded: number; state: LoadedState; adopt: (version: number, saved: string) => void; acknowledge: () => void } {
  const [state, setState] = useState<LoadedState>(() => startState({ version, saved }, carried));
  const { ownVersions } = useCustomerActions();
  const next = reconcile(state, { version, saved }, jobId ? ownVersions[jobId] : undefined);
  if (next !== state) setState(next);
  return {
    loaded: next.version,
    state: next,
    adopt: (v, s) => setState(afterOwnSave(v, s)),
    acknowledge: () => setState({ version, saved }),
  };
}
