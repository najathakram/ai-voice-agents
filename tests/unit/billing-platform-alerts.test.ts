import { describe, expect, it } from "vitest";
import type { EmailMessage, EmailProvider, EmailResult } from "@/integrations/email/provider";
import { notificationForAlert } from "@/modules/billing/notifier";
import { PLATFORM_ALERT_EMAIL_LIMIT, runPlatformAlertEmails, type PlatformAlertRow, type PlatformAlertStore } from "@/modules/billing/platform-alerts";

const TENANT = "11111111-1111-4111-8111-111111111111";
const row = (n: number, over: Partial<PlatformAlertRow> = {}): PlatformAlertRow => ({
  id: `00000000-0000-4000-8000-00000000000${n}`,
  kind: "billing_attention",
  tenantId: TENANT,
  dedupeKey: `alert:duplicate_payment:${n}`,
  createdAt: "2026-12-20T10:00:00+00:00",
  ...over,
});

/** A store that behaves like the table: marked rows no longer list. */
function fakeStore(rows: PlatformAlertRow[], markFails = false) {
  const delivered = new Set<string>();
  const kindsAsked: string[][] = [];
  const store: PlatformAlertStore = {
    listUndelivered: async (kinds, limit) => {
      kindsAsked.push([...kinds]);
      return rows.filter((r) => !delivered.has(r.dedupeKey)).slice(0, limit);
    },
    markDelivered: async (key) => {
      if (markFails) throw new Error("billing write failed");
      delivered.add(key);
    },
  };
  return { store, delivered, kindsAsked };
}

function fakeEmail(answer: EmailResult | ((m: EmailMessage) => EmailResult), configured = true) {
  const sent: EmailMessage[] = [];
  const email: EmailProvider = {
    configured: () => configured,
    send: async (m) => {
      sent.push(m);
      return typeof answer === "function" ? answer(m) : answer;
    },
  };
  return { email, sent };
}

const SENT: EmailResult = { kind: "sent", providerMessageId: "re_1" };
const TO = "admin@synthetic.test";

