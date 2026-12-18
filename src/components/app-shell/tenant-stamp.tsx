"use client";

import { createContext, Fragment, useContext, useEffect } from "react";
import { useRouter } from "next/navigation";
import { Button } from "@/components/ui/button";
import { shellIsStale, STALE_SHELL_TEXT } from "@/modules/tenancy/model";

const Ctx = createContext("");
const ShellCtx = createContext("");

/**
 * The layout wraps the page area in this with the business id the HEADER was rendered for. A layout stays mounted when a tab
 * navigates, so a tab left open after switching business in another tab keeps the old header while a new page renders for the
 * open business; `TenantStamp` compares the two and never shows one business's header over another's data.
 */
export function ShellTenant({ id, children }: { id: string; children: React.ReactNode }) {
  return <ShellCtx.Provider value={id}>{children}</ShellCtx.Provider>;
}

/** Shown in place of a page whose business is not the one in the header: one refresh brings both to the open business. */
function StaleShell() {
  const router = useRouter();
  // A refresh asked for while the navigation that brought this page is still settling can be dropped, so ask again (a few times,
  // until this note is replaced); the button below is the way out if none arrives.
  useEffect(() => {
    router.refresh();
    let tries = 0;
    const t = setInterval(() => {
      if (++tries > 6) clearInterval(t);
      else router.refresh();
    }, 1500);
    return () => clearInterval(t);
  }, [router]);
  return (
    <div role="status" className="flex flex-col items-start gap-3 rounded-lg border bg-card p-6" data-testid="stale-shell">
      <p className="text-sm">{STALE_SHELL_TEXT}</p>
      <Button type="button" variant="outline" className="min-h-11" onClick={() => window.location.reload()}>
        Reload this page
      </Button>
    </div>
  );
}

/**
 * Each page wraps what it renders in this, with the business id it was rendered for (so the id and the data come from the
 * same render; a layout stays mounted across navigation and would not do). Every save sends it and the server refuses
 * it when it is not the open business. The key remounts the page's forms when a refresh brings another business.
 * A page for another business than the header's shows only the refresh note (nothing of its data).
 */
export function TenantStamp({ id, children }: { id: string; children: React.ReactNode }) {
  const shell = useContext(ShellCtx);
  if (shellIsStale(shell, id)) return <StaleShell />;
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
