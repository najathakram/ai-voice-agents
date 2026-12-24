import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { EmailProvider } from "@/integrations/email/provider";
import { createResendEmail } from "@/integrations/email/resend";
import { escapeHtml } from "@/lib/html-escape";
import { createServiceClient } from "@/server/supabase-admin";
import { adminRowKind, audienceFor, BILLING_NOTIFICATION_KINDS } from "./notifier";

/**
 * Platform admin billing alerts have no in-app channel, so they end as undelivered `billing_alerts` rows. The billing job and
 * the reconcile job (which raises billing_job_stale, so a dead billing job is mailed from there) email each such row to one
 * configured address (PLATFORM_ALERT_EMAIL) and mark it delivered on a definite "sent". Only the kinds the platform admin is
 * an audience for are sent: the owner's kinds are not (the billing job hands those to the owner and marks them). A kind both
 * are told (billing_lapsed; refund_proposed goes to the platform admin only) has an admin row of its own (adminRowKind), so this mail never marks the owner's. The row id is the idempotency key, so a
 * crash between sending and marking sends nothing twice for as long as the provider keeps the key (24 hours with Resend).
 * The mail holds the kind, the business id, the dedupe key and the time. The dedupe key is built only from kind words, our
 * own ids, Stripe ids and times (every builder was read), never a name, number, address or amount.
 */

/** Bounds one run: 15 minutes later the next run takes the next rows. */
export const PLATFORM_ALERT_EMAIL_LIMIT = 20;

const PLATFORM_KINDS = BILLING_NOTIFICATION_KINDS.filter((k) => audienceFor(k).includes("platform_admin")).map(adminRowKind);

const RUNBOOK = "docs/09-operations.md, section 'A lapsed or suspended business'";
/** Q104: days before staff may release the number of a business that is out of service. By hand only. */
export const NUMBER_RELEASE_DAYS = 14;

/** What staff do about a restore that did not work, by the reason code publishRelease gave. */
function restoreStep(reason: string): string {
  if (reason === "transfer_changed" || reason === "transfer_not_allowed") return "The transfer number is not the one last published: the owner publishes the receptionist from the app.";
  if (reason === "invalid_config") return "The stored receptionist no longer matches the current tools: the owner publishes it from the app.";
  if (reason === "tool_missing" || reason === "not_connected") return "Press Repair connection first on the business under /admin; if it still fails, the owner publishes from the app.";
  if (reason === "tool_conflict") return "A tool at Phonic with one of our names is of another type or points to another address. First check that no other environment (staging or production) uses the same Phonic organization, because it may need that tool. If none does, correct or delete the tool in the Phonic dashboard, then press Repair connection.";
  return "It is retried every 15 minutes; check the Phonic key on /admin/keys and the agent in the Phonic dashboard.";
}

/** The "what to do" lines of the service alerts; none for other kinds. */
function serviceLines(kind: string, dedupeKey: string): string[] {
  if (kind === "service_after_lapse") {
    return [`What to do: this business is suspended or lapsed and calls still arrive (callers hear the holding line). Ask them to turn call forwarding off. Follow ${RUNBOOK}.`];
  }
  if (kind === "service_switch_failed") {
    if (!dedupeKey.startsWith("service_switch_failed:restore:")) {
      // The agent was not seen off the holding line: it may have been switched by an earlier run.
      if (dedupeKey.endsWith(":unchecked")) {
        return [`What to do: the live agent could not be checked. If it was already switched, callers still hear the holding line; if not, it may still answer as before (its tools and texts are refused). This is retried every 15 minutes. Follow ${RUNBOOK}.`];
      }
      return [`What to do: the live agent could not be switched to the holding line, so it may still answer as before (its tools and texts are refused). Follow ${RUNBOOK}.`];
    }
    const reason = dedupeKey.split(":")[4] ?? "unexpected";
    return [
      "This business is back in service but its receptionist could not be restored, so callers may still hear the holding line.",
      `Reason: ${reason}`,
      `What to do: ${restoreStep(reason)} Follow ${RUNBOOK}.`,
    ];
  }
  if (kind !== "service_held") return [];
  // The key ends with the time the hold began.
  const since = Date.parse(dedupeKey.split(":").slice(2).join(":"));
  const release = Number.isFinite(since) ? new Date(since + NUMBER_RELEASE_DAYS * 86_400_000).toISOString().slice(0, 10) : `${NUMBER_RELEASE_DAYS} days after this alert`;
  return [
    "This business is out of service: callers hear the holding line only, nothing about the call is kept but a count, and no texts go out.",
    "Step 1: check the business and its subscription; tell the owner.",
    "Step 2: have the owner turn call forwarding off at their carrier and confirm it with a test call.",
    `Step 3: not before ${release}, and only once forwarding is confirmed off, release the phone number by hand. It is never released automatically.`,
    `Details: ${RUNBOOK}.`,
  ];
}

