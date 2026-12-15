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
    version: 1,
    ...over,
  };
}

function detail(leads: LeadRow[]): CustomerDetail {
  return {
    contact: { id: "c1", name: "Sam Lee", phoneE164: "+15550100001", email: null, address: null, mergedIntoId: null, lastActivityAt: "2026-12-01T00:00:00Z", createdAt: "2026-11-01T00:00:00Z", version: 1 },
    leads,
    history: [],
    calls: [],
    members: [],
    authorship: [],
    visitStarts: {},
    otherPhones: [],
    mergedStates: {},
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

describe("who wrote the job text (A4)", () => {
  const member = { userId: "u9", displayName: "Maria" };
  const withEdits = (l: LeadRow, authorship: CustomerDetail["authorship"], members = [member]) =>
    buildDetail({ ...detail([l]), authorship, members }, opts).current!.source;
  const fromCall = lead("j1", { sourceCallId: "call1", scope: "Fix the roof" });
  const typed = lead("j2", { sourceCallId: null, scope: "Paint the fence" });

  it("says the caller said it only for text from a call that nobody edited", () => {
    expect(withEdits(fromCall, [{ leadId: "j1", kind: "job_created", actorUserId: null, fields: [], at: "2026-12-01T12:00:00Z" }])).toBe("Written as the caller said it.");
  });
  it("a person's edit of call text says who edited it, never the caller", () => {
    expect(withEdits(fromCall, [{ leadId: "j1", kind: "details_changed", actorUserId: "u9", fields: ["scope"], at: "2026-12-02T12:00:00Z" }])).toBe("Edited by Maria.");
  });
  it("text typed by staff says who wrote it", () => {
    expect(withEdits(typed, [{ leadId: "j2", kind: "job_created", actorUserId: "u9", fields: [], at: "2026-12-01T12:00:00Z" }])).toBe("Written by Maria.");
  });
  it("shows no source line when the record does not know who", () => {
    expect(withEdits(typed, [{ leadId: "j2", kind: "job_created", actorUserId: "gone", fields: [], at: "2026-12-01T12:00:00Z" }])).toBeNull();
    expect(withEdits(fromCall, [{ leadId: "j1", kind: "details_changed", actorUserId: "gone", fields: ["scope"], at: "2026-12-02T12:00:00Z" }])).toBeNull();
    expect(withEdits(typed, [])).toBeNull();
  });
  it("an edit of another job or of other fields does not count", () => {
    expect(withEdits(fromCall, [{ leadId: "other", kind: "details_changed", actorUserId: "u9", fields: ["scope"], at: "2026-12-02T12:00:00Z" }])).toBe("Written as the caller said it.");
  });
});

describe("a merge can be undone later from the history (A6)", () => {
  const keep = "c1";
  const mergedEvent = (id: string, from: string) => ({ id, kind: "merged" as const, leadId: null, body: null, meta: { from_id: from, into_id: keep }, actorUserId: "u1", editedAt: null, createdAt: "2026-12-05T12:00:00Z" });
  const build = (over: Partial<CustomerDetail>, role: "owner" | "staff" = "owner") =>
    buildDetail({ ...detail([]), ...over }, { ...opts, viewerRole: role, canMerge: role === "owner", contactLabels: { d1: "Dee Dup" } });

  it("offers Undo merge on the merge line of a customer who is still merged into this one", () => {
    const vm = build({ history: [mergedEvent("e1", "d1")], mergedStates: { d1: keep } });
    expect(vm.history[0]!.undoMerge).toEqual({ fromId: "d1", label: "Dee Dup" });
  });
  it("is not offered to staff", () => {
    expect(build({ history: [mergedEvent("e1", "d1")], mergedStates: { d1: keep } }, "staff").history[0]!.undoMerge).toBeNull();
  });
  it("says Undone once the customer is separate, and offers nothing", () => {
    const vm = build({ history: [mergedEvent("e1", "d1")], mergedStates: { d1: null } });
    expect(vm.history[0]).toMatchObject({ undoMerge: null, mergeUndone: true });
  });
  it("only the newest merge line of a customer has the button", () => {
    const vm = build({ history: [mergedEvent("e2", "d1"), mergedEvent("e1", "d1")], mergedStates: { d1: keep } });
    expect(vm.history.map((h) => h.undoMerge !== null)).toEqual([true, false]);
  });
  it("C4: says undone, with no button, when the customer was merged into a different one afterwards", () => {
    const vm = build({ history: [mergedEvent("e1", "d1")], mergedStates: { d1: "c9" } });
    expect(vm.history[0]).toMatchObject({ undoMerge: null, mergeUndone: true });
  });
  it("C4: an older merge line of a customer who is merged into this one again says undone; only the newest has the button", () => {
    const vm = build({ history: [mergedEvent("e2", "d1"), mergedEvent("e1", "d1")], mergedStates: { d1: keep } });
    expect(vm.history.map((h) => [h.undoMerge !== null, h.mergeUndone])).toEqual([[true, false], [false, true]]);
  });
  it("shows every number, the customer's own first", () => {
    const vm = build({ otherPhones: ["+15550100009"] });
    expect(vm.phones).toEqual([
      { e164: "+15550100001", display: expect.any(String), primary: true },
      { e164: "+15550100009", display: expect.any(String), primary: false },
    ]);
  });
});

describe("delete on request is offered to owners only (P55)", () => {
  it.each([["owner", true], ["manager", false], ["staff", false]] as const)("%s: canDelete %s", (role, expected) => {
    expect(buildDetail(detail([]), { ...opts, viewerRole: role }).canDelete).toBe(expected);
  });
});
