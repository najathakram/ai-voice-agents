import Link from "next/link";
import { Button } from "@/components/ui/button";

export const SETTINGS_PERMISSION_SENTENCE = "Only owners and managers can change settings.";

/** What a person sees at a settings address their role may not open (docs/24: permission denied is its own state). */
export function SettingsPermissionState() {
  return (
    <div className="flex max-w-xl flex-col gap-4 rounded-lg border bg-card p-6" data-testid="settings-permission-state">
      <h1 className="text-2xl font-semibold">Settings</h1>
      <p className="text-sm text-muted-foreground">{SETTINGS_PERMISSION_SENTENCE}</p>
      <div>
        <Button asChild className="min-h-11">
          <Link href="/">Go to Today</Link>
        </Button>
      </div>
    </div>
  );
}
