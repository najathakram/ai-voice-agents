import { describe, expect, it } from "vitest";
import { buildDetail, buildRows } from "@/components/customers/build";
import { customersHref } from "@/components/customers/href";
import type { CustomerDetail, CustomerListItem, LeadRow } from "@/modules/customers/types";

const TODAY = "2026-12-09";
const TZ = "America/New_York";

function item(over: Partial<CustomerListItem["current"] & object> | null): CustomerListItem {
  return {
    id: "c1",
    name: "Sam Lee",
    phoneE164: "+15550100001",
    email: null,
    address: null,
    lastActivityAt: "2026-12-01T00:00:00Z",
    current: over === null ? null : { id: "j1", stage: "new", nextStep: null, nextStepDue: null, assignedUserId: null, ...over },
  };
}

describe("a row that needs you says why", () => {
  const why = (over: Partial<CustomerListItem["current"] & object>) => buildRows([item(over)], [], TODAY, { filter: "needs", q: "" })[0]!;
  it("no next step yet", () => expect(why({ stage: "new", nextStep: null })).toMatchObject({ needs: true, needsWhy: "No next step yet" }));
  it("overdue since a date", () => expect(why({ stage: "contacted", nextStep: "Call", nextStepDue: "2026-12-04" })).toMatchObject({ needs: true, needsWhy: "Overdue since Dec 4" }));
  it("due today", () => expect(why({ stage: "contacted", nextStep: "Call", nextStepDue: TODAY })).toMatchObject({ needs: true, needsWhy: "Due today" }));
  it("nothing to say when the customer does not need you", () => {
    expect(why({ stage: "contacted", nextStep: "Call", nextStepDue: "2026-12-20" })).toMatchObject({ needs: false, needsWhy: null });
    expect(why({ stage: "won", nextStep: null })).toMatchObject({ needs: false, needsWhy: null });
  });
});

function lead(id: string, over: Partial<LeadRow>): LeadRow {
  return {
    id,
    contactId: "c1",
    sourceCallId: null,
    stage: "new",
    nextStep: null,
    nextStepDue: null,
    scope: null,
    siteAddress: null,
    timeline: null,
    budgetNote: null,
    assignedUserId: null,
    closedAt: null,
    createdAt: "2026-12-01T12:00:00Z",
    ...over,
  };
}

function detail(leads: LeadRow[]): CustomerDetail {
  return {
    contact: { id: "c1", name: "Sam Lee", phoneE164: "+15550100001", email: null, address: null, mergedIntoId: null, lastActivityAt: "2026-12-01T00:00:00Z", createdAt: "2026-11-01T00:00:00Z" },
    leads,
    history: [],
    calls: [],
    members: [],
  };
}

const opts = { timeZone: TZ, today: TODAY, viewerId: "u1", viewerRole: "owner" as const, canMerge: true, contactLabels: {} };

describe("more than one open job", () => {
  const newer = lead("new1", { scope: "Paint the fence", createdAt: "2026-12-05T12:00:00Z", nextStep: "Call", nextStepDue: "2099-01-01", stage: "contacted" });
  const older = lead("old1", { scope: null, createdAt: "2026-11-05T12:00:00Z", nextStep: "Chase", nextStepDue: "2026-11-30", stage: "quoted" });
  const closed = lead("won1", { scope: "Old gutter job", createdAt: "2026-10-05T12:00:00Z", stage: "won" });

  it("shows the job that most needs attention, even when it is the older one", () => {
    const vm = buildDetail(detail([newer, older, closed]), opts);
    expect(vm.current?.id).toBe("old1");
  });

  it("lists every open job for the switcher, newest first, labelled by its work or its start date", () => {
    const vm = buildDetail(detail([newer, older, closed]), opts);
    expect(vm.openJobs.map((j) => j.id)).toEqual(["new1", "old1"]);
    expect(vm.openJobs[0]!.label).toBe("Paint the fence");
    expect(vm.openJobs[1]!.label).toMatch(/^Job started .+/);
  });

  it("Older jobs lists closed jobs only", () => {
    const vm = buildDetail(detail([newer, older, closed]), opts);
    expect(vm.older.map((j) => j.id)).toEqual(["won1"]);
  });

  it("the job named in the URL wins when it is open", () => {
    const vm = buildDetail(detail([newer, older, closed]), { ...opts, jobId: "new1" });
    expect(vm.current?.id).toBe("new1");
    expect(vm.older.map((j) => j.id)).toEqual(["won1"]);
  });

  it("a job in the URL that is closed, or not this customer's, is ignored", () => {
    expect(buildDetail(detail([newer, older, closed]), { ...opts, jobId: "won1" }).current?.id).toBe("old1");
    expect(buildDetail(detail([newer, older, closed]), { ...opts, jobId: "nope" }).current?.id).toBe("old1");
  });

  it("with one open job there is nothing to switch between", () => {
    const vm = buildDetail(detail([newer, closed]), opts);
    expect(vm.openJobs).toHaveLength(1);
    expect(vm.current?.id).toBe("new1");
  });

  it("with every job closed, the newest is shown and the rest are older", () => {
    const vm = buildDetail(detail([closed, lead("lost1", { stage: "lost", createdAt: "2026-12-02T12:00:00Z" })]), opts);
    expect(vm.openJobs).toEqual([]);
    expect(vm.current?.id).toBe("lost1");
    expect(vm.older.map((j) => j.id)).toEqual(["won1"]);
  });
});

describe("the job in the URL", () => {
  it("goes with a customer and nothing else", () => {
    expect(customersHref({ c: "abc", j: "def" })).toBe("/customers?c=abc&j=def");
    expect(customersHref({ j: "def" })).toBe("/customers");
    expect(customersHref({ filter: "all", q: "sam", c: "abc", j: "def" })).toBe("/customers?filter=all&q=sam&c=abc&j=def");
  });
});
