"use client";

import Link from "next/link";
import { useState } from "react";
import { usePathname } from "next/navigation";
import { Ellipsis, LogOut } from "lucide-react";
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle, SheetTrigger } from "@/components/ui/sheet";
import { cn } from "@/lib/utils";
import { isActive, type NavItem } from "./nav";
import type { MemberRole } from "@/modules/tenancy/model";
import { STAFF_LIMITS_LINE, useSignOut } from "./user-menu";

const row =
  "flex min-h-12 w-full items-center gap-3 rounded-md px-3 text-left text-sm font-medium outline-none hover:bg-muted focus-visible:ring-[3px] focus-visible:ring-ring";

/**
 * The phone "More" place in the bottom bar: a sheet with the screens that do not fit in the bar (for owners and
 * managers, Settings) and Sign out, which a phone has no other place for.
 */
export function MoreSheet({ items, role }: { items: readonly NavItem[]; role: MemberRole }) {
  const [open, setOpen] = useState(false);
  const pathname = usePathname();
  const signOut = useSignOut();
  const active = items.some((i) => isActive(pathname, i.href));
  return (
    <Sheet open={open} onOpenChange={setOpen}>
      <SheetTrigger asChild>
        <button
          type="button"
          className={cn(
            "flex min-h-14 w-full flex-col items-center justify-center gap-1 text-xs font-medium focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring",
            active ? "text-primary" : "text-muted-foreground",
          )}
        >
          <Ellipsis className="size-5" aria-hidden="true" />
          More
        </button>
      </SheetTrigger>
      <SheetContent side="bottom" className="pb-[env(safe-area-inset-bottom)]">
        <SheetHeader>
          <SheetTitle>More</SheetTitle>
          <SheetDescription className="sr-only">Other screens and sign out</SheetDescription>
        </SheetHeader>
        <ul className="flex flex-col gap-1 px-2 pb-4">
          {items.map((item) => (
            <li key={item.href}>
              <Link
                href={item.href}
                aria-current={isActive(pathname, item.href) ? "page" : undefined}
                className={row}
                onClick={() => setOpen(false)}
              >
                <item.icon className="size-5" aria-hidden="true" />
                {item.label}
              </Link>
            </li>
          ))}
          {role === "staff" && <li className="px-3 py-1 text-sm text-muted-foreground">{STAFF_LIMITS_LINE}</li>}
          <li>
            <button type="button" className={row} onClick={() => void signOut()}>
              <LogOut className="size-5" aria-hidden="true" />
              Sign out
            </button>
          </li>
        </ul>
      </SheetContent>
    </Sheet>
  );
}
