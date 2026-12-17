"use client";

import { useState, useSyncExternalStore } from "react";
import { Download } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { SidebarMenuButton, SidebarMenuItem } from "@/components/ui/sidebar";
import { installMode } from "./install-mode";
import { installStore } from "./install-store";

export function standalone(): boolean {
  return window.matchMedia("(display-mode: standalone)").matches || (navigator as Navigator & { standalone?: boolean }).standalone === true;
}

export function ios(): boolean {
  const ua = navigator.userAgent;
  return /iPhone|iPad|iPod/.test(ua) || (/Macintosh/.test(ua) && navigator.maxTouchPoints > 1);
}

/** Sidebar entry "Install app". Never opens by itself; hidden when installed or when the browser cannot install. */
export function InstallApp() {
  const prompt = useSyncExternalStore(installStore.subscribe, installStore.getEvent, () => null);
  const installed = useSyncExternalStore(installStore.subscribe, installStore.isInstalled, () => false);
  // Read once on the client; null while rendering on the server so both renders agree.
  const envKey = useSyncExternalStore(
    () => () => {},
    () => `${standalone() ? "s" : "-"}${ios() ? "i" : "-"}`,
    () => null,
  );
  const [steps, setSteps] = useState(false);

  if (!envKey) return null;
  const mode = installMode({ hasPrompt: prompt !== null, isStandalone: installed || envKey[0] === "s", isIos: envKey[1] === "i" });
  if (mode === "hidden") return null;

  async function onClick() {
    if (mode === "ios-steps") return setSteps(true);
    if (!prompt) return;
    try {
      await prompt.prompt();
      await prompt.userChoice;
    } catch {
      // Nothing to report: the event is spent either way.
    }
    // A used event cannot prompt again. Hide the item; a new browser event brings it back.
    installStore.clear();
  }

  return (
    <>
      <SidebarMenuItem>
        <SidebarMenuButton onClick={onClick} tooltip="Install app" className="h-11 md:h-8">
          <Download aria-hidden="true" />
          <span>Install app</span>
        </SidebarMenuButton>
      </SidebarMenuItem>
      <Dialog open={steps} onOpenChange={setSteps}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Install the app</DialogTitle>
            <DialogDescription>In Safari, tap the Share button, then Add to Home Screen.</DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button onClick={() => setSteps(false)} className="h-11 md:h-8">
              Got it
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}
