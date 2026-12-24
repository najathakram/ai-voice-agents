import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import { isUsableStripeKey } from "@/integrations/stripe/client";
import { vapidPublicKey } from "@/modules/notifications/vapid";
import { invalidateConfig, PLATFORM_SECRET_NAMES, platformSecretAad } from "@/server/config";
import { encryptToken, TokenCryptoError } from "@/server/crypto";
import { serverEnv, type ServerEnv } from "@/server/env";

/**
 * Saves one provider value a platform admin entered. Encrypts here (AES-256-GCM, TOKEN_ENCRYPTION_KEY from hosting) and sends
 * the database only the ciphertext and the last four characters, through the admin-only function on the admin's OWN client:
 * the database refuses anyone who is not an admin with a fresh code. The value is never logged, audited or returned.
 */
export type SaveRefusal =
  | "unknown_name" // not one of the twelve
  | "empty"
  | "stripe_key" // not a key this environment may use (a live key outside production, a test key in production, or an unknown shape)
  | "format" // a webhook secret must start whsec_, an Account SID AC, a Messaging Service id MG
  | "key_root" // TOKEN_ENCRYPTION_KEY is missing or invalid: set it in hosting first
  | "not_found" // the database refused (not an admin, or the session is too old)
  | "failed";

export type SaveSecretResult = { ok: true; last4: string } | { ok: false; reason: SaveRefusal };

const PREFIX: Record<string, string> = {
  TWILIO_ACCOUNT_SID: "AC",
  STRIPE_WEBHOOK_SECRET: "whsec_",
  PHONIC_WEBHOOK_SECRET: "whsec_",
  TWILIO_PLATFORM_MESSAGING_SERVICE_SID: "MG",
};

export type ClearSecretResult = { ok: true } | { ok: false; reason: "unknown_name" | "not_found" | "failed" };

/** Removes one stored value (the field then falls back to hosting, or is unset). The name is audited; the value is never read. */
export async function clearSecret(db: Pick<SupabaseClient, "rpc">, name: string): Promise<ClearSecretResult> {
  if (!(PLATFORM_SECRET_NAMES as readonly string[]).includes(name)) return { ok: false, reason: "unknown_name" };
  const { data, error } = await db.rpc("platform_secret_clear", { p_name: name });
  if (error) return { ok: false, reason: "failed" };
  const answer = data as { ok?: boolean; error?: string } | null;
  if (answer?.error === "not_found") return { ok: false, reason: "not_found" };
  if (!answer?.ok) return { ok: false, reason: "failed" };
  invalidateConfig();
  return { ok: true };
}

export async function saveSecret(
  db: Pick<SupabaseClient, "rpc">,
  name: string,
  rawValue: string,
  env: Pick<ServerEnv, "APP_ENV" | "TOKEN_ENCRYPTION_KEY"> = serverEnv(),
): Promise<SaveSecretResult> {
  if (!(PLATFORM_SECRET_NAMES as readonly string[]).includes(name)) return { ok: false, reason: "unknown_name" };
  const value = rawValue.trim(); // a pasted key often carries a newline
  if (!value) return { ok: false, reason: "empty" };
  if (name === "STRIPE_SECRET_KEY" && !isUsableStripeKey(value, env.APP_ENV)) return { ok: false, reason: "stripe_key" };
  const prefix = PREFIX[name];
  if (prefix && !value.startsWith(prefix)) return { ok: false, reason: "format" };
  if (name === "VAPID_PRIVATE_KEY" && !vapidPublicKey(value)) return { ok: false, reason: "format" };

  let blob;
  try {
    blob = encryptToken(value, env.TOKEN_ENCRYPTION_KEY, platformSecretAad(name));
  } catch (e) {
    if (e instanceof TokenCryptoError) return { ok: false, reason: "key_root" };
    throw e;
  }
  const last4 = value.slice(-4);
  const { data, error } = await db.rpc("platform_secret_set", {
    p_name: name,
    p_ciphertext: blob.ciphertext,
    p_iv: blob.iv,
    p_auth_tag: blob.authTag,
    p_last4: last4,
  });
  if (error) return { ok: false, reason: "failed" };
  const answer = data as { ok?: boolean; error?: string } | null;
  if (answer?.error === "not_found") return { ok: false, reason: "not_found" };
  if (!answer?.ok) return { ok: false, reason: "failed" };
  invalidateConfig();
  return { ok: true, last4 };
}
