import { z } from "zod";
import { formatDateTime } from "@/lib/format";
import type { PlatformSecretName } from "@/server/config";
import type { SaveRefusal } from "./secrets";

/** Pure rules for /admin/keys (no I/O): what each provider card holds, what a stored value looks like, the go-live checklist. */

export type ProviderId = "stripe" | "twilio" | "phonic" | "google" | "resend" | "webpush";

export interface ProviderField {
  name: PlatformSecretName;
  label: string;
  hint: string;
  /** Rendered as a password input. Every value is write-only: the page never gets it back. */
  secret: boolean;
}
export interface ProviderDef {
  id: ProviderId;
  label: string;
  /** What Test connection needs set before it can run. */
  testNeeds: PlatformSecretName[];
  /** What the provider needs for the checklist to call it set. */
  required: PlatformSecretName[];
  /** What Test connection does, in words (always a read: it never charges, texts or calls). */
  testNote: string;
  fields: ProviderField[];
}

export const PROVIDERS: readonly ProviderDef[] = [
  {
    id: "stripe",
    label: "Stripe",
    testNeeds: ["STRIPE_SECRET_KEY"],
    required: ["STRIPE_SECRET_KEY", "STRIPE_WEBHOOK_SECRET"],
    testNote: "Reads the account the key belongs to. The webhook secret is proved by the first real event.",
    fields: [
      { name: "STRIPE_SECRET_KEY", label: "Secret key", hint: "Starts sk_test_ (rk_test_ for a restricted key). A live key is accepted in production only.", secret: true },
      { name: "STRIPE_WEBHOOK_SECRET", label: "Webhook signing secret", hint: "Starts whsec_. Shown once when you add the endpoint in Stripe.", secret: true },
    ],
  },
  {
    id: "twilio",
    label: "Twilio",
    testNeeds: ["TWILIO_ACCOUNT_SID", "TWILIO_AUTH_TOKEN"],
    required: ["TWILIO_ACCOUNT_SID", "TWILIO_AUTH_TOKEN", "TWILIO_PLATFORM_MESSAGING_SERVICE_SID"],
    testNote: "Reads the account. Nothing is sent. The Messaging Service id is only format-checked on save.",
    fields: [
      { name: "TWILIO_ACCOUNT_SID", label: "Account SID", hint: "Starts AC.", secret: true },
      { name: "TWILIO_AUTH_TOKEN", label: "Auth token", hint: "From the Twilio console. It also signs inbound text webhooks.", secret: true },
      { name: "TWILIO_PLATFORM_MESSAGING_SERVICE_SID", label: "Messaging Service SID", hint: "Starts MG. Sends owner alerts and sign-in codes.", secret: true },
    ],
  },
  {
    id: "phonic",
    label: "Phonic",
    testNeeds: ["PHONIC_API_KEY"],
    required: ["PHONIC_API_KEY", "PHONIC_WEBHOOK_SECRET"],
    testNote: "Lists your agents (a read). The webhook secret is proved by the first real call.",
    fields: [
      { name: "PHONIC_API_KEY", label: "API key", hint: "From the Phonic dashboard.", secret: true },
      { name: "PHONIC_WEBHOOK_SECRET", label: "Webhook secret", hint: "Starts whsec_. From the Phonic webhook page.", secret: true },
    ],
  },
  {
    id: "google",
    label: "Google Calendar",
    testNeeds: ["GOOGLE_CLIENT_ID", "GOOGLE_CLIENT_SECRET"],
    required: ["GOOGLE_CLIENT_ID", "GOOGLE_CLIENT_SECRET"],
    testNote: "Checks the format only. Nothing is sent to Google; the first Connect on a business proves it.",
    fields: [
      { name: "GOOGLE_CLIENT_ID", label: "OAuth client ID", hint: "Ends .apps.googleusercontent.com.", secret: false },
      { name: "GOOGLE_CLIENT_SECRET", label: "OAuth client secret", hint: "From the Google Cloud console.", secret: true },
    ],
  },
  {
    id: "resend",
    label: "Resend",
    testNeeds: ["RESEND_API_KEY"],
    required: ["RESEND_API_KEY", "EMAIL_FROM"],
    testNote: "Lists your sending domains (a read) and checks the sender address's domain is verified. Nothing is sent.",
    fields: [
      { name: "RESEND_API_KEY", label: "API key", hint: "Starts re_. A send-only key is fine.", secret: true },
      { name: "EMAIL_FROM", label: "Sender address", hint: "Name <address@domain>, on a domain verified in Resend.", secret: false },
    ],
  },
  {
    id: "webpush",
    label: "Push alerts",
    testNeeds: ["VAPID_PRIVATE_KEY"],
    required: ["VAPID_PRIVATE_KEY"],
    testNote: "Checks the key is a valid push key. Nothing is sent. Make one on your own machine with npx web-push generate-vapid-keys and paste only the private key. Use a different key for production.",
    fields: [
      { name: "VAPID_PRIVATE_KEY", label: "VAPID private key", hint: "Changing this key turns push alerts off on every device until each person turns them on again.", secret: true },
    ],
  },
];

const Status = z.object({
  ok: z.literal(true),
  secrets: z.array(z.object({ name: z.string(), last4: z.string(), updated_at: z.string(), updated_by_email: z.string().nullable() })),
  tests: z.array(z.object({ provider: z.string(), ok: z.boolean(), at: z.string() })),
});
export type KeysStatus = {
  secrets: { name: string; last4: string; updatedAt: string; by: string | null }[];
  tests: { provider: string; ok: boolean; at: string }[];
};

