import "server-only";
import { z } from "zod";

/**
 * Server-only configuration. Never import from client components; the
 * `server-only` import makes that a build error. Values are never logged:
 * validation errors report variable names only.
 */
const optionalSecret = z.string().min(1).optional();

const ServerEnvSchema = z.object({
  APP_ENV: z.enum(["local", "test", "staging", "production"]).default("local"),
  SUPABASE_SERVICE_ROLE_KEY: z.string().min(1),
  PHONIC_API_KEY: optionalSecret,
  /** Test seam: where the Phonic client sends requests. Unset means the real API. */
  PHONIC_BASE_URL: z.preprocess((v) => (v === "" ? undefined : v), z.url().optional()),
  PHONIC_WEBHOOK_SECRET: optionalSecret,
  TWILIO_ACCOUNT_SID: optionalSecret,
  TWILIO_AUTH_TOKEN: optionalSecret,
  STRIPE_SECRET_KEY: optionalSecret,
  STRIPE_WEBHOOK_SECRET: optionalSecret,
  GOOGLE_CLIENT_ID: optionalSecret,
  GOOGLE_CLIENT_SECRET: optionalSecret,
  /** 32 random bytes, base64. Encrypts calendar OAuth tokens (AES-256-GCM) before they reach the database. */
  TOKEN_ENCRYPTION_KEY: optionalSecret,
  RESEND_API_KEY: optionalSecret,
  /** `Name <address@domain>` on a domain verified in Resend. Without it email stays "not connected". */
  EMAIL_FROM: optionalSecret,
  /** Web push signing key (URL-safe base64, 32 bytes). The public key is derived from it. Entered on /admin/keys. */
  VAPID_PRIVATE_KEY: optionalSecret,
  /** Where platform admin billing alerts are emailed (one address). Unset: nothing is sent and the alerts stay undelivered. An empty value counts as unset. Not parsed as an address: a typo must not stop the app, and the provider refuses it (the alert then shows as failed). */
  PLATFORM_ALERT_EMAIL: z.preprocess((v) => (v === "" ? undefined : v), z.string().optional()),
  /** Public origin of the app (https://host, no path, no trailing slash). Builds links in invitation, sign-in and other
   * emails and texts, and the Twilio webhook URLs that are signed. An empty value counts as unset. */
  APP_BASE_URL: z.preprocess((v) => (v === "" ? undefined : v), z.url().optional()),
  /** Messaging Service that sends owner alerts and verification codes. */
  TWILIO_PLATFORM_MESSAGING_SERVICE_SID: optionalSecret,
  /** Texts are sent only when this is exactly "on". Set at hosting time, after approval. */
  TEXTS_LIVE: z.string().optional(),
  JOB_RUNNER_SECRET: optionalSecret,
  /** Vercel Cron sends `Authorization: Bearer $CRON_SECRET` on GET. */
  CRON_SECRET: optionalSecret,
});

export type ServerEnv = z.infer<typeof ServerEnvSchema>;

let cached: ServerEnv | undefined;

export function serverEnv(): ServerEnv {
  if (cached) return cached;
  const parsed = ServerEnvSchema.safeParse(process.env);
  if (!parsed.success) {
    const names = parsed.error.issues.map((i) => i.path.join(".")).join(", ");
    throw new Error(`Missing or invalid server configuration: ${names}`);
  }
  const env = parsed.data;
  if (env.APP_ENV !== "production" && env.STRIPE_SECRET_KEY?.startsWith("sk_live_")) {
    throw new Error("Live Stripe key refused outside production");
  }
  cached = env;
  return cached;
}

/** Test seam: clears the memoized config. */
export function resetServerEnvForTests(): void {
  cached = undefined;
}
