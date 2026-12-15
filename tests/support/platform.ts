import { createHmac, randomBytes, randomUUID } from "node:crypto";
import { createClient, type SupabaseClient } from "@supabase/supabase-js";

/** Helpers for the platform admin tests: a real TOTP factor and a real aal2 session on local Supabase. Synthetic data only. */

const B32 = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";

function base32Decode(input: string): Buffer {
  const clean = input.replace(/=+$/g, "").replace(/\s+/g, "").toUpperCase();
  let bits = 0;
  let value = 0;
  const out: number[] = [];
  for (const ch of clean) {
    const idx = B32.indexOf(ch);
    if (idx < 0) throw new Error("not base32");
    value = (value << 5) | idx;
    bits += 5;
    if (bits >= 8) {
      out.push((value >>> (bits - 8)) & 0xff);
      bits -= 8;
    }
  }
  return Buffer.from(out);
}

/** RFC 6238 TOTP (SHA-1, 6 digits, 30 second step) for a base32 secret at a moment in time. */
export function totpCode(secret: string, atMs: number = Date.now()): string {
  const counter = Math.floor(atMs / 1000 / 30);
  const msg = Buffer.alloc(8);
  msg.writeBigUInt64BE(BigInt(counter));
  const h = createHmac("sha1", base32Decode(secret)).update(msg).digest();
  const offset = h[h.length - 1]! & 0x0f;
  const bin = ((h[offset]! & 0x7f) << 24) | (h[offset + 1]! << 16) | (h[offset + 2]! << 8) | h[offset + 3]!;
  return String(bin % 1_000_000).padStart(6, "0");
}

export interface AdminPerson {
  userId: string;
  email: string;
  password: string;
  /** The base32 key of the verified factor, so a test can produce a fresh code later. */
  secret: string;
  factorId: string;
  /** The 30 second step of the last code used: Auth refuses a code twice, so the next use waits for the next step. */
  lastStep: number;
}

/**
 * A confirmed user with a VERIFIED TOTP factor and NO admin row: an ordinary person who set up an authenticator app. The factor
 * is made through the real Auth API (enrol, then verify one code), so this needs `auth.mfa.totp.enroll_enabled` and
 * `verify_enabled` on the local stack (docs/09-operations.md, Platform admin and MFA).
 */
export async function createUserWithAuthenticator(db: SupabaseClient, email = `mfa-${randomUUID().slice(0, 8)}@synthetic.test`): Promise<AdminPerson> {
  const password = `Syn-${randomBytes(12).toString("base64url")}9a`;
  const { data, error } = await db.auth.admin.createUser({ email, password, email_confirm: true });
  if (error) throw error;
  const { secret, factorId, step } = await enrolFactor(email, password);
  return { userId: data.user.id, email, password, secret, factorId, lastStep: step };
}

/** The same person with a platform admin row (granted through the service-only function, the way an operator does it). */
export async function createPlatformAdmin(db: SupabaseClient, email = `admin-${randomUUID().slice(0, 8)}@synthetic.test`): Promise<AdminPerson> {
  const person = await createUserWithAuthenticator(db, email);
  const grant = await db.rpc("platform_admin_grant_service", { p_user_id: person.userId });
  if (grant.error) throw grant.error;
  return person;
}

/** Signs in with the password, enrols a TOTP factor and verifies it with the first code. */
async function enrolFactor(email: string, password: string) {
  const client = anonClient();
  const signed = await client.auth.signInWithPassword({ email, password });
  if (signed.error) throw signed.error;
  const enrol = await client.auth.mfa.enroll({ factorType: "totp", friendlyName: `synthetic ${Date.now()}` });
  if (enrol.error) throw enrol.error;
  const step = Math.floor(Date.now() / 30_000);
  const verified = await client.auth.mfa.challengeAndVerify({ factorId: enrol.data.id, code: totpCode(enrol.data.totp.secret, step * 30_000) });
  if (verified.error) throw verified.error;
  return { secret: enrol.data.totp.secret, factorId: enrol.data.id, step };
}

/**
 * The next code the factor will accept. Auth refuses a code twice, and accepts only one step of clock skew, so when the
 * current step was already used this waits (at most 30 seconds) for the next one instead of running ahead.
 */
export async function nextTotpCode(admin: AdminPerson): Promise<string> {
  const stepMs = 30_000;
  const wait = (admin.lastStep + 1) * stepMs - Date.now();
  if (wait > 0) await new Promise((r) => setTimeout(r, wait + 250));
  const step = Math.floor(Date.now() / stepMs);
  admin.lastStep = step;
  return totpCode(admin.secret, step * stepMs);
}

export function anonClient(): SupabaseClient {
  return createClient(process.env.NEXT_PUBLIC_SUPABASE_URL!, process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY!, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
}
