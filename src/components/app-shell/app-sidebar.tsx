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
import { isActive, navItemsFor } from "./nav";

export function AppSidebar({ tenantName, role, footer }: { tenantName: string; role: MemberRole; footer: React.ReactNode }) {
  const pathname = usePathname();
  return (
    <Sidebar collapsible="icon" aria-label="Primary">
      <SidebarHeader>
        <div className="flex min-w-0 flex-col px-2 py-1.5 group-data-[collapsible=icon]:hidden">
          <span className="text-xs font-medium uppercase tracking-wide text-muted-foreground">
            Virtual receptionist
          </span>
          <span className="truncate text-sm font-semibold" title={tenantName}>
            {tenantName}
          </span>
        </div>
      </SidebarHeader>
      <SidebarContent>
        <SidebarGroup>
          <SidebarGroupContent>
            <SidebarMenu>
              {navItemsFor(role).map((item) => {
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
