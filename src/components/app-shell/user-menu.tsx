"use client";

import { useRouter } from "next/navigation";
import { LogOut } from "lucide-react";
import { createClient } from "@/lib/supabase/client";
import { signOutAndLeave, unsubscribeThisDevice } from "./sign-out";
import { InstallApp } from "@/components/pwa/install-app";
import { SidebarMenu, SidebarMenuButton, SidebarMenuItem } from "@/components/ui/sidebar";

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

export function SignOutButton() {
  const signOut = useSignOut();
  return (
    <SidebarMenu>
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
