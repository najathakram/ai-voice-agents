import { describe, expect, it } from "vitest";
import { NAV_ITEMS, navItemsFor } from "@/components/app-shell/nav";

describe("navigation by role", () => {
  it("Billing is listed for an owner and not for a manager or staff member", () => {
    expect(navItemsFor("owner").map((i) => i.label)).toContain("Billing");
    expect(navItemsFor("manager").map((i) => i.label)).not.toContain("Billing");
    expect(navItemsFor("staff").map((i) => i.label)).not.toContain("Billing");
  });

  it("there is exactly one Billing entry, flagged owner only, pointing at /billing", () => {
    const billing = NAV_ITEMS.filter((i) => i.label === "Billing");
    expect(billing).toHaveLength(1);
    expect(billing[0]).toMatchObject({ href: "/billing", ownerOnly: true });
  });

  it("Billing is not on the phone's bottom bar", () => {
    expect(NAV_ITEMS.filter((i) => i.mobile).map((i) => i.label)).not.toContain("Billing");
    expect(NAV_ITEMS.filter((i) => i.mobile).length).toBeLessThanOrEqual(5);
  });

  it("every other entry is the same for every role", () => {
    const shared = (role: "owner" | "manager" | "staff") => navItemsFor(role).filter((i) => i.label !== "Billing").map((i) => i.href);
    expect(shared("manager")).toEqual(shared("owner"));
    expect(shared("staff")).toEqual(shared("owner"));
    expect(shared("owner")).toEqual(["/", "/calls", "/appointments", "/customers"]);
  });
});
