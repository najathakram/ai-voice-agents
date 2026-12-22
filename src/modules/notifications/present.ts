/**
 * Plain-words presentation for alerts and texts (S4, B3). Pure and client-safe: no server imports, so the bell, the
 * screens and the unit tests share one set of words. Copy rules: sentence case, plain words, no dashes, and never the
 * carrier's jargon (no registration programs, campaigns or messaging services).
 *
 * `NotificationKind` comes from ./types (B2). The text skip reasons are kept here as plain strings on purpose: the
 * database stores them as `^[a-z0-9_]{1,40}$`, so an unknown one must still get a calm sentence.
 */
import { appointmentsHref } from "@/components/appointments/model";
import { dayOf } from "@/components/appointments/range";
import { customersHref } from "@/components/customers/href";
import { STALE_TENANT_TEXT } from "@/modules/tenancy/model";
import { NOTIFICATION_KINDS, type NotificationKind } from "./types";

export { NOTIFICATION_KINDS };
export type { NotificationKind };

export type SubjectType = "call" | "lead" | "appointment" | "calendar_connection" | "system";
export type UrgentReasonCode = "gas_smell" | "carbon_monoxide" | "caller_emergency" | "booking_waiting";

// ---------------------------------------------------------------- the bell

/** The count shows 1 to 9, then "9+". Zero shows nothing. */
export const BELL_CAP = 9;
/** The popover shows the latest ten. */
export const BELL_LIST_SIZE = 10;
/** The bell asks again every minute and whenever the window gets focus. */
export const BELL_REFRESH_MS = 60_000;

export function bellCountLabel(unread: number): string {
  if (!Number.isFinite(unread) || unread <= 0) return "";
  return unread > BELL_CAP ? `${BELL_CAP}+` : String(Math.floor(unread));
}

/** The polite announcement for the always-mounted status region. The real number is spoken, not the cap. */
export function bellAnnouncement(unread: number): string {
  const n = Math.max(0, Math.floor(Number.isFinite(unread) ? unread : 0));
  if (n === 0) return "No unread alerts";
  return n === 1 ? "1 unread alert" : `${n} unread alerts`;
}

/** The accessible name of the bell button: starts with what is visible ("Alerts" and the count), so voice control can say it. */
export function bellButtonName(unread: number): string {
  return unread > 0 ? `Alerts ${bellCountLabel(unread)} unread` : "Alerts";
}

// ---------------------------------------------------------------- what each kind says

export const URGENT_REASON_TEXT: Readonly<Record<UrgentReasonCode, string>> = {
  gas_smell: "gas smell reported",
  carbon_monoxide: "carbon monoxide alarm",
  caller_emergency: "caller says it is an emergency",
  booking_waiting: "booking not confirmed, caller is waiting",
};

interface KindInfo {
  /** Short name in the settings table. */
  name: string;
  /** One sentence in the settings table. */
  sentence: string;
  /** The line in the bell and on the Alerts page. */
  line: string;
}

export const KIND_INFO: Readonly<Record<NotificationKind, KindInfo>> = {
  call_needs_you: {
    name: "A caller wants a call back",
    sentence: "A call came in that needs you to follow up.",
    line: "A call needs you",
  },
  new_job: { name: "A new job", sentence: "A caller left the details of a new job.", line: "A new job came in" },
  visit_booked: { name: "A visit is booked", sentence: "A visit was added to your calendar.", line: "A visit was booked" },
  visit_changed: { name: "A visit is moved", sentence: "A booked visit has a new time.", line: "A visit was moved" },
  visit_cancelled: { name: "A visit is cancelled", sentence: "A booked visit was cancelled.", line: "A visit was cancelled" },
  booking_not_confirmed: {
    name: "A booking could not be confirmed",
    sentence: "A caller asked for a visit and we could not put it on your calendar.",
    line: "A booking could not be confirmed",
  },
  calendar_disconnected: {
    name: "Your calendar is disconnected",
    sentence: "We lost the link to your calendar, so new visits cannot be booked.",
    line: "Your calendar is disconnected",
  },
  ingest_delayed: {
    name: "Calls are arriving late",
    sentence: "Calls are taking longer than usual to show up here.",
    line: "Calls are arriving late",
  },
  urgent_call: {
    name: "An urgent call",
    sentence: "A caller reports a gas smell, a carbon monoxide alarm or an emergency, or is waiting on a booking. We also mark a call urgent if the caller said words like gas leak or fire and your receptionist missed it. This check can miss things, so look through your calls too.",
    line: "Urgent call",
  },
  customer_replied: {
    name: "A customer replied to a text",
    sentence: "A customer answered one of our texts. Call them to be sure they are looked after.",
    line: "A customer replied to a text",
  },
  caller_text_not_sent: {
    name: "A text we promised was not sent",
    sentence: "A customer was told they would get a text and it did not go out.",
    line: "A text we promised was not sent. Call the customer.",
  },
  texts_not_reaching_you: {
    name: "Urgent texts are not reaching you",
    sentence: "Texts to your phone keep failing, so we use email instead.",
    line: "Urgent texts are not reaching you",
  },
  usage_80: { name: "Most of your plan is used", sentence: "You have used most of this month's minutes.", line: "You have used most of this month's plan" },
  usage_100: { name: "Your plan is used up", sentence: "You have used all of this month's minutes.", line: "You have used all of this month's plan" },
  payment_failed: { name: "A payment did not go through", sentence: "Your last payment failed.", line: "A payment did not go through" },
  billing_lapsed: {
    name: "Your plan is not active",
    sentence: "Your payment is overdue or your plan has ended.",
    line: "Your plan is not active",
  },
  refund_proposed: {
    name: "We are reviewing your setup fee refund",
    sentence: "We are reviewing your setup fee refund. Nothing has been refunded yet. You can see the result on your Billing page.",
    line: "We are reviewing your setup fee refund",
  },
  setup_fee_refunded: { name: "Your setup fee was refunded", sentence: "We refunded your setup fee.", line: "We refunded your setup fee" },
  setup_fee_refund_closed: {
    name: "The result of your setup fee refund check",
    sentence: "We finished checking your setup fee refund. No new refund will be sent. See your Billing page for the reason. If you think this is wrong, contact us.",
    line: "The result of your setup fee refund check",
  },
};

