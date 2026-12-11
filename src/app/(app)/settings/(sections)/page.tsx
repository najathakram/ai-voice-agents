import { redirect } from "next/navigation";
import { SettingsPermissionState } from "@/components/settings/permission-state";
import { requireMembership } from "@/modules/tenancy/context";
import { firstSectionFor } from "../sections";

export const metadata = { title: "Settings" };

/** /settings has no content of its own: it sends a person to the first section their role may open. */
export default async function SettingsIndexPage() {
  const { active } = await requireMembership();
  const first = firstSectionFor(active.role);
  if (first) redirect(first.href);
  return <SettingsPermissionState />;
}
