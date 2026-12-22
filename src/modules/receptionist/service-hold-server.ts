import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import { createPhonicClient } from "@/integrations/phonic/client";
import type { BillingNotifier } from "@/modules/billing/notifier";
import { publishDeps } from "./publish-server";
import { publishRelease } from "./releases";
import { createServiceHoldStore, runServiceHold, type ServiceHoldSummary } from "./service-hold";

/** Q104: the billing job's wiring of the hold step: the real database, Phonic and the publish code. */
export function serviceHoldStep(db: SupabaseClient): (notifier: BillingNotifier, now: Date) => Promise<ServiceHoldSummary> {
  return (notifier, now) =>
    runServiceHold({
      store: createServiceHoldStore(db, now),
      phonic: createPhonicClient({ timeoutMs: 8000 }),
      lease: db,
      async republish(tenantId, releaseId) {
        const deps = await publishDeps();
        return deps ? publishRelease(deps, tenantId, releaseId, null, "restore") : { ok: false, reason: "not_configured" };
      },
      notifier,
      now: () => new Date(),
    });
}
