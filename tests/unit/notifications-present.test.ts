import { describe, expect, it } from "vitest";
import { renderEmail } from "@/modules/notifications/templates";
import {
  BELL_REFRESH_MS,
  TOO_OLD_TO_TRY_AGAIN,
  failureText,
  KIND_INFO,
  NOTIFICATION_KINDS,
  SENDER_LABEL,
  TRY_AGAIN_SMS_WARNING,
  bellAnnouncement,
  bellButtonName,
  bellCountLabel,
  callAlertReason,
  CALL_ALERT_LINE,
  callTextLine,
  canTryAgain,
  tooOldToTryAgain,
  dayLabel,
  deliveryTroubleText,
  emailStatusLine,
  groupByDay,
  notificationLine,
  relativeTime,
  resendSecondsLeft,
  showsCallBack,
  senderLabel,
  skipReasonText,
  subjectHref,
  verifyConfirmError,
  verifyStartError,
} from "@/modules/notifications/present";
import { TEXT_SKIP_REASONS } from "@/modules/texts/types";

const DASHES = /[–—]/;
const JARGON = /10dlc|campaign|brand|messaging service|twilio|a2p|sid\b/i;

/** Every sentence the screens can show without a variable in it. */
function allCopy(): string[] {
  const out: string[] = [];
  for (const k of NOTIFICATION_KINDS) out.push(KIND_INFO[k].name, KIND_INFO[k].sentence, KIND_INFO[k].line);
  out.push(...Object.values(SENDER_LABEL), TRY_AGAIN_SMS_WARNING, emailStatusLine(true), emailStatusLine(false));
  for (const r of TEXT_SKIP_REASONS) out.push(skipReasonText(r));
  out.push(skipReasonText(null), skipReasonText("something_new"), skipReasonText("not_a_member"));
  for (const c of ["invalid_phone", "stopped", "already_verified", "too_soon", "too_many", "forbidden", "payment_required", "other"]) out.push(verifyStartError(c));
  for (const c of ["wrong_code", "expired", "too_many_tries", "no_code", "invalid", "forbidden", "other"]) out.push(verifyConfirmError(c, 2));
  for (const s of ["waiting", "held", "sending", "unknown", "sent", "delivered", "undelivered", "failed", "skipped"] as const) out.push(callTextLine(s, "bad_number").text);
  return out;
}

describe("bell count", () => {
  it("caps at 9+", () => {
    expect(bellCountLabel(0)).toBe("");
    expect(bellCountLabel(1)).toBe("1");
    expect(bellCountLabel(9)).toBe("9");
    expect(bellCountLabel(10)).toBe("9+");
    expect(bellCountLabel(250)).toBe("9+");
  });
  it("names the bell with its visible words first (label-content-name-mismatch)", () => {
    expect(bellButtonName(0)).toBe("Alerts");
    expect(bellButtonName(3)).toBe("Alerts 3 unread");
    expect(bellButtonName(12)).toBe("Alerts 9+ unread");
    // axe compares the visible "Alerts" + count with the name: the name must contain both in that order.
    expect(bellButtonName(3)).toContain(`Alerts ${bellCountLabel(3)}`);
  });
  it("announces the real number politely, not the cap", () => {
    expect(bellAnnouncement(0)).toBe("No unread alerts");
    expect(bellAnnouncement(1)).toBe("1 unread alert");
    expect(bellAnnouncement(12)).toBe("12 unread alerts");
  });
  it("refreshes every 60 seconds", () => {
    expect(BELL_REFRESH_MS).toBe(60_000);
  });
});

