import type { ReactElement } from "react";
import { describe, expect, it, vi } from "vitest";

vi.mock("@/modules/tenancy/context", () => ({ requireMembership: async () => ({ active: { role: "owner", tenantId: "t-1", tenant: { timezone: "UTC" } } }) }));
vi.mock("@/modules/billing/queries", () => ({ loadBillingPage: async () => ({}) }));

type El = ReactElement<Record<string, unknown>>;

describe("/billing", () => {
  it("gives the billing view our contact address for refund questions", async () => {
    const { default: BillingPage } = await import("@/app/(app)/billing/page");
    const page = BillingPage({ searchParams: Promise.resolve({}) }) as El;
    const suspense = (page.props.children as El[])[1]!;
    const content = suspense.props.children as El;
    const stamp = (await (content.type as (p: unknown) => Promise<El>)(content.props)) as El;
    expect((stamp.props.children as El).props.supportContact).toBe("hello@oiee.io");
  }, 60_000);
});
