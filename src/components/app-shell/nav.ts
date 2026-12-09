import type { LucideIcon } from "lucide-react";
import { House, PhoneIncoming, Users } from "lucide-react";

export interface NavItem {
  href: string;
  label: string;
  icon: LucideIcon;
  /** Shown in the mobile bottom bar (max 5: Home, Calls, Bookings, Leads, More). */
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

export function isActive(pathname: string, href: string): boolean {
  if (href === "/") return pathname === "/";
  return pathname === href || pathname.startsWith(`${href}/`);
}