export function kindName(kind: NotificationKind): string {
  return KIND_INFO[kind].name;
}

/** Why a "call needs you" alert was raised: the same rule as the database trigger (`private.call_needs_person`). */
export type CallAlertReason = "failed" | "callback" | "lead" | "booking_pending" | "transfer_check";

export const CALL_ALERT_LINE: Readonly<Record<CallAlertReason, string>> = {
  failed: "A call failed before it finished",
  callback: "A caller wants a call back",
  lead: "A caller left the details of a new job",
  booking_pending: "A caller asked for a visit that is not confirmed yet",
  transfer_check: "A transferred call needs a check",
};

/** The reason from the call's own columns; null when the call no longer says one (the old words are the fallback). */
export function callAlertReason(call: { status: string; disposition: string; followUpStatus: string }): CallAlertReason | null {
  if (call.status === "failed") return "failed";
  if (call.status !== "completed") return null;
  switch (call.disposition) {
    case "callback_requested":
      return "callback";
    case "lead_captured":
      return "lead";
    case "booking_pending":
      return "booking_pending";
    case "transferred":
      return call.followUpStatus === "needs_action" ? "transfer_check" : null;
    default:
      return null;
  }
}

/** The one-line words for a row. An urgent call names its fixed reason label; a call alert names why it was raised. */
export function notificationLine(kind: NotificationKind, reason: UrgentReasonCode | null, occurrences = 1, callReason: CallAlertReason | null = null): string {
  const base =
    kind === "urgent_call" && reason ? `Urgent call: ${URGENT_REASON_TEXT[reason]}` : kind === "call_needs_you" && callReason ? CALL_ALERT_LINE[callReason] : KIND_INFO[kind].line;
  return occurrences > 1 ? `${base} (${occurrences} times)` : base;
}

/** What the row's job or visit adds to its link (read with the alert): the job's customer, the visit's start, the business's zone. */
export interface SubjectDetail {
  contactId: string | null;
  visitAt: string | null;
  timeZone: string;
}

/** Where a row opens: a call, the customer of a job, the visit on its own day in Appointments. A calendar has no page of its own, so it opens Today. */
export function subjectHref(subjectType: SubjectType, subjectId: string | null, detail?: SubjectDetail): string | null {
  switch (subjectType) {
    case "call":
      // A live urgent call has no call row yet: Today is where it shows first.
      return subjectId ? `/calls/${subjectId}` : "/";
    case "lead":
      return detail?.contactId && subjectId ? customersHref({ c: detail.contactId, j: subjectId }) : "/customers";
    case "appointment":
      return detail?.visitAt && subjectId ? appointmentsHref({ view: "week", date: dayOf(detail.visitAt, detail.timeZone), visitId: subjectId }) : "/appointments";
    case "calendar_connection":
      return "/";
    default:
      return null;
  }
}

/** Kinds whose row says to call someone: owners and managers get the number as a tap-to-call link. */
export const CALL_BACK_KINDS: readonly NotificationKind[] = ["customer_replied", "caller_text_not_sent", "urgent_call"];

export function showsCallBack(kind: NotificationKind, phoneE164: string | null | undefined): phoneE164 is string {
  return Boolean(phoneE164) && CALL_BACK_KINDS.includes(kind);
}

