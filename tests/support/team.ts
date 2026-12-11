import { randomBytes, randomUUID } from "node:crypto";
import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import type { InviteMailer, MailOutcome } from "@/modules/team/mailer";

/** Helpers for the team tests: people without a membership, a fake Auth mailer, and the local mail catcher. Synthetic data only. */

export interface Person {
  client: SupabaseClient;
  userId: string;
  email: string;
  password: string;
}

/**
 * A confirmed user with NO membership, signed in (an invited person who has just followed their link). Local Auth allows
 * 30 password sign-ins per 5 minutes per IP (L-021): pass `signedIn = false` for a person who never acts, and reuse
 * one person across tests where the test allows.
 */
export async function createPerson(db: SupabaseClient, email = `person-${randomUUID().slice(0, 8)}@synthetic.test`, signedIn = true): Promise<Person> {
  const password = `Syn-${randomBytes(12).toString("base64url")}9a`;
  const { data, error } = await db.auth.admin.createUser({ email, password, email_confirm: true });
  if (error) throw error;
  if (!signedIn) {
    const client = createClient(process.env.NEXT_PUBLIC_SUPABASE_URL!, process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY!, { auth: { persistSession: false, autoRefreshToken: false } });
    return { client, userId: data.user.id, email, password };
  }
  return { ...(await signIn(email, password)), userId: data.user.id, email, password };
}

async function signIn(email: string, password: string) {
  const client = createClient(process.env.NEXT_PUBLIC_SUPABASE_URL!, process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY!, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
  const { error } = await client.auth.signInWithPassword({ email, password });
  if (error) throw error;
  return { client };
}

export interface MailCall {
  kind: "invite" | "otp";
  email: string;
  redirectTo: string;
}

/** An Auth mailer that records what would have been sent and can be told to fail or to throw on the next call. */
export function fakeMailer() {
  const calls: MailCall[] = [];
  const state: { next: MailOutcome; throws: boolean } = { next: { ok: true }, throws: false };
  const mailer: InviteMailer = {
    async inviteNew(email, redirectTo) {
      if (state.throws) throw new Error("network");
      calls.push({ kind: "invite", email, redirectTo });
      return state.next;
    },
    async signInExisting(email, redirectTo) {
      if (state.throws) throw new Error("network");
      calls.push({ kind: "otp", email, redirectTo });
      return state.next;
    },
  };
  return { mailer, calls, state };
}

/** Lets the next send start now: the database refuses a second send inside the gap (a minute for the public path). */
export async function allowResend(db: SupabaseClient, invitationId: string) {
  const { error } = await db.from("invitations").update({ send_started_at: new Date(Date.now() - 3_600_000).toISOString() }).eq("id", invitationId);
  if (error) throw error;
}

/** Moves an invitation in time: created `ageDays` days ago, expiring `leftDays` days from now (negative = already run out). */
export async function setInvitationAge(db: SupabaseClient, invitationId: string, ageDays: number, leftDays: number) {
  const day = 86_400_000;
  const { error } = await db
    .from("invitations")
    .update({ created_at: new Date(Date.now() - ageDays * day).toISOString(), expires_at: new Date(Date.now() + leftDays * day).toISOString() })
    .eq("id", invitationId);
  if (error) throw error;
}

export const MAILPIT = process.env.MAILPIT_URL ?? "http://127.0.0.1:54324";

export interface CaughtMail {
  id: string;
  to: string[];
  subject: string;
}

/** Messages the local mail catcher (Mailpit) holds for one address. The local catcher is a development tool: CI runs it too. */
export async function mailFor(email: string): Promise<CaughtMail[]> {
  const res = await fetch(`${MAILPIT}/api/v1/search?query=${encodeURIComponent(`to:${email}`)}`);
  if (!res.ok) throw new Error(`mail catcher answered ${res.status}`);
  const body = (await res.json()) as { messages?: { ID: string; To: { Address: string }[]; Subject: string }[] };
  return (body.messages ?? []).map((m) => ({ id: m.ID, to: m.To.map((t) => t.Address.toLowerCase()), subject: m.Subject }));
}

/** Waits for the first message to an address (the mailer is asynchronous). */
export async function waitForMail(email: string, timeoutMs = 20_000): Promise<CaughtMail> {
  const end = Date.now() + timeoutMs;
  for (;;) {
    const found = (await mailFor(email))[0];
    if (found) return found;
    if (Date.now() > end) throw new Error(`no mail for ${email}`);
    await new Promise((r) => setTimeout(r, 500));
  }
}

/**
 * The address /auth/confirm opens for a person, built from a fresh one-time token the Auth admin API generates.
 * Tests use this instead of reading the template, so they do not depend on the email template configuration.
 */
export async function confirmPath(db: SupabaseClient, email: string, type: "invite" | "magiclink", invitationId?: string): Promise<string> {
  const { data, error } = await db.auth.admin.generateLink({ type, email });
  if (error || !data.properties?.hashed_token) throw error ?? new Error("no token");
  const next = `next=${encodeURIComponent("/join")}${invitationId ? `&inv=${invitationId}` : ""}`;
  return `/auth/confirm?token_hash=${encodeURIComponent(data.properties.hashed_token)}&type=${type === "magiclink" ? "email" : "invite"}&${next}`;
}
