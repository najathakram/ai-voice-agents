"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { BellNavItem } from "@/components/notifications/notification-bell";
import { cn } from "@/lib/utils";
import type { MemberRole } from "@/modules/tenancy/model";
import { MoreSheet } from "./more-sheet";
import { MOBILE_NAV_MAX, isActive, navFor } from "./nav";

/** Fixed bottom navigation for phones (docs/24 mobile layout). Hidden from md up. The last place is always More. */
export function MobileNav({ role }: { role: MemberRole }) {
  const pathname = usePathname();
  const all = navFor(role);
  const bar = all.filter((i) => i.mobile).slice(0, MOBILE_NAV_MAX);
  const more = all.filter((i) => !bar.includes(i));
  return (
    <nav
      aria-label="Primary"
      className="fixed inset-x-0 bottom-0 z-40 border-t material-bar pb-[env(safe-area-inset-bottom)] md:hidden"
    >
      <ul className="grid" style={{ gridTemplateColumns: `repeat(${bar.length + 2}, minmax(0, 1fr))` }}>
        {bar.map((item) => {
          const active = isActive(pathname, item.href);
          return (
            <li key={item.href}>
              <Link
                href={item.href}
                aria-current={active ? "page" : undefined}
                className={cn(
                  "flex min-h-14 flex-col items-center justify-center gap-1 text-xs font-medium focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring",
                  active ? "font-semibold text-primary" : "text-muted-foreground",
                )}
              >
                <item.icon className="size-6" aria-hidden="true" />
                {item.label}
              </Link>
            </li>
          );
        })}
        <BellNavItem active={isActive(pathname, "/notifications")} />
        <li>
          <MoreSheet items={more} role={role} />
        </li>
      </ul>
    </nav>
  );
}
