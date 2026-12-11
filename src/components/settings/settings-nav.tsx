"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { ChevronRight } from "lucide-react";
import { cn } from "@/lib/utils";

export interface SettingsNavItem {
  href: string;
  label: string;
}

/** The section list: a column on the left on desktop, full-width rows above the content on a phone. */
export function SettingsNav({ items }: { items: readonly SettingsNavItem[] }) {
  const pathname = usePathname();
  return (
    <nav aria-label="Settings sections" className="md:w-52 md:shrink-0">
      <ul className="flex flex-col overflow-hidden rounded-lg border bg-card md:border-0 md:bg-transparent">
        {items.map((item) => {
          const active = pathname === item.href || pathname.startsWith(`${item.href}/`);
          return (
            <li key={item.href} className="border-b last:border-b-0 md:border-b-0">
              <Link
                href={item.href}
                aria-current={active ? "page" : undefined}
                className={cn(
                  "flex min-h-11 items-center justify-between gap-2 px-4 text-sm font-medium outline-none focus-visible:ring-[3px] focus-visible:ring-ring md:rounded-md",
                  active ? "bg-muted text-foreground" : "text-muted-foreground hover:bg-muted hover:text-foreground",
                )}
              >
                {item.label}
                <ChevronRight className="size-4 md:hidden" aria-hidden="true" />
              </Link>
            </li>
          );
        })}
      </ul>
    </nav>
  );
}
