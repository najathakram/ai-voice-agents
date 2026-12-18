import { describe, expect, it } from "vitest";
import {
  ACTIVE_TENANT_COOKIE,
  activeTenantCookie,
  chooseActiveMembership,
  pickSwitchTarget,
  roleAllows,
  shellIsStale,
  switchableMemberships,
  type MembershipRow,
} from "@/modules/tenancy/model";

const row = (id: string, name: string, status: MembershipRow["tenant"]["status"] = "active"): MembershipRow => ({
  tenantId: id,
  role: "owner",
  tenant: { id, slug: name.toLowerCase(), name, timezone: "America/New_York", status },
});

describe("chooseActiveMembership", () => {
  const rows = [row("t-b", "Bravo"), row("t-a", "Alpha"), row("t-s", "Suspended", "suspended")];

  it("honours a preference that matches a membership", () => {
    expect(chooseActiveMembership(rows, "t-b")?.tenantId).toBe("t-b");
  });
  it("ignores a forged tenant id and falls back deterministically", () => {
    expect(chooseActiveMembership(rows, "someone-elses-tenant")?.tenantId).toBe("t-a");
  });
  it("never selects a suspended tenant even when preferred", () => {
    expect(chooseActiveMembership(rows, "t-s")?.tenantId).toBe("t-a");
  });
  it("returns null without usable memberships", () => {
    expect(chooseActiveMembership([row("t-s", "S", "suspended")], null)).toBeNull();
    expect(chooseActiveMembership([], "t-a")).toBeNull();
  });
});

describe("roleAllows", () => {
  it("checks membership of the allowed set", () => {
    expect(roleAllows("staff", ["owner", "manager"])).toBe(false);
    expect(roleAllows("manager", ["owner", "manager"])).toBe(true);
  });
});

describe("switching the active tenant (S6 B1)", () => {
  // Zulu was chosen first; the person then joins Alpha, which sorts first by name.
  const rows = [row("t-z", "Zulu"), row("t-a", "Alpha"), row("t-s", "Suspended", "suspended")];

  it("joining a second tenant keeps the chosen active tenant", () => {
    const target = pickSwitchTarget(rows, "t-z");
    expect(target?.tenantId).toBe("t-z");
    const cookie = activeTenantCookie(target!.tenantId);
    expect(cookie.name).toBe(ACTIVE_TENANT_COOKIE);
    // With the cookie written, the second membership no longer wins by name (model.ts picked Alpha before).
    expect(chooseActiveMembership(rows, cookie.value)?.tenantId).toBe("t-z");
    expect(chooseActiveMembership(rows, null)?.tenantId).toBe("t-a");
  });

  it("refuses a tenant that is not one of the person's memberships, and a suspended one", () => {
    expect(pickSwitchTarget(rows, "someone-elses-tenant")).toBeNull();
    expect(pickSwitchTarget(rows, "t-s")).toBeNull();
    expect(pickSwitchTarget([], "t-a")).toBeNull();
  });

  it("writes the cookie not readable by scripts, HTTPS only, and not sent cross-site", () => {
    const { options } = activeTenantCookie("t-a");
    expect(options).toMatchObject({ httpOnly: true, secure: true, sameSite: "lax", path: "/" });
    expect(options.maxAge).toBeGreaterThan(0);
  });

  it("lists only tenants that can be entered, by name, so one membership shows no switcher", () => {
    expect(switchableMemberships(rows).map((r) => r.tenantId)).toEqual(["t-a", "t-z"]);
    expect(switchableMemberships([row("t-a", "Alpha"), row("t-s", "S", "suspended")])).toHaveLength(1);
  });
});

describe("shellIsStale (Q95 B1: the header and the page must be for the same business)", () => {
  it("the same business is not stale", () => expect(shellIsStale("t-a", "t-a")).toBe(false));
  it("a page for another business than the header is stale", () => expect(shellIsStale("t-a", "t-b")).toBe(true));
  it("a page with no business of its own under a header is stale", () => expect(shellIsStale("t-a", "")).toBe(true));
  it("no header business means nothing to compare (the server still refuses every write)", () => {
    expect(shellIsStale("", "t-b")).toBe(false);
    expect(shellIsStale("", "")).toBe(false);
  });
});
