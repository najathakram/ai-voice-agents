import { Suspense } from "react";
import { SidebarInset, SidebarProvider, SidebarTrigger } from "@/components/ui/sidebar";
import { TooltipProvider } from "@/components/ui/tooltip";
import { AppSidebar } from "@/components/app-shell/app-sidebar";
import { OfflineBar } from "@/components/pwa/offline-bar";
import { FocusOnNavigate } from "@/components/app-shell/focus-on-navigate";
import { MobileNav } from "@/components/app-shell/mobile-nav";
import { TenantSwitcher } from "@/components/app-shell/tenant-switcher";
import { SignOutButton } from "@/components/app-shell/user-menu";
import { ShellFallback } from "@/components/app-shell/shell-fallback";
import { timeZoneLabel } from "@/lib/format";
import { requireMembership } from "@/modules/tenancy/context";
import { switchableMemberships } from "@/modules/tenancy/model";

async function Shell({ children }: { children: React.ReactNode }) {
  const ctx = await requireMembership();
  const tenant = ctx.active.tenant;
  const tz = timeZoneLabel(tenant.timezone);
  const role = ctx.active.role;
  // Only people who belong to more than one business get a switcher.
  const choices = switchableMemberships(ctx.memberships);
  return (
    <SidebarProvider>
      <a
        href="#main-content"
        className="sr-only focus:not-sr-only focus:fixed focus:top-2 focus:left-2 focus:z-50 focus:rounded-md focus:bg-background focus:px-3 focus:py-2 focus:text-sm focus:font-medium focus:shadow-md focus:ring-2 focus:ring-ring"
      >
        Skip to content
      </a>
      <AppSidebar tenantName={tenant.name} role={role} footer={<SignOutButton />} />
      <SidebarInset id="main-content" tabIndex={-1} className="min-w-0 outline-none">
        <FocusOnNavigate />
        <OfflineBar />
        <header className="sticky top-0 z-30 flex h-14 items-center gap-3 border-b bg-background/95 px-4 backdrop-blur md:px-6">
          <SidebarTrigger className="-ml-1 size-11 md:size-8" aria-label="Show or hide navigation" />
          {choices.length > 1 ? (
            <TenantSwitcher tenants={choices.map((m) => ({ id: m.tenantId, name: m.tenant.name }))} activeId={ctx.active.tenantId} />
          ) : (
            /* The business name is the important text: it wraps to two lines before it is ever cut. */
            <span data-testid="header-tenant-name" className="line-clamp-2 min-w-0 text-sm leading-tight font-semibold break-words md:hidden">
              {tenant.name}
            </span>
          )}
          {/* Secondary: shortened on a phone, with the full text kept for screen readers. */}
          <span className="ml-auto max-w-[7rem] shrink-0 text-right text-xs leading-tight text-muted-foreground sm:max-w-none" aria-hidden="true">
            Times in {tz}
          </span>
          <span className="sr-only">Times in {tz}</span>
        </header>
        <div className="mx-auto w-full max-w-6xl flex-1 px-4 pt-6 pb-24 md:px-6 md:pb-10">{children}</div>
      </SidebarInset>
      <MobileNav role={role} />
    </SidebarProvider>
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
