"use client";

import { createContext, useContext } from "react";
import type { ActionResult } from "@/modules/customers/result";

export interface PerformOptions<T extends object> {
  /** Toast text on success. */
  success: string | ((r: T) => string);
  /** Builds the way back. Without it the toast has no Undo. */
  undo?: (r: T) => () => Promise<ActionResult>;
  /** Said when the database refuses the Undo (the change can no longer be taken back). */
  undoRefused?: string;
  /** The caller shows the failure itself (an inline message), so no failure toast. */
  quietFail?: boolean;
  /** Whose change this is. The toast names them when a different customer is open by the time it is read. */
  customer?: { id: string; label: string };
  /** The job this change is on: a version the change returns is the person's own, and the job's form adopts it. */
  job?: string;
  /** The success words without the final full stop, used with "for <customer>". Defaults to `success` minus its full stop. */
  named?: string;
}

export interface CustomerActions {
  /** Run one change: on success a toast (with Undo when there is a way back), on failure "That did not save". */
  perform: <T extends object>(op: () => Promise<ActionResult<T>>, opts: PerformOptions<T>) => Promise<ActionResult<T>>;
  /** For each job: every version the person's own changes to its next step returned (Done, or the Undo of it). */
  ownVersions: Readonly<Record<string, ReadonlySet<number>>>;
  /** Move keyboard focus somewhere safe (the page heading). */
  focusHeading: () => void;
  /** Show another open job of the open customer (puts `j=<id>` in the URL). */
  openJob: (jobId: string) => void;
}

const Ctx = createContext<CustomerActions | null>(null);

export const CustomerActionsProvider = Ctx.Provider;

export function useCustomerActions(): CustomerActions {
  const v = useContext(Ctx);
  if (!v) throw new Error("CustomerActionsProvider is missing");
  return v;
}