// ---------------------------------------------------------------- time

/** "Just now", "5 min ago", "3 h ago", then the date. */
export function relativeTime(iso: string, now: Date, timeZone = "UTC"): string {
  const t = Date.parse(iso);
  if (Number.isNaN(t)) return "";
  const mins = Math.floor((now.getTime() - t) / 60_000);
  if (mins < 1) return "Just now";
  if (mins < 60) return `${mins} min ago`;
  const hours = Math.floor(mins / 60);
  if (hours < 24) return `${hours} h ago`;
  return new Intl.DateTimeFormat("en-US", { timeZone, month: "short", day: "numeric" }).format(new Date(t));
}

function dayKey(d: Date, timeZone: string): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone, year: "numeric", month: "2-digit", day: "2-digit" }).format(d);
}

/** "Today", "Yesterday", or "Thu, Dec 11" in the business time zone. */
export function dayLabel(iso: string, now: Date, timeZone: string): string {
  const d = new Date(iso);
  const key = dayKey(d, timeZone);
  if (key === dayKey(now, timeZone)) return "Today";
  if (key === dayKey(new Date(now.getTime() - 86_400_000), timeZone)) return "Yesterday";
  return new Intl.DateTimeFormat("en-US", { timeZone, weekday: "short", month: "short", day: "numeric" }).format(d);
}

/** Groups newest-first items by business day. Order inside and between groups is kept. */
export function groupByDay<T extends { createdAt: string }>(items: readonly T[], now: Date, timeZone: string): { label: string; items: T[] }[] {
  const groups: { label: string; items: T[] }[] = [];
  for (const item of items) {
    const label = dayLabel(item.createdAt, now, timeZone);
    const last = groups[groups.length - 1];
    if (last && last.label === label) last.items.push(item);
    else groups.push({ label, items: [item] });
  }
  return groups;
}

// ---------------------------------------------------------------- texts that did not go

/**
 * Why a text was not sent, in words an owner can act on. Covers the gate's reasons and the few the outbox adds.
 * Anything unknown gets a calm general sentence, never the raw code.
 */
const SKIP_TEXT: Readonly<Record<string, string>> = {
  not_allowed: "This text was not allowed to go out.",
  superseded: "A newer text replaced this one.",
  too_late: "It was too late to send this.",
  not_a_member: "This person is no longer on the team, so it was not sent.",
  bad_number: "The number cannot get texts.",
  no_consent: "The customer did not agree to texts.",
  opted_out: "The customer opted out of texts.",
  sender_not_ready: "Texts are not turned on for your business yet.",
  not_set_up: "Texts are not set up yet.",
  expired: "The text was too old to send.",
  quiet_hours: "The text waited for the morning.",
  email_not_set_up: "Email is not connected yet.",
};

export function skipReasonText(reason: string | null | undefined): string {
  if (!reason) return "This text was not sent.";
  return SKIP_TEXT[reason] ?? "This text was not sent.";
}

export type TextProgress = "waiting" | "held" | "sending" | "unknown" | "sent" | "delivered" | "undelivered" | "failed" | "skipped";

export interface TextLine {
  text: string;
  /** "good" for a sent text, "warn" when a person may need to call. */
  tone: "good" | "neutral" | "warn";
  /** Always false for a caller text: no Try again until a provider lookup exists. */
  tryAgain: false;
}

/** The text status line on a call. "Customer texted" only at sent or delivered. */
export function callTextLine(status: TextProgress, skipReason: string | null): TextLine {
  switch (status) {
    case "sent":
    case "delivered":
      return { text: "Customer texted", tone: "good", tryAgain: false };
    case "unknown":
      return { text: "May have been sent. Call the customer if you are not sure.", tone: "warn", tryAgain: false };
    case "skipped":
      return { text: skipReasonText(skipReason), tone: "warn", tryAgain: false };
    case "failed":
    case "undelivered":
      return { text: "The text did not reach the customer. Call them.", tone: "warn", tryAgain: false };
    case "held":
      return { text: "The text will go out in the morning.", tone: "neutral", tryAgain: false };
    default:
      return { text: "The text is waiting to be sent.", tone: "neutral", tryAgain: false };
  }
}

/** Owner alerts that did not arrive. Caller texts never offer Try again. */
export function deliveryTroubleText(channel: "email" | "sms", status: TextProgress, skipReason: string | null): string {
  if (status === "unknown") return channel === "sms" ? "This text may have been sent." : "This email may have been sent.";
  if (status === "skipped") return skipReasonText(skipReason);
  return channel === "sms" ? "The text did not reach you." : "The email did not reach you.";
}

export const TRY_AGAIN_SMS_WARNING = "This may send a second text.";

