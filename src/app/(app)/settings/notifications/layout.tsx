import { SettingsNav } from "@/components/settings/settings-nav";
import { requireMembership } from "@/modules/tenancy/context";
import { settingsNavFor } from "../sections";

/** Alert settings are open to every member. Owners and managers also get the Settings list here; staff get the bare page. */
export default async function AlertSettingsLayout({ children }: { children: React.ReactNode }) {
  const { active } = await requireMembership();
  const items = settingsNavFor(active.role);
  if (items.length === 0) return children;
  return (
    <div className="flex flex-col gap-6 md:flex-row md:items-start md:gap-8">
      <SettingsNav items={items} />
      <div id="settings-content" tabIndex={-1} className="min-w-0 flex-1 outline-none">{children}</div>
    </div>
  );
}
