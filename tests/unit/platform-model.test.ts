import { describe, expect, it } from "vitest";
import {
  ACTIVATE,
  NOT_SET_UP,
  adminAccess,
  createdDateLabel,
  createdLabel,
  explainInviteRefusal,
  filterTenants,
  goLiveSteps,
  normalizeOwnerEmail,
  parseAccess,
  parseCreateAnswer,
  parseFirstOwnerAnswer,
  parseRevokeAnswer,
  parseStatusAnswer,
  parseTenant,
  parseTenantList,
  platformMessage,
  sessionActiveFrom,
  slugify,
  statusChange,
  type PlatformFailCode,
} from "@/modules/platform/model";
import { totpCode } from "../support/platform";

const ROW = {
  id: "11111111-1111-4111-8111-1111111111a1",
  name: "Alpha Roofing (synthetic)",
  slug: "alpha-roofing",
  timezone: "America/Chicago",
  status: "active",
  created_at: "2026-12-01T15:00:00Z",
  active_members: 3,
  active_owners: 1,
  open_invitations: 2,
  answered_7d: 14,
};

describe("adminAccess: where a signed-in person stands for /admin", () => {
  it("shows nothing to someone with no admin row, whatever else is true", () => {
    expect(adminAccess({ adminRow: false, active: true, hasVerifiedTotp: true })).toBe("not_admin");
  });
  it("lets an active admin in", () => {
    expect(adminAccess({ adminRow: true, active: true, hasVerifiedTotp: true })).toBe("ok");
  });
  it("sends an admin with a factor but no fresh code to the code check", () => {
    expect(adminAccess({ adminRow: true, active: false, hasVerifiedTotp: true })).toBe("needs_code");
  });
  it("tells an admin row with no factor that access is not set up", () => {
    expect(adminAccess({ adminRow: true, active: false, hasVerifiedTotp: false })).toBe("no_factor");
    expect(NOT_SET_UP).toBe("Admin access is not set up yet. Ask the platform owner to finish your setup.");
  });
});

