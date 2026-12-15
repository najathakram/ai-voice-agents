import type { MemberRole } from "@/modules/tenancy/model";

/**
 * The Settings sections: one registry. A later brief adds exactly one line here for its section (and its page under
 * src/app/(app)/settings/(sections)/<id>/, inside the gated route group). The section list, the redirect from /settings
 * and the nav item all read this array, so nothing else needs to change. `roles` are the roles that may open the
 * section at all; what each role may change inside it is decided by the section's own page and database functions.
 */
export interface SettingsSection {
  id: string;
  href: string;
  label: string;
  roles: readonly MemberRole[];
}

export const SETTINGS_SECTIONS: readonly SettingsSection[] = [
  { id: "business", href: "/settings/business", label: "Business", roles: ["owner", "manager"] },
  { id: "team", href: "/settings/team", label: "Team", roles: ["owner", "manager"] },
  { id: "scheduling", href: "/settings/scheduling", label: "Scheduling", roles: ["owner", "manager"] },
  { id: "pause", href: "/settings/pause", label: "Pause", roles: ["owner", "manager"] },
  { id: "receptionist", href: "/settings/receptionist", label: "Receptionist", roles: ["owner", "manager"] },
  { id: "forwarding", href: "/settings/forwarding", label: "Call forwarding", roles: ["owner", "manager"] },
  // Later briefs: calendars (B8), one line each. Alert settings (every role) live outside the group, at
  // /settings/notifications.
];

/** The Settings list a person sees: their sections, then Alert settings (a page outside the gated group, so it is not a section). Staff have no list. */
export function settingsNavFor(role: MemberRole): { href: string; label: string }[] {
  const items = sectionsFor(role).map((s) => ({ href: s.href, label: s.label }));
  return items.length ? [...items, { href: "/settings/notifications", label: "Alert settings" }] : [];
}

export function sectionsFor(role: MemberRole, all: readonly SettingsSection[] = SETTINGS_SECTIONS): SettingsSection[] {
  return all.filter((s) => s.roles.includes(role));
}

/** The section /settings sends a person to, or null when their role has none (they see the permission state). */
export function firstSectionFor(role: MemberRole, all: readonly SettingsSection[] = SETTINGS_SECTIONS): SettingsSection | null {
  return sectionsFor(role, all)[0] ?? null;
}

export function canOpenSettings(role: MemberRole, all: readonly SettingsSection[] = SETTINGS_SECTIONS): boolean {
  return firstSectionFor(role, all) !== null;
}

export function canOpenSection(role: MemberRole, id: string, all: readonly SettingsSection[] = SETTINGS_SECTIONS): boolean {
  return all.some((s) => s.id === id && s.roles.includes(role));
}