describe("skip reasons in plain words", () => {
  it("maps every skip reason the gate can store, with no jargon", () => {
    for (const r of TEXT_SKIP_REASONS) {
      const text = skipReasonText(r);
      expect(text, r).not.toBe("This text was not sent.");
      expect(text, r).not.toMatch(JARGON);
      expect(text, r).not.toContain("_");
    }
  });
  it("words too_late and not_a_member so they read right for an email as well as a text", () => {
    expect(skipReasonText("too_late")).not.toMatch(/text/i);
    expect(skipReasonText("not_a_member")).toBe("This person is no longer on the team, so it was not sent.");
  });
  it("gives an unknown reason a calm sentence, never the raw code", () => {
    expect(skipReasonText("brand_new_code")).toBe("This text was not sent.");
    expect(skipReasonText(null)).toBe("This text was not sent.");
  });
  it("names the sender states with the four labels and no carrier terms", () => {
    expect(senderLabel("not_set_up")).toBe("Texts not set up yet");
    expect(senderLabel("pending")).toBe("Waiting for carrier approval, usually up to 5 business days");
    expect(senderLabel("ready")).toBe("Texts on");
    expect(senderLabel("suspended")).toBe("Texts paused by the carrier, contact us");
    expect(senderLabel(null)).toBe("Texts not set up yet");
    expect(senderLabel("odd")).toBe("Texts not set up yet");
  });
  it("10DLC, campaign, brand and Messaging Service appear nowhere in the copy", () => {
    for (const text of allCopy()) expect(text).not.toMatch(JARGON);
  });
  it("uses no en or em dashes anywhere", () => {
    for (const text of allCopy()) expect(text).not.toMatch(DASHES);
    for (const k of NOTIFICATION_KINDS) expect(notificationLine(k, "gas_smell", 2)).not.toMatch(DASHES);
  });
});

describe("the text status on a call", () => {
  it("says Customer texted only at sent or delivered", () => {
    for (const s of ["sent", "delivered"] as const) expect(callTextLine(s, null).text).toBe("Customer texted");
    for (const s of ["waiting", "held", "sending", "unknown", "undelivered", "failed", "skipped"] as const) {
      expect(callTextLine(s, "no_consent").text).not.toBe("Customer texted");
    }
  });
  it("shows the skip reason in plain words when the text was skipped", () => {
    expect(callTextLine("skipped", "opted_out").text).toBe("The customer opted out of texts.");
    expect(callTextLine("skipped", "no_consent").text).toBe("The customer did not agree to texts.");
  });
  it("unknown shows May have been sent and never offers Try again", () => {
    const line = callTextLine("unknown", null);
    expect(line.text).toBe("May have been sent. Call the customer if you are not sure.");
    expect(line.tryAgain).toBe(false);
    for (const s of ["waiting", "held", "sending", "unknown", "sent", "delivered", "undelivered", "failed", "skipped"] as const) {
      expect(callTextLine(s, null).tryAgain).toBe(false);
    }
  });
});

describe("the owner's billing notices", () => {
  const mail = (k: "billing_lapsed" | "refund_proposed" | "setup_fee_refunded") => renderEmail(k, { businessName: "Northside Plumbing", link: "https://app.example.test/notifications" });
  it("a refund that is only proposed never says it was or will be paid", () => {
    const words = [KIND_INFO.refund_proposed.name, KIND_INFO.refund_proposed.sentence, KIND_INFO.refund_proposed.line, mail("refund_proposed").subject, mail("refund_proposed").text].join(" ");
    expect(words).toContain("Nothing has been refunded yet.");
    expect(mail("refund_proposed").text).toContain("You can see the result on your Billing page.");
    expect(KIND_INFO.refund_proposed.sentence).toContain("You can see the result on your Billing page.");
    expect(words).not.toMatch(/will let you know/i);
    expect(words).not.toMatch(/will be refunded|we refunded|was refunded|is on its way|coming back/i);
  });
  it("the refund paid and the plan that is not active say what happened, with no amount", () => {
    expect(KIND_INFO.setup_fee_refunded.line).toBe("We refunded your setup fee");
    expect(mail("setup_fee_refunded").text).toContain("We refunded your setup fee. Banks usually show refunds within 5 to 10 business days.");
    expect(mail("billing_lapsed").text).toContain("Your payment is overdue or your plan has ended.");
    for (const k of ["billing_lapsed", "refund_proposed", "setup_fee_refunded"] as const) {
      expect(`${KIND_INFO[k].sentence} ${mail(k).text}`).not.toMatch(/[$]|\d+\s*(dollars|cents|usd)/i);
      expect(mail(k).text).toContain("https://app.example.test/notifications");
    }
  });
});