describe("platform billing alert emails", () => {
  it("new_business_paid is mailed to the staff: its kind is one the run asks for", async () => {
    const s = fakeStore([row(1, { kind: "new_business_paid", dedupeKey: `alert:new_business_paid:tenant_id=${TENANT}` })]);
    const m = fakeEmail(SENT);
    expect(await runPlatformAlertEmails({ store: s.store, email: m.email, to: TO })).toEqual({ sent: 1, failed: 0, configured: true });
    expect(s.kindsAsked[0]).toContain("new_business_paid");
    expect(m.sent[0]?.subject).toBe("oiee billing alert: new_business_paid");
  });

  it("service_after_lapse is mailed with the runbook line, so the staff know what to do", async () => {
    const s = fakeStore([row(1, { kind: "service_after_lapse", dedupeKey: `service_after_lapse:${TENANT}:2026-12-20` })]);
    const m = fakeEmail(SENT);
    await runPlatformAlertEmails({ store: s.store, email: m.email, to: TO });
    expect(s.kindsAsked[0]).toContain("service_after_lapse");
    expect(m.sent[0]?.text).toContain("docs/09-operations.md");
  });

  it("sends each undelivered row once with the row id as key, marks it delivered, and a second run sends nothing", async () => {
    const s = fakeStore([row(1), row(2, { tenantId: null, kind: "billing_job_stale", dedupeKey: "stale:1" })]);
    const m = fakeEmail(SENT);
    expect(await runPlatformAlertEmails({ store: s.store, email: m.email, to: TO })).toEqual({ sent: 2, failed: 0, configured: true });
    expect(m.sent.map((x) => x.idempotencyKey)).toEqual([row(1).id, row(2).id]);
    expect(m.sent.every((x) => x.to === TO)).toBe(true);
    expect([...s.delivered]).toEqual(["alert:duplicate_payment:1", "stale:1"]);
    expect(await runPlatformAlertEmails({ store: s.store, email: m.email, to: TO })).toEqual({ sent: 0, failed: 0, configured: true });
    expect(m.sent).toHaveLength(2);
  });

  it("the mail holds only the kind, the business id, the dedupe key and the time", async () => {
    const s = fakeStore([row(1)]);
    const m = fakeEmail(SENT);
    await runPlatformAlertEmails({ store: s.store, email: m.email, to: TO });
    const mail = m.sent[0]!;
    expect(mail.subject).toBe("oiee billing alert: billing_attention");
    expect(mail.text).toBe(`Billing alert: billing_attention\nBusiness: ${TENANT}\nDetail: alert:duplicate_payment:1\nRecorded: 2026-12-20T10:00:00+00:00`);
    expect(mail.html).toContain(TENANT);
  });

  it("a dispute mail says what to do, since there is a deadline", async () => {
    const { dedupeKey } = notificationForAlert("dispute_opened", { tenant_id: TENANT, charge_id: "ch_1", dispute_id: "dp_1" });
    const s = fakeStore([row(1, { dedupeKey })]);
    const m = fakeEmail(SENT);
    await runPlatformAlertEmails({ store: s.store, email: m.email, to: TO });
    expect(m.sent[0]!.text).toContain(
      "\nWhat to do: a customer disputed a payment. Open it in Stripe under Disputes (an inquiry shows under Transactions) and answer before the date shown there.",
    );
  });

  it.each<[string, string | null, string, string]>([
    [
      `inbox_dead:phonic:snapshot_rejected_23514:2026-12-20:${TENANT}`,
      TENANT,
      "A call or text could not be saved",
      "What to do: oiee stopped trying to save something for this business. In the Detail line, phonic means a call and twilio means a text. Look it up in the Phonic or Twilio dashboard for that day. If it is missing in oiee, tell the owner who called or wrote. There may be more than one: you get one mail for each business, cause and day.",
    ],
    [
      "inbox_dead:phonic:snapshot_rejected_23514:2026-12-20:many",
      null,
      "Calls or texts could not be saved for many businesses",
      "What to do: more than 5 businesses have the same problem today, so the cause is probably ours or the provider's. Check the provider in the Detail line first (phonic means calls, twilio means texts). The query in docs/09-operations.md, section 'Calls and texts that could not be saved', lists the businesses. No more mails come for this cause today.",
    ],
    [
      "inbox_dead:twilio:dead:2026-12-20",
      null,
      "A call or text matches no business",
      "What to do: in the Detail line, phonic means a call and twilio means a text. Check that the number or agent belongs to a business under /admin.",
    ],
    [
      "trigger_failed:calls_notify:42P01:2026-12-20",
      null,
      "An alert could not be created",
      "What to do: something happened that should have made an alert or a text, and that step failed. The change itself was saved. Send the step name and code in the Detail line to the developer today, and look at new calls and visits by hand until it is fixed.",
    ],
    [
      "phonic_lines_unread:2026-12-20",
      null,
      "Some lines of a call could not be read",
      "What to do: the call was saved, but one or more lines are missing from its transcript. Phonic may have changed its format. Send this mail to the developer today, and look at today's calls by hand until it is fixed. You get one mail a day for this.",
    ],
    [
      "billing_job_errors:2026-12-20",
      null,
      "The billing job had errors",
      "What to do: open /admin and read the billing lines. If the job ended well since then, it repaired itself and there is nothing to do. If not, a refund or a minute count may be stuck: check Stripe for refunds that did not go through and send this mail to the developer.",
    ],
  ])("a %s alert says in plain words what happened and what to do", async (dedupeKey, tenantId, title, todo) => {
    const s = fakeStore([row(1, { dedupeKey, tenantId })]);
    const m = fakeEmail(SENT);
    await runPlatformAlertEmails({ store: s.store, email: m.email, to: TO });
    expect(m.sent[0]!.subject).toBe(`oiee alert: ${title}`);
    expect(m.sent[0]!.text).toBe(`Alert: ${title}\nBusiness: ${tenantId ?? "none (platform-wide)"}\nDetail: ${dedupeKey}\nRecorded: 2026-12-20T10:00:00+00:00\n${todo}`);
  });

  it("asks only for kinds the platform admin is an audience for, never the owner-only ones", async () => {
    const s = fakeStore([]);
    await runPlatformAlertEmails({ store: s.store, email: fakeEmail(SENT).email, to: TO });
    const kinds = s.kindsAsked[0]!;
    expect(kinds).toEqual(expect.arrayContaining(["billing_attention", "billing_job_stale", "refund_failed", "overage_not_billed", "refund_proposed"]));
    // A kind the owner is told too has its own admin row: the owner's row (plain kind) is never taken by this mail.
    expect(kinds).toEqual(expect.arrayContaining(["platform_billing_lapsed"]));
    for (const owner of ["usage_80", "usage_100", "payment_failed", "setup_fee_refunded", "setup_fee_refund_closed", "billing_lapsed"]) expect(kinds).not.toContain(owner);
  });

  it("the mail names the kind the admin knows, not the row's own kind", async () => {
    const s = fakeStore([row(1, { kind: "refund_proposed", dedupeKey: "refund_proposed:x" })]);
    const m = fakeEmail(SENT);
    await runPlatformAlertEmails({ store: s.store, email: m.email, to: TO });
    expect(m.sent[0]!.subject).toBe("oiee billing alert: refund_proposed");
    expect(m.sent[0]!.text).toContain("Billing alert: refund_proposed\n");
  });

  it.each<[string, EmailResult]>([
    ["retryable", { kind: "retryable", code: "timeout" }],
    ["not_configured", { kind: "not_configured" }],
  ])("a %s answer leaves the row undelivered, stops this run, and is retried next run", async (_n, answer) => {
    const s = fakeStore([row(1), row(2)]);
    const bad = fakeEmail(answer);
    expect(await runPlatformAlertEmails({ store: s.store, email: bad.email, to: TO })).toEqual({ sent: 0, failed: 1, configured: true });
    expect(bad.sent).toHaveLength(1);
    expect(s.delivered.size).toBe(0);
    const good = fakeEmail(SENT);
    expect(await runPlatformAlertEmails({ store: s.store, email: good.email, to: TO })).toMatchObject({ sent: 2 });
    expect(good.sent.map((x) => x.idempotencyKey)).toEqual([row(1).id, row(2).id]);
  });

  it("a refused row is counted and left undelivered, and the next row is still sent", async () => {
    const s = fakeStore([row(1), row(2)]);
    const m = fakeEmail((x) => (x.idempotencyKey === row(1).id ? { kind: "rejected", code: "invalid_parameter" } : SENT));
    expect(await runPlatformAlertEmails({ store: s.store, email: m.email, to: TO })).toEqual({ sent: 1, failed: 1, configured: true });
    expect(m.sent).toHaveLength(2);
    expect([...s.delivered]).toEqual(["alert:duplicate_payment:2"]);
  });

  it("a send that went out but could not be marked is sent again with the same key", async () => {
    const s = fakeStore([row(1)], true);
    const m = fakeEmail(SENT);
    expect(await runPlatformAlertEmails({ store: s.store, email: m.email, to: TO })).toMatchObject({ sent: 0, failed: 1 });
    await runPlatformAlertEmails({ store: s.store, email: m.email, to: TO });
    expect(m.sent.map((x) => x.idempotencyKey)).toEqual([row(1).id, row(1).id]);
  });

  it("without an address or without the email key nothing is sent; waiting rows count one failure, no rows stay quiet", async () => {
    const s = fakeStore([row(1), row(2)]);
    const m = fakeEmail(SENT);
    expect(await runPlatformAlertEmails({ store: s.store, email: m.email, to: undefined })).toEqual({ sent: 0, failed: 2, configured: false });
    const off = fakeEmail(SENT, false);
    expect(await runPlatformAlertEmails({ store: s.store, email: off.email, to: TO })).toEqual({ sent: 0, failed: 2, configured: false });
    expect(m.sent).toHaveLength(0);
    expect(off.sent).toHaveLength(0);
    expect(s.delivered.size).toBe(0);
    const empty = fakeStore([]);
    expect(await runPlatformAlertEmails({ store: empty.store, email: m.email, to: undefined })).toEqual({ sent: 0, failed: 0, configured: false });
  });

  it("sends at most the per-run limit", async () => {
    const rows = Array.from({ length: PLATFORM_ALERT_EMAIL_LIMIT + 5 }, (_, i) => row(0, { id: `00000000-0000-4000-8000-0000000001${String(i).padStart(2, "0")}`, dedupeKey: `k${i}` }));
    const m = fakeEmail(SENT);
    const r = await runPlatformAlertEmails({ store: fakeStore(rows).store, email: m.email, to: TO });
    expect(r.sent).toBe(PLATFORM_ALERT_EMAIL_LIMIT);
  });
});
