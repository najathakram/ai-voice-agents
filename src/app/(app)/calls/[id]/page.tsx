import { TenantStamp } from "@/components/app-shell/tenant-stamp";
import Link from "next/link";
import { notFound } from "next/navigation";
import { Suspense } from "react";
import { ArrowLeft } from "lucide-react";
import { Skeleton } from "@/components/ui/skeleton";
import { CallDetailView } from "@/components/calls/call-detail-view";
import { CallNoticeHost } from "@/components/calls/notice-host";
import { feedbackForCalls } from "@/modules/calls/feedback-queries";
import { getCall } from "@/modules/calls/queries";
import { requireMembership } from "@/modules/tenancy/context";

export const metadata = { title: "Call detail" };

async function Detail({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const ctx = await requireMembership();
  const call = await getCall(ctx.active.tenantId, id);
  if (!call) notFound();
  const feedback = (await feedbackForCalls(ctx.active.tenantId, [call.id])).get(call.id);

  return (
    <TenantStamp id={ctx.active.tenantId}>
    <CallNoticeHost>
    <div className="flex flex-col gap-3">
      <Link href="/calls" className="inline-flex min-h-11 w-fit items-center gap-1.5 text-sm text-muted-foreground hover:text-foreground focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring">
        <ArrowLeft className="size-4" aria-hidden="true" /> All calls
      </Link>
      <CallDetailView call={call} timeZone={ctx.active.tenant.timezone} headingLevel="h1" feedback={feedback} />
    </div>
    </CallNoticeHost>
    </TenantStamp>
  );
}

export default function CallDetailPage({ params }: { params: Promise<{ id: string }> }) {
  return (
    <Suspense fallback={<div className="flex flex-col gap-4" aria-busy="true" aria-label="Loading call"><Skeleton className="h-10 w-64" /><Skeleton className="h-64 w-full" /></div>}>
      <Detail params={params} />
    </Suspense>
  );
}
