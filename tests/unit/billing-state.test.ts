import { describe, expect, it } from "vitest";
import {
  countsAsPaying,
  currentSubscription,
  deriveBillingState,
  isStaleSubscriptionUpdate,
  type BillingStateInput,
} from "@/modules/billing/state";
import type { BillingState } from "@/modules/billing/types";

const NOW = Date.parse("2026-12-20T00:00:00.000Z");
const DAY = 86_400_000;
const GRACE_DAYS = 7;

function sub(over: Partial<BillingStateInput> = {}): BillingStateInput {
  return { status: "active", pauseCollection: false, cancelAtPeriodEnd: false, pastDueSince: null, ...over };
}
const derive = (s: BillingStateInput | null) => deriveBillingState(s, { graceDays: GRACE_DAYS, now: NOW });

describe("deriveBillingState", () => {
  const table: Array<[string, BillingStateInput | null, BillingState]> = [
    ["no subscription", null, "none"],
    ["active", sub(), "active"],
    ["past_due inside the grace days", sub({ status: "past_due", pastDueSince: new Date(NOW - 3 * DAY) }), "grace"],
    ["past_due with no recorded start", sub({ status: "past_due" }), "grace"],
    ["past_due after the grace days", sub({ status: "past_due", pastDueSince: new Date(NOW - 8 * DAY) }), "lapsed"],
    ["pause_collection on an active subscription", sub({ pauseCollection: true }), "collection_paused"],
    ["Stripe status paused", sub({ status: "paused" }), "collection_paused"],
    ["cancel_at_period_end", sub({ cancelAtPeriodEnd: true }), "ending"],
    ["pause beats cancel_at_period_end", sub({ pauseCollection: true, cancelAtPeriodEnd: true }), "collection_paused"],
    ["incomplete", sub({ status: "incomplete" }), "incomplete"],
    ["trialing", sub({ status: "trialing" }), "trial"],
    ["unpaid", sub({ status: "unpaid" }), "lapsed"],
    ["canceled", sub({ status: "canceled" }), "lapsed"],
    ["incomplete_expired", sub({ status: "incomplete_expired" }), "none"],
    ["a status this code does not know", sub({ status: "future_status" }), "none"],
  ];
  it.each(table)("%s -> %s", (_name, input, expected) => {
    expect(derive(input)).toBe(expected);
  });

  it("grace ends exactly at pastDueSince plus the grace days", () => {
    const since = new Date(NOW - GRACE_DAYS * DAY);
    expect(derive(sub({ status: "past_due", pastDueSince: since }))).toBe("lapsed");
    expect(derive(sub({ status: "past_due", pastDueSince: new Date(since.getTime() + 1) }))).toBe("grace");
  });

  it("cancel at period end then reactivate is active again (nothing stored, nothing to undo)", () => {
    expect(derive(sub({ cancelAtPeriodEnd: true }))).toBe("ending");
    expect(derive(sub({ cancelAtPeriodEnd: false }))).toBe("active");
  });
});

describe("countsAsPaying", () => {
  it("counts only active and ending", () => {
    const states: BillingState[] = ["none", "incomplete", "trial", "active", "collection_paused", "ending", "grace", "lapsed"];
    expect(states.filter(countsAsPaying)).toEqual(["active", "ending"]);
  });
  it("never counts incomplete, trialing or a paused collection as paying", () => {
    for (const s of [sub({ status: "incomplete" }), sub({ status: "trialing" }), sub({ pauseCollection: true })]) {
      expect(countsAsPaying(derive(s))).toBe(false);
    }
  });
});

describe("currentSubscription", () => {
  it("prefers a live subscription over a newer finished one", () => {
    const rows = [
      { status: "canceled", created_at: "2026-12-10T00:00:00Z" },
      { status: "active", created_at: "2026-11-01T00:00:00Z" },
    ];
    expect(currentSubscription(rows)?.status).toBe("active");
  });
  it("falls back to the newest finished one, and to null for none", () => {
    const rows = [
      { status: "canceled", created_at: "2026-10-01T00:00:00Z" },
      { status: "incomplete_expired", created_at: "2026-12-01T00:00:00Z" },
    ];
    expect(currentSubscription(rows)?.status).toBe("incomplete_expired");
    expect(currentSubscription([])).toBeNull();
  });
});

describe("isStaleSubscriptionUpdate (compare-and-set key)", () => {
  it("an older stripe_updated_at never overwrites a newer one", () => {
    expect(isStaleSubscriptionUpdate("2026-12-11T10:00:05Z", "2026-12-11T10:00:00Z")).toBe(true);
  });
  it("an equal key applies, as the SQL does", () => {
    expect(isStaleSubscriptionUpdate("2026-12-11T10:00:00Z", "2026-12-11T10:00:00Z")).toBe(false);
  });
  it("a newer key applies", () => {
    expect(isStaleSubscriptionUpdate("2026-12-11T10:00:00Z", "2026-12-11T10:00:01Z")).toBe(false);
  });
});
