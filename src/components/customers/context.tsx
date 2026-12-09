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
}

export interface CustomerActions {
  /** Run one change: on success a toast (with Undo when there is a way back), on failure "That did not save". */
  perform: <T extends object>(op: () => Promise<ActionResult<T>>, opts: PerformOptions<T>) => Promise<ActionResult<T>>;
  /** Move keyboard focus somewhere safe (the page heading). */
  focusHeading: () => void;
}

const Ctx = createContext<CustomerActions | null>(null);

export const CustomerActionsProvider = Ctx.Provider;

export function useCustomerActions(): CustomerActions {
  const v = useContext(Ctx);
  if (!v) throw new Error("CustomerActionsProvider is missing");
  return v;
}
