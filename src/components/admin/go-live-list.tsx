import Link from "next/link";
import { Circle, CircleCheck } from "lucide-react";
import type { GoLiveStep } from "@/modules/platform/model";

/** What is left before a business that is setting up can go live. An open step links to where it is done on this page, when it is done here. */
export function GoLiveList({ steps }: { steps: GoLiveStep[] }) {
  const allDone = steps.every((s) => s.done);
  return (
    <section aria-labelledby="go-live" data-testid="admin-go-live" className="mt-6 max-w-xl rounded-lg border bg-card p-4">
      <h2 id="go-live" className="text-base font-semibold">
        Before going live
      </h2>
      <ol className="mt-3 flex flex-col gap-3">
        {steps.map((s) => {
          const Icon = s.done ? CircleCheck : Circle;
          return (
            <li key={s.key} className="flex items-start gap-3">
              <Icon aria-hidden="true" className={s.done ? "mt-0.5 size-5 shrink-0 text-success" : "mt-0.5 size-5 shrink-0 text-muted-foreground"} />
              <div className="min-w-0">
                <span className="font-medium">
                  {s.done || !s.href ? (
                    s.label
                  ) : (
                    <Link href={s.href} className="underline underline-offset-4">
                      {s.label}
                    </Link>
                  )}
                  <span className="sr-only">{s.done ? " Done." : " To do."}</span>
                </span>
                <p className="text-sm text-muted-foreground">{s.detail}</p>
              </div>
            </li>
          );
        })}
      </ol>
      {allDone ? (
        <p className="mt-3 text-sm">All three are done. Make a test call, then activate.</p>
      ) : (
        <p className="mt-3 text-sm text-muted-foreground">You can activate before these are done, but callers may not be answered.</p>
      )}
    </section>
  );
}
