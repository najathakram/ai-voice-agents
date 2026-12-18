import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: () => {} }) }));

import { BillingView } from "@/components/billing/billing-view";
import type { BillingPageData } from "@/modules/billing/queries";
import type { BillingState } from "@/modules/billing/types";

const PLAN = { allowanceMinutes: 1000, monthlyCents: 29900, setupCents: 59900, overageCentsPerMinute: 0, overageMode: "off", cancelAfterRefund: false };

function data(state: BillingState): BillingPageData {
  return {
    state,
    plan: PLAN,
    periodEnd: null,
    graceEndsAt: null,
    connected: true,
    hasCustomer: state !== "none",
    canSubscribe: state === "none",
    usage: null,
    refund: null,
  } as unknown as BillingPageData;
}

const render = (state: BillingState, checkout: "success" | "canceled" | null = null) =>
  renderToStaticMarkup(createElement(BillingView, { data: data(state), timeZone: "UTC", checkout, supportContact: null }));

describe("Billing screen for a business that has not paid", () => {
  it("state none shows the agreement line, with both links, above Subscribe", () => {
    const html = render("none");
    const line = html.indexOf("By continuing you agree to the");
    expect(line).toBeGreaterThan(-1);
    expect(html).toContain("Terms");
    expect(html).toContain("Privacy Policy");
    expect(html.match(/<a [^>]*href="[^"]+"[^>]*>(Terms|Privacy Policy)<\/a>/g)?.length).toBe(2);
    expect(line).toBeLessThan(html.indexOf(">Subscribe<"));
  });

  it("checkout=success with state none hides Subscribe and shows the confirming notice", () => {
    const html = render("none", "success");
    expect(html).not.toContain(">Subscribe<");
    expect(html).toContain("We&#x27;re confirming your payment. This takes a few seconds.");
    expect(html).not.toContain("Your payment can take a minute");
  });

  it("checkout=canceled with state none still offers Subscribe", () => {
    const html = render("none", "canceled");
    expect(html).toContain(">Subscribe<");
    expect(html).toContain("Checkout was canceled");
  });

  it("'Next: go live' links to /setup for a business that is not paying: none, incomplete, lapsed", () => {
    for (const state of ["none", "incomplete", "lapsed"] as const) {
      const html = render(state);
      expect(html).toContain("Next: go live");
      expect(html).toContain('href="/setup"');
    }
  });

  it("no 'Next: go live' for a business that is paying, ending, in grace or paused, and no agreement line", () => {
    for (const state of ["active", "ending", "grace", "collection_paused", "trial"] as const) {
      const html = render(state);
      expect(html).not.toContain("Next: go live");
      expect(html).not.toContain("By continuing you agree");
    }
  });
});
