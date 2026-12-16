"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import {
  Sidebar,
  SidebarContent,
  SidebarFooter,
  SidebarGroup,
  SidebarGroupContent,
  SidebarHeader,
  SidebarMenu,
  SidebarMenuButton,
  SidebarMenuItem,
} from "@/components/ui/sidebar";
import { NotificationBell } from "@/components/notifications/notification-bell";
import type { MemberRole } from "@/modules/tenancy/model";
import { isActive, navFor } from "./nav";

export function AppSidebar({ tenantName, role, footer }: { tenantName: string; role: MemberRole; footer: React.ReactNode }) {
  const pathname = usePathname();
  return (
    <Sidebar collapsible="icon" aria-label="Primary">
      <SidebarHeader>
        <div className="flex min-w-0 flex-col gap-0.5 px-2 py-1.5">
          {/* eslint-disable-next-line @next/next/no-img-element -- static SVG, nothing to optimise */}
          <img src="/brand/oiee-logo.svg" alt="oiee" className="h-7 w-auto self-start group-data-[collapsible=icon]:hidden" />
          {/* eslint-disable-next-line @next/next/no-img-element -- static SVG, nothing to optimise */}
          <img src="/icons/favicon.svg" alt="oiee" className="hidden size-7 group-data-[collapsible=icon]:block" />
          <span className="truncate text-meta text-muted-foreground group-data-[collapsible=icon]:hidden" title={tenantName}>
            {tenantName}
          </span>
        </div>
      </SidebarHeader>
      <SidebarContent>
        <SidebarGroup>
          <SidebarGroupContent>
            <SidebarMenu>
              {navFor(role).map((item) => {
                const active = isActive(pathname, item.href);
                return (
                  <SidebarMenuItem key={item.href}>
                    <SidebarMenuButton asChild isActive={active} tooltip={item.label}>
                      <Link href={item.href} aria-current={active ? "page" : undefined}>
                        <item.icon aria-hidden="true" />
                        <span>{item.label}</span>
                      </Link>
                    </SidebarMenuButton>
                  </SidebarMenuItem>
                );
              })}
              <NotificationBell />
            </SidebarMenu>
          </SidebarGroupContent>
        </SidebarGroup>
      </SidebarContent>
      <SidebarFooter>{footer}</SidebarFooter>
    </Sidebar>
  );
}
