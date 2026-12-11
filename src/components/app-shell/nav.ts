import type { LucideIcon } from "lucide-react";
import { CalendarDays, CreditCard, House, PhoneIncoming, Users } from "lucide-react";
import type { MemberRole } from "@/modules/tenancy/model";

export interface NavItem {
  href: string;
  label: string;
  icon: LucideIcon;
  /** Shown in the mobile bottom bar (max 5: Home, Calls, Bookings, Leads, More). */
  mobile: boolean;
  /** Listed for owners only. Managers and staff never see the entry (the page checks the role too). */
  ownerOnly?: boolean;
}

/**
 * Only routes that exist are listed (docs/24: no dead controls). Bookings, Leads,
 * Receptionist, Billing and Settings are added by their tasks (C01-C03).
 */
export const NAV_ITEMS: readonly NavItem[] = [
  { href: "/", label: "Today", icon: House, mobile: true },
  { href: "/calls", label: "Calls", icon: PhoneIncoming, mobile: true },
  { href: "/appointments", label: "Appointments", icon: CalendarDays, mobile: true },
  { href: "/customers", label: "Customers", icon: Users, mobile: true },
  { href: "/billing", label: "Billing", icon: CreditCard, mobile: false, ownerOnly: true },
];

/** The entries this member's role may see. */
export function navItemsFor(role: MemberRole): readonly NavItem[] {
  return NAV_ITEMS.filter((item) => !item.ownerOnly || role === "owner");
}

export function isActive(pathname: string, href: string): boolean {
  if (href === "/") return pathname === "/";
  return pathname === href || pathname.startsWith(`${href}/`);
}