describe("a Try again that the database refused as too old", () => {
  it("says the existing line", () => {
    expect(failureText("too_old")).toBe("Too old to send again.");
    expect(failureText("too_old")).toBe(TOO_OLD_TO_TRY_AGAIN);
  });
});

describe("Try again on owner alerts", () => {
  it("is offered for failed, undelivered and may-have-been-sent alerts only", () => {
    for (const status of ["failed", "undelivered", "unknown"] as const) expect(canTryAgain({ status, kind: "alert" })).toBe(true);
    for (const status of ["waiting", "held", "sending", "sent", "delivered", "skipped"] as const) expect(canTryAgain({ status, kind: "alert" })).toBe(false);
  });
  it("is not offered once the claim would skip it: texts after 6 hours, emails after 24 hours of the alert's age, the limit itself still goes", () => {
    const now = new Date("2026-12-20T12:00:00.000Z");
    const ago = (ms: number) => new Date(now.getTime() - ms).toISOString();
    const H = 3_600_000;
    expect(tooOldToTryAgain("sms", ago(6 * H), now)).toBe(false);
    expect(tooOldToTryAgain("sms", ago(6 * H + 1), now)).toBe(true);
    expect(tooOldToTryAgain("email", ago(24 * H), now)).toBe(false);
    expect(tooOldToTryAgain("email", ago(24 * H + 1), now)).toBe(true);
    expect(tooOldToTryAgain("email", ago(7 * H), now)).toBe(false);
    expect(tooOldToTryAgain("sms", ago(7 * H), now)).toBe(true);
  });
  it("is never offered for the code that proves a phone", () => {
    expect(canTryAgain({ status: "failed", kind: "verify_code" })).toBe(false);
  });
  it("carries the second text warning for a text", () => {
    expect(TRY_AGAIN_SMS_WARNING).toBe("This may send a second text.");
    expect(deliveryTroubleText("sms", "unknown", null)).toBe("This text may have been sent.");
    expect(deliveryTroubleText("email", "failed", null)).toBe("The email did not reach you.");
  });
});

describe("rows", () => {
  it("names the fixed urgent reason and the number of times", () => {
    expect(notificationLine("urgent_call", "gas_smell")).toBe("Urgent call: gas smell reported");
    expect(notificationLine("urgent_call", null)).toBe("Urgent call");
    expect(notificationLine("call_needs_you", null, 3)).toBe("A call needs you (3 times)");
  });
  it("has a name, a sentence and a line for every kind", () => {
    for (const k of NOTIFICATION_KINDS) {
      const i = KIND_INFO[k];
      expect(i.name.length).toBeGreaterThan(0);
      expect(i.sentence.endsWith(".")).toBe(true);
      expect(i.line.length).toBeGreaterThan(0);
    }
  });
  it("opens a call page for a call and Customers for a lead", () => {
    expect(subjectHref("call", "abc")).toBe("/calls/abc");
    expect(subjectHref("lead", "x")).toBe("/customers");
    expect(subjectHref("appointment", "x")).toBe("/appointments");
    expect(subjectHref("system", null)).toBeNull();
    // A live urgent call has no call row yet: it opens Today.
    expect(subjectHref("call", null)).toBe("/");
  });
  it("opens the customer of a job and the visit on its own day (Q84)", () => {
    expect(subjectHref("lead", "job1", { contactId: "c1", visitAt: null, timeZone: "UTC" })).toBe("/customers?c=c1&j=job1");
    // 02:00 UTC on Dec 14 is still Dec 13 in Chicago: the visit is looked up on the day the business sees.
    expect(subjectHref("appointment", "v1", { contactId: null, visitAt: "2026-12-14T02:00:00Z", timeZone: "America/Chicago" })).toBe("/appointments?view=week&date=2026-12-13&v=v1");
    expect(subjectHref("appointment", "v1", { contactId: null, visitAt: null, timeZone: "UTC" })).toBe("/appointments");
  });
  it("counts the plan in minutes, as Billing does (Q83 M8)", () => {
    for (const k of ["usage_80", "usage_100"] as const) {
      expect(KIND_INFO[k].sentence).toMatch(/minutes\.$/);
      expect(KIND_INFO[k].sentence).not.toMatch(/calls/);
    }
  });
  it("shows relative time, then the date", () => {
    const now = new Date("2026-12-11T15:00:00Z");
    expect(relativeTime("2026-12-11T14:59:40Z", now)).toBe("Just now");
    expect(relativeTime("2026-12-11T14:55:00Z", now)).toBe("5 min ago");
    expect(relativeTime("2026-12-11T12:00:00Z", now)).toBe("3 h ago");
    expect(relativeTime("2026-12-08T12:00:00Z", now, "America/New_York")).toBe("Dec 8");
  });
  it("groups by business day in the business time zone", () => {
    const now = new Date("2026-12-11T15:00:00Z");
    const tz = "America/New_York";
    expect(dayLabel("2026-12-11T14:00:00Z", now, tz)).toBe("Today");
    // 02:00 UTC on Dec 11 is still the evening of Dec 10 in New York.
    expect(dayLabel("2026-12-11T02:00:00Z", now, tz)).toBe("Yesterday");
    expect(dayLabel("2026-12-08T17:00:00Z", now, tz)).toBe("Tue, Dec 8");
    const groups = groupByDay(
      [{ createdAt: "2026-12-11T14:00:00Z" }, { createdAt: "2026-12-11T13:00:00Z" }, { createdAt: "2026-12-10T15:00:00Z" }],
      now,
      tz,
    );
    expect(groups.map((g) => [g.label, g.items.length])).toEqual([["Today", 2], ["Yesterday", 1]]);
  });
});