/** The answer of `platform_secrets_status`, or null for anything else (not_found, an error, a shape we do not know). */
export function parseKeysStatus(data: unknown): KeysStatus | null {
  const r = Status.safeParse(data);
  if (!r.success) return null;
  return {
    secrets: r.data.secrets.map((s) => ({ name: s.name, last4: s.last4, updatedAt: s.updated_at, by: s.updated_by_email })),
    tests: r.data.tests,
  };
}

export type FieldState = { kind: "stored"; last4: string; by: string | null; at: string } | { kind: "hosting" } | { kind: "unset" };

/** A stored value wins over hosting (the same order as getConfig). `hostingHas` says whether the environment holds the name. */
export function fieldState(name: string, status: KeysStatus, hostingHas: (name: string) => boolean): FieldState {
  const s = status.secrets.find((x) => x.name === name);
  if (s) return { kind: "stored", last4: s.last4, by: s.by, at: s.updatedAt };
  return hostingHas(name) ? { kind: "hosting" } : { kind: "unset" };
}

export function fieldStateText(state: FieldState): string {
  if (state.kind === "hosting") return "Set in hosting";
  if (state.kind === "unset") return "Not set";
  const who = state.by ? ` by ${state.by}` : "";
  return `Set · ends ${state.last4}${who} on ${formatDateTime(state.at, "UTC")} UTC`;
}

export const CLEAR_FAILED = "The value could not be cleared. Try again. If it keeps failing, check that every database migration has been applied.";

/** What the person is told when a save is refused. Never carries the value. */
export function saveMessage(reason: SaveRefusal | "forbidden"): string {
  switch (reason) {
    case "empty":
      return "Type a value first.";
    case "stripe_key":
      return "That is not a Stripe key this environment may use. Outside production only test keys (sk_test_ or rk_test_) are accepted.";
    case "format":
      return "That value does not look right for this field. Check the hint under it.";
    case "key_root":
      return "Set TOKEN_ENCRYPTION_KEY in hosting first (32 random bytes, base64). Keys are encrypted with it before they are stored.";
    case "forbidden":
    case "not_found":
      return "Your admin session has ended. Check your code again.";
    case "unknown_name":
      return "That field is not one this page can save.";
    default:
      return "The value could not be saved. Try again. If it keeps failing, check that every database migration has been applied.";
  }
}

// ---------------------------------------------------------------- the go-live checklist

export interface HostingFacts {
  appEnv: string;
  textsLive: string | undefined;
  appBaseUrl: string | undefined;
  keyRootValid: boolean;
  cronSecretSet: boolean;
  jobSecretSet: boolean;
  alertEmailSet: boolean;
}
export type CheckState = "ok" | "todo";
export interface CheckLine {
  label: string;
  state: CheckState;
  detail: string;
}

/** Each provider: set, set and tested, or not set. A test counts only when the status says it came after the latest save. */
export function providerChecks(status: KeysStatus, hostingHas: (name: string) => boolean): CheckLine[] {
  return PROVIDERS.map((p) => {
    const missing = p.required.filter((n) => fieldState(n, status, hostingHas).kind === "unset");
    if (missing.length > 0) return { label: p.label, state: "todo", detail: `Not set (${missing.length} of ${p.required.length} values missing)` };
    const test = status.tests.find((t) => t.provider === p.id);
    if (!test) return { label: p.label, state: "todo", detail: "Set, not tested yet" };
    return test.ok
      ? { label: p.label, state: "ok", detail: `Set and tested (${formatDateTime(test.at, "UTC")} UTC)` }
      : { label: p.label, state: "todo", detail: "Set, but the last test failed" };
  });
}

export function hostingChecks(h: HostingFacts): CheckLine[] {
  const yes = (ok: boolean, label: string, good: string, bad: string): CheckLine => ({ label, state: ok ? "ok" : "todo", detail: ok ? good : bad });
  return [
    yes(Boolean(h.appBaseUrl), "APP_BASE_URL", h.appBaseUrl ?? "", "Not set. Every address below is built from it, and Twilio signatures are checked against it."),
    yes(h.keyRootValid, "TOKEN_ENCRYPTION_KEY", "Valid (32 bytes)", "Missing or not 32 bytes of base64. Keys cannot be saved without it."),
    yes(h.cronSecretSet, "CRON_SECRET", "Set", "Not set. The hosting scheduler cannot call the job routes."),
    yes(h.jobSecretSet, "JOB_RUNNER_SECRET", "Set", "Not set. Jobs run by the database cannot call the app."),
    yes(h.alertEmailSet, "PLATFORM_ALERT_EMAIL", "Set", "Not set. Billing alerts are not emailed."),
  ];
}

/** Read-only: changing either is a hosting change on purpose (it is the approval for production effects). */
export function readOnlyLines(h: HostingFacts): { label: string; value: string }[] {
  return [
    { label: "APP_ENV", value: h.appEnv },
    { label: "TEXTS_LIVE", value: h.textsLive === "on" ? "on (texts are sent)" : "off (no text is sent)" },
  ];
}

export const MANUAL_STEPS: readonly string[] = [
  "Apply all database migrations before deploying this code. Without the platform_secrets table every provider path fails.",
  "Supabase Auth, custom SMTP: set it on the hosted project so invitations and sign-in links reach people outside your team.",
  "Vault job secrets: in the Supabase Vault, create oiee_job_base_url (this app's https address, no path) and oiee_job_runner_secret (the same value as JOB_RUNNER_SECRET); the scheduled jobs need both (see docs/09-operations.md).",
];
