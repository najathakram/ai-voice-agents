"use client";

import { useRouter } from "next/navigation";
import { useTransition } from "react";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { SCREEN } from "./words";

/** Skeleton for the toolbar and the grid (desktop) or five agenda rows (phone). Also what shows until the layout is known. */
export function AppointmentsSkeleton({ wide = true }: { wide?: boolean }) {
  return (
    <div role="group" aria-busy="true" aria-label={SCREEN.loading} className="flex flex-col gap-3">
      <span className="sr-only">{SCREEN.loading}</span>
      <Skeleton className="h-11 w-full max-w-xl" />
      {wide ? (
        <Skeleton className="h-[28rem] w-full" />
      ) : (
        <>
          <Skeleton className="h-14 w-full" />
          {Array.from({ length: 5 }, (_, i) => (
            <Skeleton key={i} className="h-16 w-full" />
          ))}
        </>
      )}
    </div>
  );
}

export function LoadError() {
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  return (
    <div className="flex flex-col items-start gap-3 rounded-lg border bg-card p-6" data-testid="appointments-screen">
      <p className="font-medium">{SCREEN.loadError}</p>
      <Button variant="outline" className="min-h-11" disabled={pending} onClick={() => startTransition(() => router.refresh())}>
        {SCREEN.tryAgain}
      </Button>
    </div>
  );
}
