import { Suspense } from "react";
import { TenantStamp } from "@/components/app-shell/tenant-stamp";
import Link from "next/link";
import { SettingsPermissionState } from "@/components/settings/permission-state";
import { Skeleton } from "@/components/ui/skeleton";
import { createClient } from "@/lib/supabase/server";
import { forwardingCodes, forwardingNumber } from "@/modules/settings/forwarding";
import { requireMembership } from "@/modules/tenancy/context";
import { canOpenSection } from "../../sections";

export const metadata = { title: "Call forwarding" };

const CODE = "rounded bg-muted px-1.5 py-0.5 font-mono text-sm";

async function ForwardingContent() {
  const { active } = await requireMembership();
  // The layout checks too; this page does not rely on it.
  if (!canOpenSection(active.role, "forwarding")) return <SettingsPermissionState />;

  const supabase = await createClient();
  const { data, error } = await supabase.from("phone_numbers").select("forwarding_did").eq("tenant_id", active.tenantId).order("created_at");
  if (error) {
    return (
      <div className="flex max-w-xl flex-col gap-2 rounded-lg border bg-card p-6" role="group" aria-label="Call forwarding">
        <h1 className="text-2xl font-semibold">Call forwarding</h1>
        <p className="text-sm text-muted-foreground">Your oiee number could not be loaded. Reload the page to try again.</p>
      </div>
    );
  }
  const number = forwardingNumber(data ?? []);
  const codes = number ? forwardingCodes(number.dial) : null;

  return (
    <TenantStamp id={active.tenantId}>
    <div className="flex max-w-2xl flex-col gap-6">
      <div className="flex flex-col gap-1">
        <h1 className="text-2xl font-semibold">Call forwarding</h1>
        <p className="text-sm text-muted-foreground">
          Send calls you cannot take to oiee: when your line is busy, or when nobody answers. Calls you answer yourself never reach oiee.
        </p>
      </div>

      <section aria-labelledby="fwd-number" className="flex flex-col gap-2 rounded-lg border bg-card p-4">
        <h2 id="fwd-number" className="text-base font-semibold">Your oiee number</h2>
        {number ? (
          <p className="text-2xl font-semibold" data-testid="oiee-number">{number.display}</p>
        ) : (
          <p className="text-sm" data-testid="oiee-number-missing">
            No oiee number is connected to your business yet. oiee staff connect it for you; nothing for you to do until then. Once it shows here, follow the steps below.
          </p>
        )}
      </section>

      <section aria-labelledby="fwd-steps" className="flex flex-col gap-3 rounded-lg border bg-card p-4">
        <h2 id="fwd-steps" className="text-base font-semibold">Turn forwarding on</h2>
        <p className="text-sm text-muted-foreground">
          Do this from the phone that rings when customers call your business. The codes below are typical for many US mobile carriers, but carriers differ: check with yours before you rely on them.
        </p>
        <ol className="flex list-decimal flex-col gap-3 pl-5 text-sm">
          <li>Open the phone app on your business phone and make sure you are on a normal call screen (the keypad).</li>
          <li>
            Busy: {codes ? <>dial <code className={CODE}>{codes.busy}</code> and press call. Wait for a confirmation tone or message.</> : "the code appears here once your oiee number is connected."}
          </li>
          <li>
            No answer: {codes ? <>dial <code className={CODE}>{codes.noAnswer}</code> and press call. Wait for the confirmation.</> : "the code appears here once your oiee number is connected."}
          </li>
          <li>
            Some carriers (Verizon, for example) use a different code: dial <code className={CODE}>*71</code> followed by the number to forward busy and unanswered calls. Many carriers also have a forwarding setting in their app or website. If a code is refused, ask your carrier for &ldquo;conditional call forwarding on busy and no answer&rdquo;.
          </li>
          <li>Landline or office phone system: ask your provider, or use its admin page, to forward on busy and no answer to the number above.</li>
        </ol>
      </section>

      <section aria-labelledby="fwd-test" className="flex flex-col gap-3 rounded-lg border bg-card p-4">
        <h2 id="fwd-test" className="text-base font-semibold">Test it</h2>
        <ol className="flex list-decimal flex-col gap-2 pl-5 text-sm">
          <li>From a different phone, call your business number while your business phone is busy on another call, or switched on but left unanswered.</li>
          <li>You should hear the oiee receptionist answer.</li>
          <li>
            Afterwards, the call appears under <Link href="/calls" className="underline underline-offset-2">Calls</Link>. If it does not, turn forwarding off (below) and tell us.
          </li>
        </ol>
      </section>

      <section aria-labelledby="fwd-off" className="flex flex-col gap-3 rounded-lg border bg-card p-4">
        <h2 id="fwd-off" className="text-base font-semibold">Turn forwarding off</h2>
        <p className="text-sm text-muted-foreground">Typical codes again; check with your carrier. You can switch forwarding off at any time.</p>
        <ul className="flex list-disc flex-col gap-2 pl-5 text-sm">
          <li>
            Busy: dial <code className={CODE}>##67#</code> and press call.
          </li>
          <li>
            No answer: dial <code className={CODE}>##61#</code> and press call.
          </li>
          <li>
            Everything at once: <code className={CODE}>##002#</code>. Verizon: <code className={CODE}>*73</code>.
          </li>
        </ul>
        <p className="text-sm">
          To stop the receptionist taking calls for a while without touching your phone settings, use{" "}
          <Link href="/settings/pause" className="underline underline-offset-2">Pause</Link>: you can pause now or schedule days ahead, and turn it back on from the same page.
        </p>
      </section>
    </div>
    </TenantStamp>
  );
}

export default function ForwardingPage() {
  return (
    <Suspense
      fallback={
        <div role="group" className="flex max-w-2xl flex-col gap-4" aria-busy="true" aria-label="Loading call forwarding">
          <Skeleton className="h-8 w-48" />
          <Skeleton className="h-24 w-full" />
          <Skeleton className="h-48 w-full" />
        </div>
      }
    >
      <ForwardingContent />
    </Suspense>
  );
}