const RECORDING_REFUSAL_LINE =
  "What to do: a caller refused the recording and it may not have been saved. Follow docs/09-operations.md, section 'A refused recording was not saved'.";

/** The recording job's key for a delete still failing (Q88), or one it will not make because it cannot tell (Q124). */
const STUCK_DELETE_LINE =
  "What to do: a recording delete has not gone through. Follow docs/09-operations.md, section 'A refused recording was not saved', the ':delete' paragraph.";

/** Q141: a dispute has an answer deadline, so the mail says where to answer it. */
const DISPUTE_LINE =
  "What to do: a customer disputed a payment. Open it in Stripe under Disputes (an inquiry shows under Transactions) and answer before the date shown there.";

/** Alerts that say in plain words what happened and what to do, told apart by the start of the key. */
function attentionNote(row: PlatformAlertRow): { title: string; todo: string } | null {
  const key = row.dedupeKey;
  if (key.startsWith("inbox_dead:")) {
    if (key.endsWith(":many")) {
      return {
        title: "Calls or texts could not be saved for many businesses",
        todo: "What to do: more than 5 businesses have the same problem today, so the cause is probably ours or the provider's. Check the provider in the Detail line first (phonic means calls, twilio means texts). The query in docs/09-operations.md, section 'Calls and texts that could not be saved', lists the businesses. No more mails come for this cause today.",
      };
    }
    if (row.tenantId) {
      return {
        title: "A call or text could not be saved",
        todo: "What to do: oiee stopped trying to save something for this business. In the Detail line, phonic means a call and twilio means a text. Look it up in the Phonic or Twilio dashboard for that day. If it is missing in oiee, tell the owner who called or wrote. There may be more than one: you get one mail for each business, cause and day.",
      };
    }
    return {
      title: "A call or text matches no business",
      todo: "What to do: in the Detail line, phonic means a call and twilio means a text. Check that the number or agent belongs to a business under /admin.",
    };
  }
  if (key.startsWith("trigger_failed:")) {
    return {
      title: "An alert could not be created",
      todo: "What to do: something happened that should have made an alert or a text, and that step failed. The change itself was saved. Send the step name and code in the Detail line to the developer today, and look at new calls and visits by hand until it is fixed.",
    };
  }
  if (key.startsWith("billing_job_errors:")) {
    return {
      title: "The billing job had errors",
      todo: "What to do: open /admin and read the billing lines. If the job ended well since then, it repaired itself and there is nothing to do. If not, a refund or a minute count may be stuck: check Stripe for refunds that did not go through and send this mail to the developer.",
    };
  }
  if (key.startsWith("phonic_lines_unread:")) {
    return {
      title: "Some lines of a call could not be read",
      todo: "What to do: the call was saved, but one or more lines are missing from its transcript. Phonic may have changed its format. Send this mail to the developer today, and look at today's calls by hand until it is fixed. You get one mail a day for this.",
    };
  }
  return null;
}

export interface PlatformAlertRow {
  id: string;
  kind: string;
  tenantId: string | null;
  dedupeKey: string;
  createdAt: string;
}

export interface PlatformAlertStore {
  /** Oldest first. */
  listUndelivered(kinds: readonly string[], limit: number): Promise<PlatformAlertRow[]>;
  markDelivered(dedupeKey: string): Promise<void>;
}

