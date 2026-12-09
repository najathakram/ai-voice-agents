import { describe, expect, it } from "vitest";
import { chooseActiveMembership, roleAllows, type MembershipRow } from "@/modules/tenancy/model";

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
