"use client";

import { useState } from "react";
import { useCustomerActions } from "./context";

/**
 * The version a form's text was loaded against (A9). The page may re-render with a newer version for reasons that
 * are not someone else's edit of what the form holds: the person's own change on this screen (Done, a stage, an
 * Undo), a change to other fields, or the form being exactly in step with what is saved. Then the form moves on to
 * the new version. If what is saved CHANGED while the form holds something else, and the person did not do it, the
 * form keeps its old version: the database refuses the save and the person is told.
 * `acknowledge` is called once the person has been shown what is saved now: their next save is on purpose.
 */
export function useLoadedVersion(version: number, saved: string, inStep: boolean): { loaded: number; acknowledge: () => void } {
  const { ownChanges } = useCustomerActions();
  const [state, setState] = useState({ version, saved, own: ownChanges });
  if (version !== state.version && (saved === state.saved || inStep || ownChanges > state.own)) setState({ version, saved, own: ownChanges });
  return { loaded: state.version, acknowledge: () => setState({ version, saved, own: ownChanges }) };
}
