import { describe, expect, it } from "vitest";
import { MOBILE_NAV_MAX, NAV_ITEMS, navFor } from "@/components/app-shell/nav";

describe("navigation by role", () => {
  it("Billing is listed for an owner and not for a manager or staff member", () => {
    expect(navFor("owner").map((i) => i.label)).toContain("Billing");
    expect(navFor("manager").map((i) => i.label)).not.toContain("Billing");
    expect(navFor("staff").map((i) => i.label)).not.toContain("Billing");
  });

  it("there is exactly one Billing entry, for owners only, pointing at /billing", () => {
    const billing = NAV_ITEMS.filter((i) => i.label === "Billing");
    expect(billing).toHaveLength(1);
    expect(billing[0]).toMatchObject({ href: "/billing", roles: ["owner"] });
  });

  it("Billing is not on the phone's bottom bar", () => {
    expect(NAV_ITEMS.filter((i) => i.mobile).map((i) => i.label)).not.toContain("Billing");
    expect(NAV_ITEMS.filter((i) => i.mobile).length).toBeLessThanOrEqual(5);
    // The bar holds the routes plus Alerts and More, five places at most.
    expect(MOBILE_NAV_MAX + 2).toBeLessThanOrEqual(5);
    expect(NAV_ITEMS.filter((i) => i.mobile).length).toBeLessThanOrEqual(MOBILE_NAV_MAX);
  });

  it("every entry without a role list is the same for every role", () => {
    // Settings (owner and manager) and Billing (owner) carry role lists; their own tests cover who sees them.
    const shared = (role: "owner" | "manager" | "staff") => navFor(role).filter((i) => !i.roles).map((i) => i.href);
    expect(shared("manager")).toEqual(shared("owner"));
    expect(shared("staff")).toEqual(shared("owner"));
    expect(shared("owner")).toEqual(["/", "/calls", "/appointments", "/customers"]);
  });

  it("each role sees exactly its entries", () => {
    expect(navFor("owner").map((i) => i.href)).toEqual(["/", "/calls", "/appointments", "/customers", "/settings", "/billing", "/setup"]);
    expect(navFor("manager").map((i) => i.href)).toEqual(["/", "/calls", "/appointments", "/customers", "/settings"]);
    expect(navFor("staff").map((i) => i.href)).toEqual(["/", "/calls", "/appointments", "/customers"]);
  });

  it("Setup is listed for an owner only and is not on the phone bar", () => {
    expect(navFor("owner").map((i) => i.href)).toContain("/setup");
    expect(navFor("manager").map((i) => i.href)).not.toContain("/setup");
    expect(NAV_ITEMS.find((i) => i.href === "/setup")?.mobile).toBe(false);
  });

  it("the phone bar shows Today, Calls and Customers; Appointments is in More", () => {
    expect(NAV_ITEMS.filter((i) => i.mobile).map((i) => i.href)).toEqual(["/", "/calls", "/customers"]);
  });
});
