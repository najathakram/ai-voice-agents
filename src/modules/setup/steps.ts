import { formatCents } from "@/modules/billing/money";
import { countsAsPaying } from "@/modules/billing/state";
import type { BillingState } from "@/modules/billing/types";
import { BEFORE_CONNECT, googleOutcomeSentence } from "@/modules/scheduling/google-words";
import type { MemberRole } from "@/modules/tenancy/model";

export interface SetupLink {
  label: string;
  href: string;
}

export interface SetupStep {
  title: string;
  body: string;
  links: SetupLink[];
  /** Show "By continuing you agree to the Terms and Privacy Policy" above the links. */
  agreement: boolean;
  /** A Connect button: a plain post to the existing Google start route for this person. */
  connect?: { staffId: string; label: string };
}

/** What /setup knows about the signed-in person's Google Calendar. staffId is their own person row in this business, if any. */
export interface SetupCalendar {
  configured: boolean;
  /** Booking is approved (compile.ts bookingApproved): only then do bookings go to the calendar. */
  bookingOn?: boolean;
  staffId: string | null;
  connection: { status: "connected" | "error"; accountEmail: string | null; lastErrorCode: string | null } | null;
}

export interface SetupPlan {
  setupCents: number;
  monthlyCents: number;
  allowanceMinutes: number;
}

// The amounts come from the active plan row, never from this file (billing decision). Whole dollars read better here.
const dollars = (cents: number) => formatCents(cents).replace(/\.00$/, "");

const NO_CALENDAR: SetupCalendar = { configured: false, staffId: null, connection: null };

function calendarStep(role: MemberRole, cal: SetupCalendar): Omit<SetupStep, "title"> {
  const scheduling = [{ label: "Scheduling", href: "/settings/scheduling" }];
  const c = cal.connection;
  if (c?.status === "connected") {
    const who = c.accountEmail ? `Connected as ${c.accountEmail}.` : "Google Calendar is connected.";
    return { body: cal.bookingOn ? `${who} Bookings go to your main calendar.` : who, links: scheduling, agreement: false };
  }
  if (!cal.configured) return { body: "Calendar connect opens soon.", links: [], agreement: false };
  if (role !== "owner") return { body: "Ask an owner to connect Google Calendar.", links: [], agreement: false };
  if (!cal.staffId) return { body: "Add yourself as a person in Scheduling, then connect your calendar here.", links: scheduling, agreement: false };
  const withdrawn = c?.lastErrorCode === "missing_scope" ? googleOutcomeSentence("missing_scope") : c ? "Access was withdrawn. Connect again." : BEFORE_CONNECT;
  return { body: withdrawn, links: scheduling, agreement: false, connect: { staffId: cal.staffId, label: c ? "Reconnect Google Calendar" : "Connect Google Calendar" } };
}

/** The /setup page's words (amendment R11). Pure: no done marks, so nothing can show done out of order. */
export function setupView({ billingState, role, plan, calendar = NO_CALENDAR }: { billingState: BillingState; role: MemberRole; plan: SetupPlan; calendar?: SetupCalendar }) {
  let pay: Omit<SetupStep, "title">;
  // Grace and paused have paid their first $898 already: telling them to pay it again would be false; Billing shows the problem.
  if (countsAsPaying(billingState) || billingState === "grace" || billingState === "collection_paused") {
    pay = {
      body: "Thank you, we have your payment. We're connecting your number, usually within a few business days. You can keep editing steps 1 and 2. When your number shows in Forwarding, publish your receptionist and turn on forwarding.",
      links: [
        { label: "Publish", href: "/settings/receptionist" },
        { label: "Forwarding", href: "/settings/forwarding" },
      ],
      agreement: false,
    };
  } else if (role === "owner" && billingState === "lapsed") {
    // Checkout charges a returning business no second setup fee, so no amount is named here (owner ruling 2026-12-17).
    pay = { body: "Your payments stopped. Billing shows how to start again.", links: [{ label: "Go live", href: "/billing" }], agreement: true };
  } else if (role === "owner") {
    pay = {
      body: `When you're ready, pay ${dollars(plan.setupCents + plan.monthlyCents)}. That's ${plan.setupCents > 0 ? `the ${dollars(plan.setupCents)} one-time setup and ` : ""}your first ${dollars(plan.monthlyCents)} month with ${plan.allowanceMinutes.toLocaleString("en-US")} minutes.`,
      links: [{ label: "Go live", href: "/billing" }],
      agreement: true,
    };
  } else {
    pay = { body: "Only an owner can pay.", links: [], agreement: false };
  }
  const steps: SetupStep[] = [
    {
      title: "Your business",
      body: "Add your business details, your opening hours and the services your customers ask about. Your receptionist uses them to answer calls.",
      links: [
        { label: "Business details", href: "/settings/business" },
        { label: "Scheduling", href: "/settings/scheduling" },
      ],
      agreement: false,
    },
    {
      title: "What callers hear",
      body: "Add the questions your customers ask and the answers you want callers to hear. Only what you publish is spoken on calls.",
      links: [{ label: "Your receptionist", href: "/settings/receptionist" }],
      agreement: false,
    },
    { title: "Your calendar", ...calendarStep(role, calendar) },
    {
      title: "Your oiee number",
      body: "oiee gives your business its own phone number. Calls your team can't answer forward to it, and your receptionist picks up. We connect your number after you go live, usually within a few business days of payment. It shows in Forwarding when it's ready.",
      links: [{ label: "Forwarding", href: "/settings/forwarding" }],
      agreement: false,
    },
    { title: "Go live", ...pay },
  ];
  return { intro: "Set up oiee in five steps. You pay nothing until you go live.", steps };
}
