import { Suspense } from "react";
import { SidebarInset, SidebarProvider, SidebarTrigger } from "@/components/ui/sidebar";
import { TooltipProvider } from "@/components/ui/tooltip";
import { AppSidebar } from "@/components/app-shell/app-sidebar";
import { MobileNav } from "@/components/app-shell/mobile-nav";
import { SignOutButton } from "@/components/app-shell/user-menu";
import { Skeleton } from "@/components/ui/skeleton";
import { timeZoneLabel } from "@/lib/format";
import { requireMembership } from "@/modules/tenancy/context";

async function Shell({ children }: { children: React.ReactNode }) {
  const ctx = await requireMembership();
  const tenant = ctx.active.tenant;
  return (
    <SidebarProvider>
      <AppSidebar tenantName={tenant.name} footer={<SignOutButton />} />
      <SidebarInset className="min-w-0">
        <header className="sticky top-0 z-30 flex h-14 items-center gap-3 border-b bg-background/95 px-4 backdrop-blur md:px-6">
          <SidebarTrigger className="-ml-1 size-11 md:size-8" aria-label="Show or hide navigation" />
          <span className="truncate text-sm font-semibold md:hidden" title={tenant.name}>
            {tenant.name}
          </span>
          <span className="ml-auto truncate text-xs text-muted-foreground">
            Times in {timeZoneLabel(tenant.timezone)}
          </span>
        </header>
        <div className="mx-auto w-full max-w-6xl flex-1 px-4 pt-6 pb-24 md:px-6 md:pb-10">{children}</div>
      </SidebarInset>
      <MobileNav />
    </SidebarProvider>
  );
}

function ShellFallback() {
  return (
    <div className="flex min-h-svh flex-col gap-4 p-6" aria-busy="true" aria-label="Loading">
      <Skeleton className="h-8 w-48" />
      <Skeleton className="h-40 w-full" />
    </div>
  );
}

export default function AppLayout({ children }: { children: React.ReactNode }) {
  return (
    <TooltipProvider>
      <Suspense fallback={<ShellFallback />}>
        <Shell>{children}</Shell>
      </Suspense>
    </TooltipProvider>
  );
}
