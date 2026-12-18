import { formatCents } from "@/modules/billing/money";
import { countsAsPaying } from "@/modules/billing/state";
import type { BillingState } from "@/modules/billing/types";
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
}

export interface SetupPlan {
  setupCents: number;
  monthlyCents: number;
  allowanceMinutes: number;
}

// The amounts come from the active plan row, never from this file (billing decision). Whole dollars read better here.
const dollars = (cents: number) => formatCents(cents).replace(/\.00$/, "");

/** The /setup page's words (amendment R11). Pure: no done marks, so nothing can show done out of order. */
export function setupView({
  billingState,
  role,
  plan,
  firstPaymentRecorded = false,
}: {
  billingState: BillingState;
  role: MemberRole;
  plan: SetupPlan;
  /** A first payment above $0 is on record. Grace or paused without one is a failed first charge, not a paid business. */
  firstPaymentRecorded?: boolean;
}) {
  let pay: Omit<SetupStep, "title">;
  const failedFirstCharge = (billingState === "grace" || billingState === "collection_paused") && !firstPaymentRecorded;
  // A recorded first payment in grace or paused: telling them to pay it again would be false; Billing shows the problem.
  if (billingState === "trial") {
    pay = {
      body: `Your trial is running and nothing has been charged yet. Your number is connected after your first payment. ${
        role === "owner" ? "You can cancel before the trial ends." : "Only an owner can manage billing."
      }`,
      links: role === "owner" ? [{ label: "Cancel or manage", href: "/billing" }] : [],
      agreement: false,
    };
  } else if (failedFirstCharge) {
    pay = {
      body: `Your payment did not go through. ${
        role === "owner" ? "Update your card and we will try again." : "Only an owner can update the card."
      } Your number is connected once it is paid.`,
      links: role === "owner" ? [{ label: "Update your card", href: "/billing" }] : [],
      agreement: false,
    };
  } else if (countsAsPaying(billingState) || billingState === "grace" || billingState === "collection_paused") {
    pay = {
      body: "Thank you, we have your payment. We're connecting your number, usually within one business day. You can keep editing steps 1 and 2. When your number shows in Forwarding, publish your receptionist and turn on forwarding.",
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
    {
      title: "Your oiee number",
      body: "oiee gives your business its own phone number. Calls your team can't answer forward to it, and your receptionist picks up. We connect your number after you go live, usually within one business day of payment. It shows in Forwarding when it's ready.",
      links: [{ label: "Forwarding", href: "/settings/forwarding" }],
      agreement: false,
    },
    { title: "Go live", ...pay },
  ];
  return { intro: "Set up oiee in four steps. You pay nothing until you go live.", steps };
}
