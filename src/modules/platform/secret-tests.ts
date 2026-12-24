import { isUsableStripeKey } from "@/integrations/stripe/client";
import type { PlatformSecretName } from "@/server/config";
import { vapidPublicKey } from "@/modules/notifications/vapid";
import { saveMessage, type ProviderId } from "./keys-model";

/**
 * Test connection: ONE harmless authenticated read per provider, never a charge, a text, a call or an email. Plain fetch
 * (the same request the SDK would make) behind a seam so tests use a fake. Messages are plain words and never carry a
 * value; `conclusive` is false when the provider could not be reached (nothing is recorded then).
 *  - Stripe: GET /v1/account (accounts.retrieve)
 *  - Twilio: GET Accounts/{Sid}.json
 *  - Phonic: GET /v1/agents (docs.phonic.ai/api-reference/agents/list, read 2026-12-14)
 *  - Resend: GET /domains
 *  - Google: format only
 */
export interface TestResult {
  ok: boolean;
  conclusive: boolean;
  message: string;
}
export type Creds = Partial<Record<PlatformSecretName, string>> & { keyRootValid?: boolean; APP_ENV?: string };
export type Doer = (url: string, init: { headers: Record<string, string> }) => Promise<{ status: number; json: () => Promise<unknown> }>;

/** The default: real fetch with a timeout and no caching. */
export const realDoer: Doer = (url, init) => fetch(url, { ...init, signal: AbortSignal.timeout(10_000), cache: "no-store" });

const fail = (message: string): TestResult => ({ ok: false, conclusive: true, message });
const pass = (message: string): TestResult => ({ ok: true, conclusive: true, message });
const unreachable = (who: string): TestResult => ({ ok: false, conclusive: false, message: `Could not reach ${who}. Nothing was recorded. Try again in a minute.` });
const odd = (who: string, status: number): TestResult => ({ ok: false, conclusive: false, message: `${who} answered in a way this check does not know (status ${status}). Nothing was recorded.` });
const body = async (r: { json: () => Promise<unknown> }): Promise<Record<string, unknown>> => {
  try {
    const j = await r.json();
    return j && typeof j === "object" ? (j as Record<string, unknown>) : {};
  } catch {
    return {};
  }
};

async function stripe(c: Creds, doer: Doer): Promise<TestResult> {
  if (!c.STRIPE_SECRET_KEY) return fail("The Stripe secret key is not set.");
  // The app would not use this key, so it cannot pass: the same rule and words as Save.
  if (!isUsableStripeKey(c.STRIPE_SECRET_KEY, c.APP_ENV ?? "local")) return fail(saveMessage("stripe_key"));
  const r = await doer("https://api.stripe.com/v1/account", { headers: { Authorization: `Bearer ${c.STRIPE_SECRET_KEY}` } });
  if (r.status === 200) return pass("Stripe accepted the secret key. The webhook secret is proved by the first real event.");
  if (r.status === 401) return fail("Stripe refused the secret key. Check it was copied whole.");
  if (r.status === 403) return fail("Stripe knows this key but it may not read the account. Give a restricted key read access to Account, or use the standard secret key.");
  if (r.status === 429) return unreachable("Stripe (it is rate limiting)");
  return odd("Stripe", r.status);
}

async function twilio(c: Creds, doer: Doer): Promise<TestResult> {
  const sid = c.TWILIO_ACCOUNT_SID;
  if (!sid || !c.TWILIO_AUTH_TOKEN) return fail("The Twilio Account SID and Auth token must both be set.");
  const basic = Buffer.from(`${sid}:${c.TWILIO_AUTH_TOKEN}`).toString("base64");
  const r = await doer(`https://api.twilio.com/2010-04-01/Accounts/${encodeURIComponent(sid)}.json`, { headers: { Authorization: `Basic ${basic}` } });
  if (r.status === 200) {
    const status = (await body(r)).status;
    return status === "active" || status === undefined ? pass("Twilio accepted the Account SID and Auth token.") : fail(`Twilio says this account is ${String(status)}.`);
  }
  if (r.status === 401) return fail("Twilio refused the Account SID and Auth token. Check both were copied whole.");
  if (r.status === 404) return fail("Twilio does not know this Account SID.");
  if (r.status === 429) return unreachable("Twilio (it is rate limiting)");
  return odd("Twilio", r.status);
}