describe("answers of the platform functions", () => {
  it("parses the guard answer and fails closed on anything else", () => {
    expect(parseAccess({ admin_row: true, active: false })).toEqual({ adminRow: true, active: false });
    expect(parseAccess({ error: "not_found" })).toBeNull();
    expect(parseAccess(null)).toBeNull();
  });
  it("parses the tenant list and one tenant, and returns null for not_found", () => {
    expect(parseTenantList({ ok: true, tenants: [ROW] })?.[0]).toMatchObject({ slug: "alpha-roofing", activeMembers: 3, openInvitations: 2, answered7d: 14, status: "active" });
    expect(parseTenantList({ error: "not_found" })).toBeNull();
    expect(parseTenantList({ ok: true, tenants: [{ ...ROW, status: "gone" }] })).toBeNull();
    expect(parseTenant({ ok: true, tenant: ROW })?.name).toBe("Alpha Roofing (synthetic)");
    expect(parseTenant({ error: "not_found" })).toBeNull();
  });
  it("carries the open first owner invitations of one business, and none in the list", () => {
    const inv = { id: "99999999-9999-4999-8999-999999999991", email: "first@synthetic.test" };
    expect(parseTenant({ ok: true, tenant: { ...ROW, active_owners: 0, first_owner_invitations: [inv] } })?.firstOwnerInvitations).toEqual([inv]);
    expect(parseTenant({ ok: true, tenant: ROW })?.firstOwnerInvitations).toEqual([]);
    expect(parseTenantList({ ok: true, tenants: [ROW] })?.[0]?.firstOwnerInvitations).toEqual([]);
    expect(parseTenant({ ok: true, tenant: { ...ROW, first_owner_invitations: [{ id: "x", email: "a@b.co" }] } })).toBeNull();
  });
  it("reads the withdraw answer: done, refused (not_found) or failed for anything else", () => {
    expect(parseRevokeAnswer({ ok: true })).toBe("done");
    expect(parseRevokeAnswer({ error: "not_found" })).toBe("refused");
    expect(parseRevokeAnswer({ error: "invalid" })).toBe("failed");
    expect(parseRevokeAnswer(null)).toBe("failed");
  });
  it("maps create answers to a code the screen can show", () => {
    expect(parseCreateAnswer({ ok: true, tenant_id: ROW.id })).toEqual({ ok: true, tenantId: ROW.id });
    expect(parseCreateAnswer({ error: "not_found" })).toEqual({ ok: false, code: "forbidden" });
    expect(parseCreateAnswer({ error: "slug_taken" })).toEqual({ ok: false, code: "slug_taken" });
    expect(parseCreateAnswer({ error: "invalid", field: "slug" })).toEqual({ ok: false, code: "invalid_slug" });
    expect(parseCreateAnswer({ error: "invalid", field: "timezone" })).toEqual({ ok: false, code: "invalid_timezone" });
    expect(parseCreateAnswer({ error: "invalid", field: "name" })).toEqual({ ok: false, code: "invalid_name" });
    expect(parseCreateAnswer("nope")).toEqual({ ok: false, code: "failed" });
  });
  it("maps status answers, including stale and not_found", () => {
    expect(parseStatusAnswer({ ok: true, status: "suspended", previous_status: "active" })).toEqual({ ok: true, status: "suspended", previousStatus: "active" });
    expect(parseStatusAnswer({ error: "stale", status: "suspended" })).toEqual({ ok: false, code: "stale" });
    expect(parseStatusAnswer({ error: "not_found" })).toEqual({ ok: false, code: "forbidden" });
    expect(parseStatusAnswer({ error: "invalid" })).toEqual({ ok: false, code: "invalid" });
    expect(parseStatusAnswer(undefined)).toEqual({ ok: false, code: "failed" });
  });
  it("maps the first owner invitation answers", () => {
    expect(parseFirstOwnerAnswer({ ok: true, invitation_id: ROW.id, expires_at: "x" })).toEqual({ ok: true, invitationId: ROW.id });
    expect(parseFirstOwnerAnswer({ error: "not_found" })).toEqual({ ok: false, code: "forbidden" });
    expect(parseFirstOwnerAnswer({ error: "invalid", field: "email" })).toEqual({ ok: false, code: "invalid_email" });
    // An open invitation from an earlier try is handed back so the caller can send it again.
    expect(parseFirstOwnerAnswer({ error: "already_invited", invitation_id: ROW.id })).toEqual({ ok: false, code: "already_invited", invitationId: ROW.id });
    expect(parseFirstOwnerAnswer({ error: "already_invited" })).toEqual({ ok: false, code: "invalid" });
    expect(parseFirstOwnerAnswer({ error: "already_member" })).toEqual({ ok: false, code: "invalid" });
  });
});

