import { createECDH } from "node:crypto";

/**
 * The one VAPID secret is the private key (URL-safe base64, 32 bytes). The public key the browser needs is derived from it,
 * so the two can never disagree. Pure: no I/O, and a bad value gives null, never a throw (a page must not 500 on a bad paste).
 */
export interface Vapid {
  publicKey: string;
  privateKey: string;
  subject: string;
}

export function vapidPublicKey(privateKey: string | undefined): string | null {
  const key = privateKey?.trim();
  if (!key) return null;
  try {
    const raw = Buffer.from(key, "base64url");
    if (raw.length !== 32 || raw.toString("base64url") !== key) return null;
    const ecdh = createECDH("prime256v1");
    ecdh.setPrivateKey(raw);
    return ecdh.getPublicKey().toString("base64url");
  } catch {
    return null;
  }
}

/** Ready to sign with, or null: no valid key, or a subject Apple would refuse (it must be https and not local). */
export function vapidFrom(privateKey: string | undefined, appBaseUrl: string | undefined): Vapid | null {
  const publicKey = vapidPublicKey(privateKey);
  if (!publicKey || !privateKey || !appBaseUrl) return null;
  try {
    const url = new URL(appBaseUrl);
    if (url.protocol !== "https:" || url.hostname === "localhost" || url.hostname.endsWith(".localhost")) return null;
    return { publicKey, privateKey: privateKey.trim(), subject: url.origin };
  } catch {
    return null;
  }
}
