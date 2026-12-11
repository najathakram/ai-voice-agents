"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { BellNavItem } from "@/components/notifications/notification-bell";
import { cn } from "@/lib/utils";
import { MOBILE_NAV_MAX, NAV_ITEMS, isActive } from "./nav";

/** Fixed bottom navigation for phones (docs/24 mobile layout). Hidden from md up. */
export function MobileNav() {
  const pathname = usePathname();
  const items = NAV_ITEMS.filter((i) => i.mobile).slice(0, MOBILE_NAV_MAX);
  return (
    <nav
      aria-label="Primary"
      className="fixed inset-x-0 bottom-0 z-40 border-t bg-card pb-[env(safe-area-inset-bottom)] md:hidden"
    >
      <ul className="grid" style={{ gridTemplateColumns: `repeat(${items.length + 1}, minmax(0, 1fr))` }}>
        {items.map((item) => {
          const active = isActive(pathname, item.href);
          return (
            <li key={item.href}>
              <Link
                href={item.href}
                aria-current={active ? "page" : undefined}
                className={cn(
                  "flex min-h-14 flex-col items-center justify-center gap-1 text-xs font-medium focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring",
                  active ? "text-primary" : "text-muted-foreground",
                )}
              >
                <item.icon className="size-5" aria-hidden="true" />
                {item.label}
              </Link>
            </li>
          );
        })}
        <BellNavItem active={isActive(pathname, "/notifications")} />
      </ul>
    </nav>
  );
}
