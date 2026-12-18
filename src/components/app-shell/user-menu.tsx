"use client";

import { useRouter } from "next/navigation";
import { LogOut } from "lucide-react";
import { createClient } from "@/lib/supabase/client";
import { signOutAndLeave, unsubscribeThisDevice } from "./sign-out";
import { InstallApp } from "@/components/pwa/install-app";
import { SidebarMenu, SidebarMenuButton, SidebarMenuItem } from "@/components/ui/sidebar";
import type { MemberRole } from "@/modules/tenancy/model";

/** Signs out and returns to the sign-in page. Shared by the sidebar button and the phone More sheet. */
export function useSignOut() {
  const router = useRouter();
  return () =>
    signOutAndLeave({
      unsubscribe: unsubscribeThisDevice,
      signOut: () => createClient().auth.signOut(),
      leave: () => {
        router.replace("/auth/login");
        router.refresh();
      },
    });
}

/** Staff have no Settings or Billing, so one line says who changes them (shown in the sidebar and the phone More sheet). */
export const STAFF_LIMITS_LINE = "Prices and settings are changed by an owner or manager.";

export function SignOutButton({ role }: { role: MemberRole }) {
  const signOut = useSignOut();
  return (
    <SidebarMenu>
      {role === "staff" && (
        <SidebarMenuItem>
          <p className="px-2 text-meta text-muted-foreground group-data-[collapsible=icon]:hidden">{STAFF_LIMITS_LINE}</p>
        </SidebarMenuItem>
      )}
      <InstallApp />
      <SidebarMenuItem>
        <SidebarMenuButton onClick={signOut} tooltip="Sign out">
          <LogOut aria-hidden="true" />
          <span>Sign out</span>
        </SidebarMenuButton>
      </SidebarMenuItem>
    </SidebarMenu>
  );
}
