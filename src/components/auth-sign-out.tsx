"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { Button } from "@/components/ui/button";
import { signOutAndLeave, unsubscribeThisDevice } from "@/components/app-shell/sign-out";
import { createClient } from "@/lib/supabase/client";

/** Plain Sign out button for pages outside the app shell (the "no access" page). */
export function AuthSignOut({ variant }: { variant?: "outline" }) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  return (
    <Button
      type="button"
      variant={variant}
      className="min-h-11 w-full"
      disabled={busy}
      onClick={async () => {
        setBusy(true);
        await signOutAndLeave({
          unsubscribe: unsubscribeThisDevice,
          signOut: () => createClient().auth.signOut(),
          leave: () => {
            router.replace("/auth/login");
            router.refresh();
          },
        });
      }}
    >
      {busy ? "Signing out…" : "Sign out"}
    </Button>
  );
}
