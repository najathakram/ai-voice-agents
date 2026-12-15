"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";

const LINKS = [
  { href: "/admin", label: "Businesses", current: (p: string) => p === "/admin" || p.startsWith("/admin/tenants") },
  { href: "/admin/operations", label: "Operations", current: (p: string) => p.startsWith("/admin/operations") },
  { href: "/admin/keys", label: "Provider keys", current: (p: string) => p.startsWith("/admin/keys") },
  { href: "/account/security", label: "Security", current: () => false },
];

/** The top bar links of the platform admin. The current section is marked. */
export function AdminNav() {
  const path = usePathname();
  return (
    <nav aria-label="Platform admin" className="flex items-center gap-4 text-sm">
      {LINKS.map((l) => {
        const here = l.current(path);
        return (
          <Link
            key={l.href}
            href={l.href}
            aria-current={here ? "page" : undefined}
            className={`inline-flex min-h-11 items-center ${
              here ? "font-semibold text-foreground underline underline-offset-4" : "text-muted-foreground hover:text-foreground hover:underline underline-offset-4"
            }`}
          >
            {l.label}
          </Link>
        );
      })}
    </nav>
  );
}
