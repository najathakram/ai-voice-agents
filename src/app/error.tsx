"use client";

import Link from "next/link";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";

/** Last-resort error page for anything outside the signed-in shell. Plain words, one way on. */
export default function RootError({ reset }: { error: Error & { digest?: string }; reset: () => void }) {
  return (
    <div className="flex min-h-svh w-full items-center justify-center p-6 md:p-10">
      <div className="w-full max-w-sm">
        <Card role="alert">
          <CardHeader>
            <CardTitle as="h1" className="text-2xl">Something went wrong</CardTitle>
          </CardHeader>
          <CardContent className="flex flex-col gap-4">
            <p className="text-sm text-muted-foreground">This page could not be loaded. Nothing was changed.</p>
            <Button type="button" className="min-h-11 w-full" onClick={() => reset()}>Try again</Button>
            <Link href="/" className="inline-flex min-h-11 items-center justify-center text-sm underline underline-offset-4 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring">
              Go to Today
            </Link>
          </CardContent>
        </Card>
      </div>
    </div>
  );
}