async function phonic(c: Creds, doer: Doer): Promise<TestResult> {
  if (!c.PHONIC_API_KEY) return fail("The Phonic API key is not set.");
  const r = await doer("https://api.phonic.ai/v1/agents", { headers: { Authorization: `Bearer ${c.PHONIC_API_KEY}` } });
  if (r.status === 200) return pass("Phonic accepted the API key. The webhook secret is proved by the first real call.");
  if (r.status === 401 || r.status === 403) return fail("Phonic refused the API key, or it cannot read the main project. Check it was copied whole.");
  if (r.status === 429) return unreachable("Phonic (it is rate limiting)");
  return odd("Phonic", r.status);
}

function google(c: Creds): TestResult {
  const problems = [
    !c.GOOGLE_CLIENT_ID?.endsWith(".apps.googleusercontent.com") && "The client ID should end .apps.googleusercontent.com.",
    !c.GOOGLE_CLIENT_SECRET && "The client secret is not set.",
    !c.keyRootValid && "TOKEN_ENCRYPTION_KEY is missing or not 32 bytes of base64.",
  ].filter(Boolean);
  return problems.length ? fail(problems.join(" ")) : pass("The values look right. This checks the format only; nothing was sent to Google.");
}

function webpush(c: Creds): TestResult {
  if (!c.VAPID_PRIVATE_KEY) return fail("The VAPID private key is not set.");
  return vapidPublicKey(c.VAPID_PRIVATE_KEY)
    ? pass("The key is a valid push key. This checks the key only; nothing was sent.")
    : fail("That is not a valid push key. It must be the private key from npx web-push generate-vapid-keys, copied whole.");
}

/** `Name <a@b.com>` or `a@b.com` to `b.com` (lower case), or null. */
export function senderDomain(from: string | undefined): string | null {
  const m = from?.match(/@([^\s>@]+)>?\s*$/);
  return m?.[1] ? m[1].toLowerCase() : null;
}

async function resend(c: Creds, doer: Doer): Promise<TestResult> {
  if (!c.RESEND_API_KEY) return fail("The Resend API key is not set.");
  const r = await doer("https://api.resend.com/domains", { headers: { Authorization: `Bearer ${c.RESEND_API_KEY}` } });
  const j = await body(r);
  // A send-only key cannot list domains: Resend answers restricted_api_key, which proves the key is valid.
  if (j.name === "restricted_api_key") return pass("The key is valid and send-only, so the sender domain could not be checked here.");
  if (r.status === 401 || r.status === 400 || r.status === 403) return fail("Resend refused the API key. Check it was copied whole.");
  if (r.status === 429) return unreachable("Resend (it is rate limiting)");
  if (r.status !== 200) return odd("Resend", r.status);
  const domain = senderDomain(c.EMAIL_FROM);
  if (!domain) return fail("The key works, but the sender address is not set (or is not Name <address@domain>).");
  const list = Array.isArray(j.data) ? (j.data as { name?: unknown; status?: unknown }[]) : [];
  const found = list.find((d) => typeof d.name === "string" && d.name.toLowerCase() === domain);
  if (found?.status === "verified") return pass(`The key works and ${domain} is verified in Resend.`);
  return fail(`The key works, but ${domain} is ${found ? "not verified yet" : "not one of your Resend domains"}. Mail from it would be refused.`);
}

export async function runProviderTest(provider: ProviderId, creds: Creds, doer: Doer = realDoer): Promise<TestResult> {
  const names = { stripe: "Stripe", twilio: "Twilio", phonic: "Phonic", google: "Google", resend: "Resend", webpush: "Push alerts" } as const;
  try {
    if (provider === "stripe") return await stripe(creds, doer);
    if (provider === "twilio") return await twilio(creds, doer);
    if (provider === "phonic") return await phonic(creds, doer);
    if (provider === "resend") return await resend(creds, doer);
    if (provider === "webpush") return webpush(creds);
    return google(creds);
  } catch {
    return unreachable(names[provider]);
  }
}