export function createPlatformAlertStore(client: SupabaseClient = createServiceClient()): PlatformAlertStore {
  return {
    async listUndelivered(kinds, limit) {
      const query = client.from("billing_alerts").select("id, kind, tenant_id, dedupe_key, created_at").is("delivered_at", null).in("kind", [...kinds]);
      const { data, error } = await query.order("created_at").limit(limit);
      if (error) throw new Error("billing read failed");
      return ((data ?? []) as Array<{ id: string; kind: string; tenant_id: string | null; dedupe_key: string; created_at: string }>).map(
        (r) => ({ id: r.id, kind: r.kind, tenantId: r.tenant_id, dedupeKey: r.dedupe_key, createdAt: r.created_at }),
      );
    },
    async markDelivered(dedupeKey) {
      const { error } = await client.rpc("billing_alert_mark_delivered", { p_dedupe_key: dedupeKey });
      if (error) throw new Error("billing write failed");
    },
  };
}

export interface PlatformEmailSummary {
  sent: number;
  /** Rows that could not be sent or marked this run (or, when not configured, rows left waiting): they stay undelivered. */
  failed: number;
  /** False when the address or the email key is missing: nothing was sent. */
  configured: boolean;
}

export async function runPlatformAlertEmails(deps: {
  store: PlatformAlertStore;
  email: EmailProvider;
  /** PLATFORM_ALERT_EMAIL. */
  to: string | undefined;
}): Promise<PlatformEmailSummary> {
  const rows = await deps.store.listUndelivered(PLATFORM_KINDS, PLATFORM_ALERT_EMAIL_LIMIT);
  // Nothing can go out: say so as a failure only when something is waiting, so an unused feature stays quiet.
  if (!deps.to || !deps.email.configured()) return { sent: 0, failed: rows.length, configured: false };
  const summary: PlatformEmailSummary = { sent: 0, failed: 0, configured: true };
  for (const row of rows) {
    const kind = row.kind.replace(/^platform_/, "");
    // Q124: the delete alert shares the refusal's kind; its key ends ":delete" and it says what it is.
    const stuckDelete = kind === "recording_refusal_not_saved" && row.dedupeKey.endsWith(":delete");
    const note = attentionNote(row);
    const title = note?.title ?? (stuckDelete ? "a recording delete has not gone through" : kind);
    const head = note ? "Alert" : "Billing alert";
    const lines = [
      `${head}: ${title}`,
      `Business: ${row.tenantId ?? "none (platform-wide)"}`,
      `Detail: ${row.dedupeKey}`,
      `Recorded: ${row.createdAt}`,
      ...serviceLines(kind, row.dedupeKey),
      ...(row.dedupeKey.startsWith("alert:dispute_opened:") ? [DISPUTE_LINE] : []),
      ...(kind === "recording_refusal_not_saved" ? [stuckDelete ? STUCK_DELETE_LINE : RECORDING_REFUSAL_LINE] : []),
      ...(note ? [note.todo] : []),
    ];
    const result = await deps.email.send({
      to: deps.to,
      subject: `oiee ${head.toLowerCase()}: ${title}`,
      text: lines.join("\n"),
      html: lines.map((l) => `<p>${escapeHtml(l)}</p>`).join(""),
      idempotencyKey: row.id,
    });
    if (result.kind !== "sent") {
      summary.failed += 1;
      // A refused message is about this row (go on to the next); a rate limit, an outage or a missing key hits every row alike.
      if (result.kind === "rejected") continue;
      break;
    }
    try {
      await deps.store.markDelivered(row.dedupeKey);
      summary.sent += 1;
    } catch {
      // Sent but not marked: the next run sends the same key, which the provider answers without a second email.
      summary.failed += 1;
      break;
    }
  }
  return summary;
}

/** The job routes' one wiring of the above: the service client, Resend from the environment, the configured address. */
export function createPlatformAlertEmailer(
  client: SupabaseClient,
  env: { RESEND_API_KEY?: string; EMAIL_FROM?: string; PLATFORM_ALERT_EMAIL?: string },
): () => Promise<PlatformEmailSummary> {
  return () =>
    runPlatformAlertEmails({
      store: createPlatformAlertStore(client),
      email: createResendEmail({ apiKey: env.RESEND_API_KEY, from: env.EMAIL_FROM }),
      to: env.PLATFORM_ALERT_EMAIL,
    });
}
