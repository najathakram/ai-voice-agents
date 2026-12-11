"use client";

import { useRouter } from "next/navigation";
import { LogOut } from "lucide-react";
import { createClient } from "@/lib/supabase/client";
import { InstallApp } from "@/components/pwa/install-app";
import { SidebarMenu, SidebarMenuButton, SidebarMenuItem } from "@/components/ui/sidebar";

export function SignOutButton() {
  const router = useRouter();
  async function signOut() {
    await createClient().auth.signOut();
    router.replace("/auth/login");
    router.refresh();
  }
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
