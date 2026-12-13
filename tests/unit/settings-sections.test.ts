import { describe, expect, it } from "vitest";
import {
  SETTINGS_SECTIONS,
  canOpenSection,
  canOpenSettings,
  firstSectionFor,
  settingsNavFor,
  sectionsFor,
  type SettingsSection,
} from "@/app/(app)/settings/sections";
import { NAV_ITEMS, isActive, navFor } from "@/components/app-shell/nav";

describe("settings sections registry", () => {
  it("lists Business first, then Team and Pause among the sections, all for owners and managers", () => {
    const ids = SETTINGS_SECTIONS.map((s) => s.id);
    expect(ids[0]).toBe("business");
    expect(ids).toEqual(expect.arrayContaining(["business", "team", "pause"]));
    expect(sectionsFor("owner").map((s) => s.id)).toEqual(ids);
    expect(sectionsFor("manager").map((s) => s.id)).toEqual(ids);
    expect(SETTINGS_SECTIONS.find((s) => s.id === "pause")?.href).toBe("/settings/pause");
    expect(sectionsFor("staff")).toEqual([]);
  });

  it("/settings goes to the first section a role may open, and staff go nowhere", () => {
    expect(firstSectionFor("owner")?.href).toBe("/settings/business");
    expect(firstSectionFor("manager")?.href).toBe("/settings/business");
    expect(firstSectionFor("staff")).toBeNull();
    expect(canOpenSettings("staff")).toBe(false);
    expect(canOpenSettings("manager")).toBe(true);
  });

  it("a section a role may not open is refused by id", () => {
    expect(canOpenSection("staff", "business")).toBe(false);
    expect(canOpenSection("owner", "business")).toBe(true);
    expect(canOpenSection("owner", "does-not-exist")).toBe(false);
  });

  it("a later brief adds one line and the helpers follow it", () => {
    const base = SETTINGS_SECTIONS.map((x) => x.id);
    const more: SettingsSection[] = [
      ...SETTINGS_SECTIONS,
      { id: "calendars-test", href: "/settings/calendars-test", label: "Calendars", roles: ["owner"] },
    ];
    expect(sectionsFor("owner", more).map((s) => s.id)).toEqual([...base, "calendars-test"]);
    expect(sectionsFor("manager", more).map((s) => s.id)).toEqual(base);
    expect(firstSectionFor("staff", more)).toBeNull();
  });
});

describe("settings section list", () => {
  it("owners and managers see Alerts after the sections; staff see no list", () => {
    for (const role of ["owner", "manager"] as const) {
      const items = settingsNavFor(role);
      expect(items.map((i) => i.href)).toEqual([...sectionsFor(role).map((s) => s.href), "/settings/notifications"]);
      expect(items.at(-1)?.label).toBe("Alert settings");
    }
    expect(settingsNavFor("staff")).toEqual([]);
  });
});

describe("navigation by role", () => {
  it("Settings is a nav item for owners and managers and absent for staff", () => {
    expect(navFor("owner").map((i) => i.label)).toContain("Settings");
    expect(navFor("manager").map((i) => i.label)).toContain("Settings");
    expect(navFor("staff").map((i) => i.label)).not.toContain("Settings");
  });

  it("Settings is not in the phone bar (it lives in More), and the bar keeps room for More", () => {
    const settings = NAV_ITEMS.find((i) => i.label === "Settings");
    expect(settings?.mobile).toBe(false);
    expect(settings?.href).toBe("/settings");
    expect(NAV_ITEMS.filter((i) => i.mobile).length).toBeLessThanOrEqual(4);
  });

  it("Settings stays active on every settings page, and Today only on Today", () => {
    expect(isActive("/settings/business", "/settings")).toBe(true);
    expect(isActive("/settings", "/settings")).toBe(true);
    expect(isActive("/settingsx", "/settings")).toBe(false);
    expect(isActive("/settings/business", "/")).toBe(false);
  });
});