/** Try again is for the person's own alerts that failed, were undelivered or may have been sent. */
export function canTryAgain(delivery: { status: TextProgress; kind: "alert" | "verify_code" }): boolean {
  return delivery.kind === "alert" && (delivery.status === "failed" || delivery.status === "undelivered" || delivery.status === "unknown");
}

/**
 * The claim function skips a waiting text alert older than 6 hours and a waiting email alert whose ALERT is older than 24
 * hours (migration 20261213010000: an email is held to its alert's age, a text to its own). Try again puts the delivery back
 * to waiting, so past these limits the next claim would skip it: the button is not offered. Equal to the limit still goes out.
 */
export const TRY_AGAIN_MAX_AGE_HOURS = { sms: 6, email: 24 } as const;

/** `createdAt` is the delivery's for a text and the alert's for an email. */
export function tooOldToTryAgain(channel: "email" | "sms", createdAt: string, now: Date): boolean {
  return now.getTime() - Date.parse(createdAt) > TRY_AGAIN_MAX_AGE_HOURS[channel] * 3_600_000;
}
export const TOO_OLD_TO_TRY_AGAIN = "Too old to send again.";

// ---------------------------------------------------------------- the sender and email status lines

export type SenderStateCode = "not_set_up" | "pending" | "ready" | "suspended";

/** The four labels an owner sees (decision ruling 5). */
export const SENDER_LABEL: Readonly<Record<SenderStateCode, string>> = {
  not_set_up: "Texts not set up yet",
  pending: "Waiting for carrier approval, usually up to 5 business days",
  ready: "Texts on",
  suspended: "Texts paused by the carrier, contact us",
};

export function senderLabel(state: string | null | undefined): string {
  return SENDER_LABEL[(state ?? "not_set_up") as SenderStateCode] ?? SENDER_LABEL.not_set_up;
}

export function textsReady(state: string | null | undefined): boolean {
  return state === "ready";
}

export function emailStatusLine(connected: boolean): string {
  return connected ? "Email is on" : "Not connected yet";
}

export const EMAIL_FALLBACK_LINE = "If a text cannot reach you, we email you instead.";

// ---------------------------------------------------------------- owner phone proof

export const RESEND_WAIT_SECONDS = 30;

/** Whole seconds until Resend may be used again. Zero means it may. */
export function resendSecondsLeft(sentAtMs: number | null, nowMs: number): number {
  if (sentAtMs === null) return 0;
  return Math.max(0, Math.ceil(RESEND_WAIT_SECONDS - (nowMs - sentAtMs) / 1000));
}

/** Plain answers to "send me a code". `invalid_phone`, `stopped` and the like say the number cannot get texts. */
export function verifyStartError(code: string): string {
  switch (code) {
    case "stale_tenant":
      return STALE_TENANT_TEXT;
    case "invalid_phone":
      return "That number cannot get texts. Check it, or use a mobile number.";
    case "stopped":
      return "Texts to this number were stopped. Reply START to a text from us, then try again.";
    case "already_verified":
      return "This number is already on.";
    case "too_soon":
      return "A code was just sent. Wait a few seconds, then ask for another.";
    case "too_many":
      return "Too many codes were sent. Try again in an hour.";
    case "forbidden":
      return "Only owners and managers can turn on text alerts.";
    case "payment_required":
      return "Text alerts start once you've paid at Go live.";
    case "not_set_up":
      return SENDER_LABEL.not_set_up;
    default:
      return "We could not send a code. Try again.";
  }
}

export function verifyConfirmError(code: string, triesLeft?: number | null): string {
  switch (code) {
    case "stale_tenant":
      return STALE_TENANT_TEXT;
    case "wrong_code":
      return triesLeft != null && triesLeft > 0
        ? `That code is not right. ${triesLeft} ${triesLeft === 1 ? "try" : "tries"} left.`
        : "That code is not right.";
    case "expired":
      return "That code has expired. Ask for a new one.";
    case "too_many_tries":
      return "Too many wrong codes. Ask for a new one.";
    case "invalid":
      return "Enter the 6 digit code from the text.";
    case "no_code":
      return "There is no code waiting. Ask for a new one.";
    case "forbidden":
      return "Only owners and managers can turn on text alerts.";
    default:
      return "We could not check that code. Try again.";
  }
}

/** Plain words for a failed save. Never a raw database message. */
export function failureText(code: string): string {
  switch (code) {
    case "stale_tenant":
      return STALE_TENANT_TEXT;
    case "forbidden":
      return "You are not allowed to change that.";
    case "not_found":
      return "That alert is no longer there.";
    case "invalid_state":
      return "That alert cannot be sent again.";
    case "too_old":
      return TOO_OLD_TO_TRY_AGAIN;
    default:
      return "That change could not be saved. Try again.";
  }
}
