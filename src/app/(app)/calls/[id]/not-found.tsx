import Link from "next/link";
import { Button } from "@/components/ui/button";

/** Same response for "does not exist" and "belongs to another business": never confirm existence. */
export default function CallNotFound() {
  return (
    <div className="flex flex-col items-center gap-3 rounded-lg border border-dashed bg-card px-6 py-14 text-center">
      <h1 className="text-lg font-semibold">Call not found</h1>
      <p className="max-w-sm text-sm text-muted-foreground">This call does not exist, or it belongs to a business you do not have access to.</p>
      <Button asChild variant="outline" className="min-h-10"><Link href="/calls">Back to calls</Link></Button>
    </div>
  );
}
