import { TenantStamp } from "@/components/app-shell/tenant-stamp";
import Link from "next/link";
import { Suspense } from "react";
import { Skeleton } from "@/components/ui/skeleton";
import { NotificationSettings } from "@/components/notifications/notification-settings";
import { createClient } from "@/lib/supabase/server";
import { getConfig } from "@/server/config";
import { vapidFrom } from "@/modules/notifications/vapid";
import { effectivePrefs, memberPhone, platformSenderState } from "@/modules/notifications/queries";
import { requireMembership } from "@/modules/tenancy/context";

export const metadata = { title: "Alert settings" };

async function SettingsContent() {
  const ctx = await requireMembership();
  const supabase = await createClient();
  const isLead = ctx.active.role === "owner" || ctx.active.role === "manager";
  const env = await getConfig();
  const [prefs, senderState, phone, claims] = await Promise.all([
    effectivePrefs(supabase, ctx.active.tenantId),
    platformSenderState(supabase),
    isLead ? memberPhone(supabase, ctx.active.tenantId, ctx.userId) : Promise.resolve(null),
    supabase.auth.getClaims(),
  ]);
  const address = typeof claims.data?.claims?.email === "string" ? claims.data.claims.email : null;
  return (
    <TenantStamp id={ctx.active.tenantId}>
    <NotificationSettings
      prefs={prefs}
      email={{ address, connected: Boolean(env.RESEND_API_KEY && env.EMAIL_FROM) }}
      isLead={isLead}
      senderState={senderState}
      phone={phone}
      pushKey={isLead ? (vapidFrom(env.VAPID_PRIVATE_KEY, env.APP_BASE_URL)?.publicKey ?? null) : null}
    />
    </TenantStamp>
  );
}

export default function AlertSettingsPage() {
  return (
    <div className="flex max-w-3xl flex-col gap-6">
      <div>
        <h1 className="text-2xl font-semibold tracking-tight">Alert settings</h1>
        <p className="text-sm text-muted-foreground">
          Choose how you hear about calls and visits.{" "}
          <Link href="/notifications" className="inline-flex min-h-11 items-center text-primary underline underline-offset-4 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring">
            See your alerts
          </Link>
        </p>
      </div>
      <Suspense fallback={<Skeleton className="h-96 w-full" aria-label="Loading settings" />}>
        <SettingsContent />
      </Suspense>
    </div>
  );
}
