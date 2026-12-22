import type { NotificationKind } from "./types";
import { formatPhone } from "@/lib/format";
import { CALL_ALERT_LINE, type CallAlertReason } from "./present";

/**
 * Fixed email bodies (S4 brief P1): subject and body come from this file, never from stored text. They carry no
 * caller details beyond a first name and the kind of alert, plus a link into the app. The one exception is the urgent
 * call email: it adds the caller's number as a tap to call link, because it goes only to members of that business
 * and is read in a hurry (UX audit B2). No dashes in the words, no prices, no addresses, no transcripts.
 * English only for now; the in-app copy and texts carry the Spanish.
 */

export interface EmailContext {
  businessName: string;
  /** Full link into the app, or null when APP_BASE_URL is not set. */
  link: string | null;
  firstName?: string | null;
  /** Urgent call only. */
  callbackE164?: string | null;
  /** Call alert only: why it was raised. Null or missing keeps the general words. */
  callReason?: CallAlertReason | null;
}

export interface RenderedEmail {
  subject: string;
  text: string;
  html: string;
}

const LINES: Record<NotificationKind, { subject: string; line: string }> = {
  call_needs_you: { subject: "A call needs you", line: "A call needs a person. Open it to see what the caller asked for." },
  new_job: { subject: "A new job came in from a call", line: "A caller became a new job. Open it to see the details." },
  visit_booked: { subject: "A visit was booked", line: "A visit was booked for your business." },
  visit_changed: { subject: "A visit was changed", line: "A visit was moved. Open it to see the new time." },
  visit_cancelled: { subject: "A visit was cancelled", line: "A visit was cancelled." },
  booking_not_confirmed: {
    subject: "A visit needs checking",
    line: "We could not confirm a visit with Google Calendar, so it may or may not be on your calendar. Open it and check. If the customer is waiting for an answer, please call them.",
  },
  calendar_disconnected: {
    subject: "Your calendar stopped working",
    line: "oiee cannot use your Google Calendar right now, so new visits may not be confirmed. An owner can fix this: open Settings, then Scheduling, and press Reconnect, or Check now if that is what you see. If it still does not work an hour later, contact us.",
  },
  ingest_delayed: { subject: "Calls are arriving late", line: "Some calls are taking longer than usual to show up. They are not lost." },
  urgent_call: { subject: "Urgent call: call back now", line: "A caller needs you now." },
  customer_replied: { subject: "A customer replied to a text", line: "A customer replied to a text. Please call them." },
  caller_text_not_sent: { subject: "A text we promised was not sent", line: "A customer was told they would get a text, and it was not sent. Please call them." },
  texts_not_reaching_you: { subject: "Your text alerts are not reaching you", line: "We could not text you about an urgent call. We emailed you instead. Check your phone number in settings." },
  usage_80: { subject: "You have used most of your calls", line: "You have used 80 percent of the calls in your plan." },
  usage_100: { subject: "You have used all of your calls", line: "You have used all of the calls in your plan." },
  payment_failed: { subject: "A payment did not go through", line: "Your last payment did not go through. Please update your payment method." },
  billing_lapsed: { subject: "Your plan is not active", line: "Your payment is overdue or your plan has ended. Please update your payment method or contact us." },
  refund_proposed: {
    subject: "We are reviewing your setup fee refund",
    line: "We are reviewing your setup fee refund. Nothing has been refunded yet. You can see the result on your Billing page.",
  },
  setup_fee_refunded: { subject: "Your setup fee was refunded", line: "We refunded your setup fee. Banks usually show refunds within 5 to 10 business days." },
  setup_fee_refund_closed: {
    subject: "The result of your setup fee refund check",
    line: "We finished checking your setup fee refund. No new refund will be sent. See your Billing page for the reason. If you think this is wrong, contact us.",
  },
};

// A visit still pending has no second alert when Google gives up (appointments_notify_trigger), so this mail carries the next step.
const BOOKING_PENDING_LINE = "A caller asked for a visit that is not confirmed yet. Look at it in Appointments in an hour. If it says Needs checking, please call the customer.";

function escapeHtml(s: string): string {
  return s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}

export function renderEmail(kind: NotificationKind, ctx: EmailContext): RenderedEmail {
  const reason = kind === "call_needs_you" ? ctx.callReason : null;
  const { subject, line } = reason
    ? { subject: CALL_ALERT_LINE[reason], line: reason === "booking_pending" ? BOOKING_PENDING_LINE : `${CALL_ALERT_LINE[reason]}. Open it to see the details.` }
    : LINES[kind];
  const first = ctx.firstName?.trim() ? ` from ${ctx.firstName.trim().slice(0, 40)}` : "";
  const lead = kind === "call_needs_you" || kind === "urgent_call" || kind === "customer_replied" ? `${line}${first ? ` The call is${first}.` : ""}` : line;
  const callback = kind === "urgent_call" && ctx.callbackE164 ? formatPhone(ctx.callbackE164) : null;
  const textParts = [`${ctx.businessName}`, "", lead];
  if (callback) textParts.push(`Call back: ${callback}`);
  if (ctx.link) textParts.push(`Open it in the app: ${ctx.link}`);
  const htmlParts = [`<p><strong>${escapeHtml(ctx.businessName)}</strong></p>`, `<p>${escapeHtml(lead)}</p>`];
  if (callback && ctx.callbackE164) htmlParts.push(`<p>Call back: <a href="tel:${escapeHtml(ctx.callbackE164)}">${escapeHtml(callback)}</a></p>`);
  if (ctx.link) htmlParts.push(`<p><a href="${escapeHtml(ctx.link)}">Open it in the app</a></p>`);
  return { subject, text: textParts.join("\n"), html: htmlParts.join("") };
}