describe("call back links", () => {
  it("show the number on kinds that say to call, and only when there is one", () => {
    expect(showsCallBack("customer_replied", "+15125550143")).toBe(true);
    expect(showsCallBack("caller_text_not_sent", "+15125550143")).toBe(true);
    expect(showsCallBack("urgent_call", "+15125550143")).toBe(true);
    expect(showsCallBack("urgent_call", null)).toBe(false);
    expect(showsCallBack("payment_failed", "+15125550143")).toBe(false);
  });
});

describe("phone proof", () => {
  it("allows a resend only after 30 seconds", () => {
    expect(resendSecondsLeft(null, 1_000)).toBe(0);
    expect(resendSecondsLeft(1_000, 1_000)).toBe(30);
    expect(resendSecondsLeft(1_000, 11_000)).toBe(20);
    expect(resendSecondsLeft(1_000, 31_000)).toBe(0);
    expect(resendSecondsLeft(1_000, 99_000)).toBe(0);
  });
  it("says in plain words when a number cannot get texts", () => {
    expect(verifyStartError("invalid_phone")).toBe("That number cannot get texts. Check it, or use a mobile number.");
    expect(verifyStartError("stopped")).toContain("START");
  });
  it("tells an unpaid business when text alerts start", () => {
    expect(verifyStartError("payment_required")).toBe("Text alerts start once you've paid at Go live.");
  });
  it("counts the tries left", () => {
    expect(verifyConfirmError("wrong_code", 2)).toBe("That code is not right. 2 tries left.");
    expect(verifyConfirmError("wrong_code", 1)).toBe("That code is not right. 1 try left.");
    expect(verifyConfirmError("wrong_code", 0)).toBe("That code is not right.");
  });
  it("keeps the honest email status", () => {
    expect(emailStatusLine(false)).toBe("Not connected yet");
  });
});

