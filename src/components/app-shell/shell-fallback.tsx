import { Skeleton } from "@/components/ui/skeleton";

export function ShellFallback() {
  return (
    <div role="status" aria-busy="true" className="flex min-h-svh flex-col gap-4 p-6">
      <span className="sr-only">Loading</span>
      <Skeleton className="h-8 w-48" />
      <Skeleton className="h-40 w-full" />
    </div>
  );
}
