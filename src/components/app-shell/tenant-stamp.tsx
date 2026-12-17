"use client";

import { createContext, Fragment, useContext } from "react";

const Ctx = createContext("");

/**
 * Each page wraps what it renders in this, with the business id it was rendered for (so the id and the data come from the
 * same render; a layout stays mounted across navigation and would not do). Every save sends it and the server refuses
 * it when it is not the open business. The key remounts the page's forms when a refresh brings another business.
 */
export function TenantStamp({ id, children }: { id: string; children: React.ReactNode }) {
  return (
    <Ctx.Provider value={id}>
      <Fragment key={id}>{children}</Fragment>
    </Ctx.Provider>
  );
}

/** The business the page was rendered for; "" outside a stamp, which the server refuses. */
export function useTenantStamp(): string {
  return useContext(Ctx);
}
