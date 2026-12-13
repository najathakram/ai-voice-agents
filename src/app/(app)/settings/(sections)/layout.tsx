import { SettingsNav } from "@/components/settings/settings-nav";
import { SettingsPermissionState } from "@/components/settings/permission-state";
import { requireMembership } from "@/modules/tenancy/context";
import { sectionsFor } from "../sections";

export const metadata = { title: "Settings" };

/**
 * The Settings area (the gated sections; this route group adds no URL segment). Alert settings
 * (/settings/notifications) sit outside this group on purpose: every member, staff included, sets their own alerts there.
 *
 * The Settings area: a section list and the open section. A role with no section sees the permission state instead of
 * the page (children are not rendered at all). Each page still checks its own role: this is not the only guard.
 */
export default async function SettingsLayout({ children }: { children: React.ReactNode }) {
  const { active } = await requireMembership();
  const sections = sectionsFor(active.role);
  if (sections.length === 0) return <SettingsPermissionState />;
  return (
    <div className="flex flex-col gap-6 md:flex-row md:items-start md:gap-8">
      <SettingsNav items={sections.map((s) => ({ href: s.href, label: s.label }))} />
      <div id="settings-content" tabIndex={-1} className="min-w-0 flex-1 outline-none">{children}</div>
    </div>
  );
}