describe("form helpers", () => {
  it("suggests a short name from the business name", () => {
    expect(slugify("Alpha Roofing & Sons")).toBe("alpha-roofing-sons");
    expect(slugify("  Café Ñandú  ")).toBe("cafe-nandu");
    expect(slugify("A".repeat(80)).length).toBeLessThanOrEqual(48);
    expect(slugify("!!!")).toBe("");
  });
  it("normalises the owner address and rejects junk", () => {
    expect(normalizeOwnerEmail("  Owner@Synthetic.TEST ")).toBe("owner@synthetic.test");
    expect(normalizeOwnerEmail("not an address")).toBeNull();
    expect(normalizeOwnerEmail(42)).toBeNull();
    expect(normalizeOwnerEmail(`${"a".repeat(250)}@x.co`)).toBeNull();
  });
  it("offers Suspend for a live business and Resume for a suspended one", () => {
    expect(statusChange("active")?.verb).toBe("Suspend");
    expect(statusChange("onboarding")?.to).toBe("suspended");
    expect(statusChange("suspended")).toMatchObject({ verb: "Resume", to: "active" });
  });
  it("offers Activate only as a move to active", () => {
    expect(ACTIVATE).toMatchObject({ verb: "Activate", to: "active" });
  });
  it("reads the session state from platform_access: only an answer saying it is not active means it ended", () => {
    expect(sessionActiveFrom(null, { admin_row: true, active: false })).toBe(false);
    expect(sessionActiveFrom(null, { admin_row: true, active: true })).toBe(true);
    expect(sessionActiveFrom({ message: "brief PostgREST error" }, { admin_row: true, active: false })).toBeNull();
    expect(sessionActiveFrom(null, null)).toBeNull();
    expect(sessionActiveFrom(null, { active: "yes" })).toBeNull();
    expect(sessionActiveFrom(null, "garbage")).toBeNull();
  });
  it("says why the first owner invitation was refused, and says the session ended only when it did", () => {
    const base = { sessionActive: true, ownAddress: false, activeOwners: 0 };
    expect(explainInviteRefusal({ ...base, sessionActive: false })).toBe("forbidden");
    expect(explainInviteRefusal({ ...base, sessionActive: false, ownAddress: true, activeOwners: 2 })).toBe("forbidden");
    expect(explainInviteRefusal({ ...base, ownAddress: true })).toBe("own_address");
    expect(explainInviteRefusal({ ...base, activeOwners: 1 })).toBe("has_owner");
    // The session state could not be read (an error or an answer that does not parse): the plain "failed", never "session ended".
    expect(explainInviteRefusal({ ...base, sessionActive: null })).toBe("failed");
    expect(explainInviteRefusal({ ...base, sessionActive: null, ownAddress: true, activeOwners: 1 })).toBe("failed");
    expect(platformMessage("failed")).not.toBe(platformMessage("forbidden"));
    // The business could not be read and the address is not the admin's: no cause is known, so no false claim is made.
    expect(explainInviteRefusal({ ...base, activeOwners: null })).toBe("invalid");
    for (const code of ["own_address", "has_owner"] as const) {
      expect(platformMessage(code)).not.toMatch(/session|code/i);
      expect(platformMessage(code)).not.toBe(platformMessage("forbidden"));
    }
    expect(platformMessage("own_address")).toBe("You cannot invite your own address as the first owner. Use another address.");
    expect(platformMessage("has_owner")).toBe("This business already has an owner, so it cannot take a first owner.");
    expect(platformMessage("forbidden")).toBe("Your admin session has ended. Check your code again.");
  });
  it("tells the admin to wait when a send was just made", () => {
    expect(platformMessage("too_soon")).toBe("An invitation was just sent. Try again in a minute.");
  });
  it("words every failure in plain text with no en or em dash", () => {
    const codes: PlatformFailCode[] = ["forbidden", "invalid", "invalid_slug", "invalid_name", "invalid_timezone", "invalid_email", "slug_taken", "stale", "already_invited", "too_soon", "own_address", "has_owner", "failed"];
    for (const c of codes) {
      expect(platformMessage(c).length).toBeGreaterThan(5);
      expect(platformMessage(c)).not.toMatch(/[\u2013\u2014]/);
    }
    for (const verb of [statusChange("active"), statusChange("suspended"), ACTIVATE]) expect(verb?.confirm).not.toMatch(/[\u2013\u2014]/);
  });
});

describe("createdLabel", () => {
  it("shows the business's own time and falls back to UTC for a zone name Intl cannot read", () => {
    expect(createdLabel("2026-12-12T17:00:00Z", "America/New_York")).toBe("Dec 12, 12:00 PM");
    expect(createdLabel("2026-12-12T17:00:00Z", "Factory")).toBe("Dec 12, 5:00 PM UTC");
  });
});

describe("createdDateLabel", () => {
  it("shows the day in the business's own zone, no clock time", () => {
    expect(createdDateLabel("2026-12-16T03:00:00Z", "America/New_York")).toBe("Dec 15, 2026");
    expect(createdDateLabel("2026-12-16T03:00:00Z", "UTC")).toBe("Dec 16, 2026");
  });
  it("falls back to UTC for a zone name Intl cannot read", () => {
    expect(createdDateLabel("2026-12-16T03:00:00Z", "Factory")).toBe("Dec 16, 2026 UTC");
  });
});

