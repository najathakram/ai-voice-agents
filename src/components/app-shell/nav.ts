import type { LucideIcon } from "lucide-react";
import { CalendarDays, CreditCard, House, ListChecks, PhoneIncoming, Settings, Users } from "lucide-react";
import type { MemberRole } from "@/modules/tenancy/model";

export interface NavItem {
  href: string;
  label: string;
  icon: LucideIcon;
  /** Shown in the mobile bottom bar (at most MOBILE_NAV_MAX of these, then Alerts and More). Items that are not in the bar
   * are listed in the More sheet. */
  mobile: boolean;
  /** Roles that see the item. Absent means every member. A hidden item is a courtesy: the page checks the role itself. */
  roles?: readonly MemberRole[];
}

/**
 * Only routes that exist are listed (docs/24: no dead controls). Bookings, Leads and Receptionist are added by their
 * tasks (C01-C03). Settings and Billing carry role lists; the pages check the role on the server too.
 */
export const NAV_ITEMS: readonly NavItem[] = [
  { href: "/", label: "Today", icon: House, mobile: true },
  { href: "/calls", label: "Calls", icon: PhoneIncoming, mobile: true },
  // On a phone, Appointments sits in More: the bar keeps Today, Calls and Customers beside Alerts and More (five places).
  { href: "/appointments", label: "Appointments", icon: CalendarDays, mobile: false },
  { href: "/customers", label: "Customers", icon: Users, mobile: true },
  { href: "/settings", label: "Settings", icon: Settings, mobile: false, roles: ["owner", "manager"] },
  { href: "/billing", label: "Billing", icon: CreditCard, mobile: false, roles: ["owner"] },
  // Last, beside Billing where an owner goes live: ahead of Settings it would cost every owner a key press.
  { href: "/setup", label: "Setup", icon: ListChecks, mobile: false, roles: ["owner"] },
];

/** Five tabs fit the bottom bar; Alerts and More take two, so this many routes can show. */
export const MOBILE_NAV_MAX = 3;

/** The entries this member's role may see. */
export function navFor(role: MemberRole, items: readonly NavItem[] = NAV_ITEMS): NavItem[] {
  return items.filter((i) => !i.roles || i.roles.includes(role));
}

export function isActive(pathname: string, href: string): boolean {
  if (href === "/") return pathname === "/";
  return pathname === href || pathname.startsWith(`${href}/`);
}
