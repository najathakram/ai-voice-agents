import type { LucideIcon } from "lucide-react";
import { House, PhoneIncoming, Users } from "lucide-react";

export interface NavItem {
  href: string;
  label: string;
  icon: LucideIcon;
  /** Shown in the mobile bottom bar (at most MOBILE_NAV_MAX of these; the Alerts tab is the fifth). */
  mobile: boolean;
}

/**
 * Only routes that exist are listed (docs/24: no dead controls). Bookings, Leads,
 * Receptionist, Billing and Settings are added by their tasks (C01-C03).
 */
export const NAV_ITEMS: readonly NavItem[] = [
  { href: "/", label: "Today", icon: House, mobile: true },
  { href: "/calls", label: "Calls", icon: PhoneIncoming, mobile: true },
  { href: "/customers", label: "Customers", icon: Users, mobile: true },
];

/** Five tabs fit the bottom bar; the bell takes one, so this many routes can show. */
export const MOBILE_NAV_MAX = 4;

export function isActive(pathname: string, href: string): boolean {
  if (href === "/") return pathname === "/";
  return pathname === href || pathname.startsWith(`${href}/`);
}
