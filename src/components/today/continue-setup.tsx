import Link from "next/link";
import type { MemberRole, TenantStatus } from "@/modules/tenancy/model";

/** One line on Today for the owner of a business that is still being set up. Everyone else sees nothing. */
export function ContinueSetup({ role, status }: { role: MemberRole; status: TenantStatus }) {
  if (role !== "owner" || status !== "onboarding") return null;
  return (
    <Link
      href="/setup"
      className="inline-flex min-h-11 items-center self-start text-sm font-medium text-primary underline underline-offset-4 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
    >
      Continue setting up oiee
    </Link>
  );
}
