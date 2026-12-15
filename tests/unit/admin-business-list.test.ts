import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { BusinessList, type BusinessRow } from "@/components/admin/business-list";

const rows = (n: number): BusinessRow[] =>
  Array.from({ length: n }, (_, i) => ({
    id: `id-${i}`,
    name: `Roofing ${i}`,
    slug: `roofing-${i}`,
    status: "active",
    created: "Dec 15, 2026",
    activeMembers: 1,
    openInvitations: 0,
    answered7d: 2,
  }));
const html = (n: number) => renderToStaticMarkup(createElement(BusinessList, { rows: rows(n) }));

describe("BusinessList", () => {
  it("shows the table and no search field for 3 rows", () => {
    const out = html(3);
    expect(out).toContain('data-testid="admin-tenants"');
    expect(out).not.toContain("Search businesses");
    expect(out).not.toContain('aria-label="Status"');
  });
  it("shows the search field and four status buttons, All pressed, for 9 rows", () => {
    const out = html(9);
    expect(out).toContain("Search businesses");
    expect(out).toContain('placeholder="Search by name"');
    for (const label of ["All", "Setting up", "Active", "Suspended"]) expect(out).toContain(`>${label}</button>`);
    expect(out).toMatch(/aria-pressed="true"[^>]*>All</);
    expect(out.match(/aria-pressed="false"/g)).toHaveLength(3);
  });
});