describe("filterTenants", () => {
  const rows = [
    { name: "Alpha Roofing", slug: "alpha-roofing", status: "active" as const },
    { name: "Beta Plumbing", slug: "beta-plumbing", status: "onboarding" as const },
    { name: "Gamma HVAC", slug: "alpha-hvac", status: "suspended" as const },
    { name: "Delta Roofing", slug: "delta", status: "onboarding" as const },
  ];
  const names = (r: { name: string }[]) => r.map((x) => x.name);

  it("matches the name", () => {
    expect(names(filterTenants(rows, "plumb", "all"))).toEqual(["Beta Plumbing"]);
  });
  it("matches the short name", () => {
    expect(names(filterTenants(rows, "alpha-hvac", "all"))).toEqual(["Gamma HVAC"]);
  });
  it("ignores case and surrounding spaces and keeps the order", () => {
    expect(names(filterTenants(rows, "  ROOFING ", "all"))).toEqual(["Alpha Roofing", "Delta Roofing"]);
  });
  it("narrows by status", () => {
    expect(names(filterTenants(rows, "", "onboarding"))).toEqual(["Beta Plumbing", "Delta Roofing"]);
  });
  it("applies the search and the status together", () => {
    expect(names(filterTenants(rows, "alpha", "suspended"))).toEqual(["Gamma HVAC"]);
  });
  it("keeps every row for an empty or blank search with all", () => {
    expect(filterTenants(rows, "", "all")).toEqual(rows);
    expect(filterTenants(rows, "   ", "all")).toEqual(rows);
  });
  it("returns an empty list when nothing matches", () => {
    expect(filterTenants(rows, "zzz", "all")).toEqual([]);
    expect(filterTenants([], "", "all")).toEqual([]);
  });
});

describe("goLiveSteps", () => {
  const INVITE = { id: "i1", email: "owner@example.com" };
  const key = (s: { key: string }) => s.key;
  it("lists the three steps in order", () => {
    expect(goLiveSteps({ activeOwners: 0, firstOwnerInvitations: [] }, null).map(key)).toEqual(["owner", "phone", "published"]);
  });
  it("nothing done, no invitation", () => {
    expect(goLiveSteps({ activeOwners: 0, firstOwnerInvitations: [] }, { agent: null, number: null })).toEqual([
      { key: "owner", label: "Owner has joined", done: false, detail: "No owner is invited yet.", href: "#owner" },
      { key: "phone", label: "Phone number connected", done: false, detail: "Not connected yet.", href: "#phone" },
      { key: "published", label: "Receptionist published", done: false, detail: "The owner publishes it on the Receptionist page." },
    ]);
  });
  it("nothing done, invitation open", () => {
    expect(goLiveSteps({ activeOwners: 0, firstOwnerInvitations: [INVITE] }, { agent: null, number: null })[0]).toMatchObject({
      done: false,
      detail: "Invitation sent. Waiting for the owner.",
    });
  });
  it("a staff invitation is not an owner invitation", () => {
    const tenant = { activeOwners: 0, openInvitations: 2, firstOwnerInvitations: [] };
    expect(goLiveSteps(tenant, null)[0]).toMatchObject({ done: false, detail: "No owner is invited yet." });
  });
  it("connect unreadable", () => {
    const s = goLiveSteps({ activeOwners: 0, firstOwnerInvitations: [] }, null);
    expect(s[1]).toMatchObject({ done: false, detail: "This could not be read. Reload the page." });
    expect(s[2]).toMatchObject({ done: false, detail: "The owner publishes it on the Receptionist page." });
  });
  it("number without an agent is not connected", () => {
    expect(goLiveSteps({ activeOwners: 1, firstOwnerInvitations: [] }, { agent: null, number: "+15550100" })[1]).toMatchObject({ done: false, detail: "Not connected yet." });
  });
  it("agent without a number is not connected; an unpublished agent is not published", () => {
    const s = goLiveSteps({ activeOwners: 1, firstOwnerInvitations: [] }, { agent: { status: "active", published: false }, number: null });
    expect(s.map((x) => x.done)).toEqual([true, false, false]);
  });
  it("an agent that is not active is neither connected nor published, even with a number and a published version", () => {
    const s = goLiveSteps({ activeOwners: 1, firstOwnerInvitations: [] }, { agent: { status: "disabled", published: true }, number: "+15550100" });
    expect(s.map((x) => x.done)).toEqual([true, false, false]);
  });
  it("all done", () => {
    expect(goLiveSteps({ activeOwners: 1, firstOwnerInvitations: [] }, { agent: { status: "active", published: true }, number: "+15550100" }).map((s) => [s.done, s.detail])).toEqual([
      [true, "Done"],
      [true, "Done"],
      [true, "Done"],
    ]);
  });
});

describe("totpCode (test helper) against RFC 6238 SHA-1 vectors", () => {
  const secret = "GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ";
  it("matches the published codes (last 6 digits)", () => {
    expect(totpCode(secret, 59_000)).toBe("287082");
    expect(totpCode(secret, 1_111_111_109_000)).toBe("081804");
    expect(totpCode(secret, 1_234_567_890_000)).toBe("005924");
  });
});
