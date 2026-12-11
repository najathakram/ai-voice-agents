import Link from "next/link";
import { Button } from "@/components/ui/button";

/** What a manager or staff member sees at /billing: the same as a page that does not exist. */
export default function BillingNotFound() {
  return (
    <div className="flex flex-col items-center gap-3 rounded-lg border border-dashed bg-card px-6 py-14 text-center">
      <h1 className="text-lg font-semibold">Page not found</h1>
      <p className="max-w-sm text-sm text-muted-foreground">This page does not exist, or you do not have access to it.</p>
      <Button asChild variant="outline" className="min-h-11"><Link href="/">Back to Today</Link></Button>
    </div>
  );
}
