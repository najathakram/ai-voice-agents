"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { Check, ChevronsUpDown } from "lucide-react";
import { Button } from "@/components/ui/button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { switchTenant } from "@/modules/tenancy/actions";

export interface SwitcherTenant {
  id: string;
  name: string;
}

/**
 * Header switcher for people who belong to more than one business. The layout only renders it for two or more; the
 * server action checks the choice against the person's own active memberships before it writes the cookie.
 */
export function TenantSwitcher({ tenants, activeId }: { tenants: readonly SwitcherTenant[]; activeId: string }) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const active = tenants.find((t) => t.id === activeId);

  async function choose(id: string) {
    if (id === activeId || busy) {
      setOpen(false);
      return;
    }
    setBusy(true);
    setFailed(false);
    try {
      const result = await switchTenant({ tenantId: id });
      if (result.ok) {
        setOpen(false);
        // The page that was open belongs to the other business: go to Today and reload what the shell shows.
        router.push("/");
        router.refresh();
      } else {
        setFailed(true);
      }
    } catch {
      setFailed(true);
    } finally {
      setBusy(false);
    }
  }

  return (
    <DropdownMenu open={open} onOpenChange={setOpen}>
      <DropdownMenuTrigger asChild>
        <Button type="button" variant="outline" className="min-h-11 min-w-0 max-w-[14rem] shrink justify-between gap-2 md:min-h-9" data-testid="tenant-switcher">
          <span className="truncate">{active?.name ?? "Choose business"}</span>
          <ChevronsUpDown className="size-4 opacity-60" aria-hidden="true" />
          <span className="sr-only">Switch business</span>
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start" className="min-w-56">
        <DropdownMenuLabel>Your businesses</DropdownMenuLabel>
        {tenants.map((t) => (
          <DropdownMenuItem
            key={t.id}
            className="min-h-11"
            disabled={busy}
            onSelect={(e) => {
              // Stay open until the server has answered, so a refusal can be shown here.
              e.preventDefault();
              void choose(t.id);
            }}
          >
            <span className="min-w-0 flex-1 truncate">{t.name}</span>
            {t.id === activeId && <Check className="size-4" aria-label="Open now" />}
          </DropdownMenuItem>
        ))}
        {failed && (
          <p role="alert" className="px-2 py-1.5 text-sm text-destructive">
            Could not switch. Try again.
          </p>
        )}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
