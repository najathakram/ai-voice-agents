"use client";

import { useRouter } from "next/navigation";
import { useEffect } from "react";

/**
 * The open customer was merged away: go to the one that was kept. A server redirect() here would throw away the whole
 * screen, and with it an open dialog and what was typed into it (Q118).
 */
export function FollowMerge({ href }: { href: string }) {
  const router = useRouter();
  useEffect(() => router.replace(href, { scroll: false }), [router, href]);
  return <p className="rounded-lg border bg-card p-6 text-sm text-muted-foreground">This customer was merged. Opening the one that was kept.</p>;
}
