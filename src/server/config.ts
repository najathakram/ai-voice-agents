import "server-only";
import { decryptToken } from "@/server/crypto";
import { serverEnv, type ServerEnv } from "@/server/env";
import { createServiceClient } from "@/server/supabase-admin";

/**
 * The provider values a platform admin enters on the dashboard (public.platform_secrets, AES-256-GCM in the application).
 * Everything else (Supabase keys, TOKEN_ENCRYPTION_KEY, APP_ENV, APP_BASE_URL, the job secrets, TEXTS_LIVE) stays in hosting
 * env, so the database can never change what controls the live-key guard or decrypts its own secrets.
 */
export const PLATFORM_SECRET_NAMES = [
  "STRIPE_SECRET_KEY",
  "STRIPE_WEBHOOK_SECRET",
  "TWILIO_ACCOUNT_SID",
  "TWILIO_AUTH_TOKEN",
  "TWILIO_PLATFORM_MESSAGING_SERVICE_SID",
  "PHONIC_API_KEY",
  "PHONIC_WEBHOOK_SECRET",
  "GOOGLE_CLIENT_ID",
  "GOOGLE_CLIENT_SECRET",
  "RESEND_API_KEY",
  "EMAIL_FROM",
  "VAPID_PRIVATE_KEY",
] as const;
export type PlatformSecretName = (typeof PLATFORM_SECRET_NAMES)[number];

/** Binds a stored blob to its name, so one row cannot be pasted over another. */
export const platformSecretAad = (name: string) => `platform_secret:${name}`;

const TTL_MS = 30_000;
type Stored = Partial<Record<PlatformSecretName, string>>;
let cache: { at: number; read: Promise<Stored> } | undefined;

async function readStored(key: string | undefined): Promise<Stored> {
  const { data, error } = await createServiceClient().from("platform_secrets").select("name, ciphertext, iv, auth_tag");
  if (error) throw new Error("config_read_failed");
  const out: Stored = {};
  for (const row of data ?? []) {
    const name = row.name as PlatformSecretName;
    // A name outside the list cannot be stored (table check); if one ever appeared it must not override anything.
    if (!PLATFORM_SECRET_NAMES.includes(name)) continue;
    out[name] = decryptToken({ ciphertext: row.ciphertext, iv: row.iv, authTag: row.auth_tag }, key, platformSecretAad(name));
  }
  return out;
}

/**
 * Environment plus the stored provider values (a stored value wins), cached 30 s per instance. A read or decrypt error
 * throws and caches nothing (L-048): the caller fails closed instead of silently using the env value.
 */
export async function getConfig(): Promise<ServerEnv> {
  const env = serverEnv();
  let entry = cache;
  if (!entry || Date.now() - entry.at >= TTL_MS) {
    const fresh = { at: Date.now(), read: readStored(env.TOKEN_ENCRYPTION_KEY) };
    fresh.read.catch(() => {
      if (cache === fresh) cache = undefined;
    });
    cache = entry = fresh;
  }
  const merged = { ...env, ...(await entry.read) };
  if (merged.APP_ENV !== "production" && merged.STRIPE_SECRET_KEY?.startsWith("sk_live_")) {
    throw new Error("Live Stripe key refused outside production");
  }
  return merged;
}

/** Called after a save so this instance reads the new value at once (others within 30 s). */
export function invalidateConfig(): void {
  cache = undefined;
}
