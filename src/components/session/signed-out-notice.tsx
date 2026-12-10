"use client";

import Link from "next/link";
import { usePathname, useSearchParams } from "next/navigation";
import { signInPathFor } from "@/lib/safe-redirect";

export const SIGNED_OUT_MESSAGE = "You have been signed out. Sign in to continue.";

/** Said when a save failed because the session ended. The link returns to this same page after sign-in (A7). */
export function SignedOutNotice() {
  const pathname = usePathname();
  const search = useSearchParams().toString();
  return (
    <p role="alert" className="rounded-lg border border-destructive/40 bg-card p-3 text-sm font-medium">
      You have been signed out.{" "}
      <Link
        href={signInPathFor(pathname, search ? `?${search}` : "")}
        className="inline-flex min-h-11 items-center text-primary underline underline-offset-4 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
      >
        Sign in
      </Link>{" "}
      to continue.
    </p>
  );
}
