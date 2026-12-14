import { Suspense } from "react";
import { AdminFrame } from "@/components/admin/admin-frame";
import { ProviderCard } from "@/components/admin/provider-card";
import { Skeleton } from "@/components/ui/skeleton";
import { loadKeysPage } from "@/modules/platform/keys";
import { MANUAL_STEPS, type CheckLine } from "@/modules/platform/keys-model";
import { requirePlatformAdmin } from "@/modules/platform/context";

export const metadata = { title: "Provider keys" };

function Lines({ title, lines }: { title: string; lines: CheckLine[] }) {
  return (
    <div>
      <h3 className="text-sm font-semibold">{title}</h3>
      <ul className="mt-1 flex flex-col gap-1 text-sm">
        {lines.map((l) => (
          <li key={l.label}>
            <span className="font-medium">{l.label}</span>
            <span className="text-muted-foreground"> {l.state === "ok" ? "Done" : "To do"}: </span>
            {l.detail}
          </li>
        ))}
      </ul>
    </div>
  );
}

async function KeysContent() {
  await requirePlatformAdmin();
  const page = await loadKeysPage();
  return (
    <AdminFrame>
      <h1 className="text-2xl font-semibold">Provider keys</h1>
      <p className="mt-1 max-w-prose text-sm text-muted-foreground">
        Type each key here. It is encrypted before it is stored and is never shown again, only its last four characters. Every save and test is recorded.
      </p>
      {page === null ? (
        <p className="mt-6 text-sm text-muted-foreground" data-testid="keys-error">
          The keys could not be loaded. Reload the page to try again. If this keeps happening, check that every database migration has been applied.
        </p>
      ) : (
        <>
          <section aria-labelledby="go-live" className="mt-6 flex flex-col gap-5 rounded-lg border bg-card p-4 md:p-6" data-testid="keys-checklist">
            <h2 id="go-live" className="text-base font-semibold">
              Go-live checklist
            </h2>
            <Lines title="Providers" lines={page.checklist.providers} />
            <Lines title="Hosting (set in your host, never here)" lines={page.checklist.hosting} />
            <div>
              <h3 className="text-sm font-semibold">Read-only</h3>
              <ul className="mt-1 text-sm">
                {page.checklist.readOnly.map((r) => (
                  <li key={r.label}>
                    <span className="font-medium">{r.label}</span> {r.value}
                  </li>
                ))}
              </ul>
            </div>
            <div>
              <h3 className="text-sm font-semibold">Addresses to paste into each provider</h3>
              {page.checklist.urls === null ? (
                <p className="mt-1 text-sm text-muted-foreground">Set APP_BASE_URL in hosting first; every address is built from it.</p>
              ) : (
                <ul className="mt-1 flex flex-col gap-2 text-sm">
                  {page.checklist.urls.map((u) => (
                    <li key={u.label} className="min-w-0">
                      {u.label}
                      <code className="mt-0.5 block break-all rounded bg-muted px-2 py-1 text-xs">{u.url}</code>
                    </li>
                  ))}
                </ul>
              )}
            </div>
            <div>
              <h3 className="text-sm font-semibold">Manual steps</h3>
              <ul className="mt-1 flex list-disc flex-col gap-1 pl-5 text-sm">
                {MANUAL_STEPS.map((s) => (
                  <li key={s}>{s}</li>
                ))}
              </ul>
            </div>
          </section>
          <div className="mt-6 flex flex-col gap-6">
            {page.cards.map((c) => (
              <ProviderCard key={c.provider.id} provider={c.provider} states={c.states} tested={c.test} />
            ))}
          </div>
        </>
      )}
    </AdminFrame>
  );
}

export default function KeysPage() {
  return (
    <Suspense fallback={<Skeleton className="m-8 h-64" aria-busy="true" />}>
      <KeysContent />
    </Suspense>
  );
}
