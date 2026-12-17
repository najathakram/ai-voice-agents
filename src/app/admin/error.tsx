"use client";

import { Button } from "@/components/ui/button";

// No AdminFrame here: the frame is only for people who passed the guard.
export default function AdminError({ reset }: { error: Error & { digest?: string }; reset: () => void }) {
  return (
    <div className="mx-auto max-w-5xl px-4 py-6 md:px-8">
      <div className="flex flex-col items-start gap-3 rounded-lg border bg-card p-6" role="alert">
        <h1 className="text-xl font-semibold tracking-tight">Something went wrong</h1>
        <p className="text-sm text-muted-foreground">This page could not be loaded. Nothing was changed.</p>
        <Button type="button" className="min-h-11" onClick={() => reset()}>
          Try again
        </Button>
      </div>
    </div>
  );
}