describe("why a call alert was raised", () => {
  const call = (status: string, disposition: string, followUpStatus = "none") => ({ status, disposition, followUpStatus });
  it("reads the reason the database trigger used", () => {
    expect(callAlertReason(call("failed", "unknown"))).toBe("failed");
    expect(callAlertReason(call("completed", "callback_requested"))).toBe("callback");
    expect(callAlertReason(call("completed", "lead_captured"))).toBe("lead");
    expect(callAlertReason(call("completed", "booking_pending"))).toBe("booking_pending");
    expect(callAlertReason(call("completed", "transferred", "needs_action"))).toBe("transfer_check");
  });
  it("gives no reason when the call no longer says one", () => {
    expect(callAlertReason(call("completed", "booked"))).toBeNull();
    expect(callAlertReason(call("completed", "transferred", "none"))).toBeNull();
    expect(callAlertReason(call("in_progress", "callback_requested"))).toBeNull();
  });
  it("the row says the real reason, and the old words stay as the fallback", () => {
    expect(notificationLine("call_needs_you", null, 1, "failed")).toBe("A call failed before it finished");
    expect(notificationLine("call_needs_you", null, 2, "lead")).toBe(`${CALL_ALERT_LINE.lead} (2 times)`);
    expect(notificationLine("call_needs_you", null, 1, null)).toBe("A call needs you");
    expect(notificationLine("call_needs_you", null)).toBe("A call needs you");
    expect(notificationLine("new_job", null, 1, "failed")).toBe("A new job came in");
  });
  it("every reason has its own line, and only the callback reason says call back", () => {
    const lines = Object.values(CALL_ALERT_LINE);
    expect(new Set(lines).size).toBe(lines.length);
    expect(Object.entries(CALL_ALERT_LINE).filter(([, l]) => /call back/i.test(l)).map(([k]) => k)).toEqual(["callback"]);
  });
  it("the email subject and body say the reason, carry no caller details, and fall back", () => {
    const ctx = { businessName: "Northside Plumbing", link: "https://app.example.test/calls/c1", firstName: "Pat", callbackE164: "+15125550142" };
    for (const r of Object.keys(CALL_ALERT_LINE) as (keyof typeof CALL_ALERT_LINE)[]) {
      const m = renderEmail("call_needs_you", { ...ctx, callReason: r });
      expect(m.subject).toBe(CALL_ALERT_LINE[r]);
      expect(m.text).toContain(CALL_ALERT_LINE[r]);
      expect(m.text).not.toContain("555");
    }
    const fallback = renderEmail("call_needs_you", ctx);
    expect(fallback.subject).toBe("A call needs you");
    expect(renderEmail("call_needs_you", { ...ctx, callReason: null })).toEqual(fallback);
    expect(renderEmail("new_job", { ...ctx, callReason: "failed" }).subject).toBe("A new job came in from a call");
  });
});

describe("visit and calendar words", () => {
  const ctx = { businessName: "Northside Plumbing", link: null };
  it("a visit that needs checking never says it is not on the calendar", () => {
    const m = renderEmail("booking_not_confirmed", ctx);
    expect(m.subject).toBe("A visit needs checking");
    expect(m.text).toBe(
      "Northside Plumbing\n\nWe could not confirm a visit with Google Calendar, so it may or may not be on your calendar. Open it and check. If the customer is waiting for an answer, please call them.",
    );
    expect(notificationLine("booking_not_confirmed", null)).toBe("A visit needs checking");
  });
  it("the pending visit call alert carries the next step", () => {
    const m = renderEmail("call_needs_you", { ...ctx, callReason: "booking_pending" });
    expect(m.subject).toBe("A caller asked for a visit that is not confirmed yet");
    expect(m.text).toBe(
      "Northside Plumbing\n\nA caller asked for a visit that is not confirmed yet. Look at it in Appointments in an hour. If it says Needs checking, please call the customer.",
    );
  });
  it("a calendar that stopped working says how to fix it, without claiming it is disconnected", () => {
    const m = renderEmail("calendar_disconnected", ctx);
    expect(m.subject).toBe("Your calendar stopped working");
    expect(m.text).toBe(
      "Northside Plumbing\n\noiee cannot use your Google Calendar right now, so new visits may not be confirmed. An owner can fix this: open Settings, then Scheduling, and press Reconnect, or Check now if that is what you see. If it still does not work an hour later, contact us.",
    );
    expect(notificationLine("calendar_disconnected", null)).toBe("Your calendar is not working");
  });
});

describe("urgent_call settings sentence", () => {
  it("says the safety-word check can mark a call urgent and can miss things", () => {
    expect(KIND_INFO.urgent_call.sentence).toBe(
      "A caller reports a gas smell, a carbon monoxide alarm or an emergency, or is waiting on a booking. We also mark a call urgent if the caller said words like gas leak or fire and your receptionist missed it. This check can miss things, so look through your calls too.",
    );
  });
});
