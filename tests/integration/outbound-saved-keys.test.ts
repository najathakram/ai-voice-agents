/**
 * Q49: every OUTBOUND provider client sends the key a platform admin SAVED on the dashboard (saveSecret, real aal2 session,
 * real RPC, local Supabase, real getConfig overlay), never the environment's value. Each provider is called through the
 * production entry point (getStripeBilling, defaultSmsProvider, defaultDeliverDeps, createPhonicClient, googleConfigFrom +
 * the OAuth functions). Only the HTTP layer is replaced: one global fetch stub records the request and answers it; the
 * Stripe and Twilio SDKs (which would otherwise open sockets) are handed that same stub as their transport. Any request to
 * a host that is not answered here, and any non-local fetch or https.request left over, fails the test (https.get and raw
 * net/tls sockets are not caught; no client under test uses them). It deletes stored platform keys: local stacks only.
 */
import { randomBytes } from "node:crypto";
import http from "node:http";
import https from "node:https";
import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";

// The real SDKs build the real request; only the socket is swapped for the fetch stub below.
vi.mock("stripe", async (importOriginal) => {
  const mod = await importOriginal<{ default: typeof import("stripe").default }>();
  const Real = mod.default;
  class Wrapped extends Real {
    constructor(key: string, cfg?: ConstructorParameters<typeof Real>[1]) {
      super(key, { ...cfg, httpClient: Real.createFetchHttpClient((...a: Parameters<typeof fetch>) => globalThis.fetch(...a)) });
    }
  }
  return { ...mod, default: Wrapped };
});
vi.mock("twilio", async (importOriginal) => {
  const mod = await importOriginal<{ default: any }>(); // eslint-disable-line @typescript-eslint/no-explicit-any
  const real = mod.default;
  const wrapped = (sid: string, token: string, opts?: object) => {
    const httpClient = new real.RequestClient();
    httpClient.axios.defaults.adapter = async (config: any) => { // eslint-disable-line @typescript-eslint/no-explicit-any
      const res = await globalThis.fetch(config.url, { method: config.method?.toUpperCase(), headers: config.headers.toJSON(), body: config.data });
      return { status: res.status, statusText: "", headers: {}, data: await res.json(), config };
    };
    return real(sid, token, { ...opts, httpClient });
  };
  return { ...mod, default: Object.assign(wrapped, real) };
});

import { getStripeBilling } from "@/integrations/stripe/client";
import { createPhonicClient } from "@/integrations/phonic/client";
import { exchangeCode, refreshAccessToken } from "@/integrations/google/oauth";
import { googleConfigFrom } from "@/integrations/google/tokens";
import { defaultDeliverDeps } from "@/modules/notifications/deliver";
import { saveSecret } from "@/modules/platform/secrets";
import { defaultSmsProvider } from "@/modules/texts/send";
import { getConfig, invalidateConfig, PLATFORM_SECRET_NAMES, type PlatformSecretName } from "@/server/config";
import { resetServerEnvForTests } from "@/server/env";
import { serviceClient } from "../support/local-db";
import { createPlatformAdmin, nextTotpCode, type AdminPerson } from "../support/platform";

const db = serviceClient();
const hex = (n: number) => randomBytes(n).toString("hex");
type Values = Record<PlatformSecretName, string>;
/** One full set of fake provider values, shaped like the real ones; every call makes a new, different set. */
const fakeValues = (): Values => ({
  VAPID_PRIVATE_KEY: randomBytes(32).toString("base64url"),
  STRIPE_SECRET_KEY: `sk_test_${hex(12)}`,
  STRIPE_WEBHOOK_SECRET: `whsec_${hex(12)}`,
  TWILIO_ACCOUNT_SID: `AC${hex(16)}`,
  TWILIO_AUTH_TOKEN: hex(16),
  TWILIO_PLATFORM_MESSAGING_SERVICE_SID: `MG${hex(16)}`,
  PHONIC_API_KEY: `phonic_${hex(16)}`,
  PHONIC_WEBHOOK_SECRET: `whsec_${hex(12)}`,
  GOOGLE_CLIENT_ID: `${hex(8)}.apps.example.com`,
  GOOGLE_CLIENT_SECRET: `GOCSPX-${hex(12)}`,
  RESEND_API_KEY: `re_${hex(16)}`,
  EMAIL_FROM: `saved ${hex(3)} <saved-${hex(3)}@example.com>`,
});
const envValues = fakeValues();
const savedValues = fakeValues();

// ---------------------------------------------------------------- the HTTP layer: record, answer, or refuse
interface Wire { url: URL; method: string; headers: Headers; body: string }
const wire: Wire[] = [];
const refused: string[] = [];
const answers: Record<string, () => unknown> = {
  "api.stripe.com": () => ({ id: "cus_q49", object: "customer", metadata: {} }),
  "api.twilio.com": () => ({ sid: "SM00000000000000000000000000000000", status: "queued" }),
  "api.resend.com": () => ({ id: "em_q49" }),
  "api.phonic.ai": () => ({ conversation: { id: "conv_q49", items: [] } }),
  "oauth2.googleapis.com": () => ({ access_token: "ya29.synthetic", token_type: "Bearer", expires_in: 3600, scope: "openid" }),
};
const realFetch = globalThis.fetch;
const stubFetch = async (input: Parameters<typeof fetch>[0], init?: RequestInit): Promise<Response> => {
  const req = input instanceof Request ? input : null;
  const url = new URL(req ? req.url : String(input));
  if (url.hostname === "127.0.0.1") return realFetch(input, init); // the local Supabase stack
  const body = init?.body !== undefined ? String(init.body) : req ? await req.clone().text() : "";
  const answer = answers[url.hostname];
  if (!answer) {
    refused.push(url.hostname);
    throw new Error(`unintercepted request to ${url.hostname}`);
  }
  wire.push({ url, method: String(init?.method ?? req?.method ?? "GET").toUpperCase(), headers: new Headers(init?.headers ?? req?.headers), body });
  return new Response(JSON.stringify(answer()), { status: 200, headers: { "content-type": "application/json" } });
};

/** The one request a client call made; its auth must come from `expected`, and nothing from the environment may appear. */
async function sent(call: () => Promise<unknown>, host: string, envOf: string[]): Promise<Wire> {
  wire.length = 0;
  await call();
  expect(wire).toHaveLength(1);
  const w = wire[0]!;
  expect(w.url.protocol).toBe("https:");
  expect(w.url.hostname).toBe(host);
  const everything = `${w.url} ${[...w.headers].join(" ")} ${w.body}`;
  for (const v of envOf) expect(everything).not.toContain(v);
  return w;
}
const basic = (user: string, pass: string) => `Basic ${Buffer.from(`${user}:${pass}`).toString("base64")}`;
const form = (w: Wire) => Object.fromEntries(new URLSearchParams(w.body));

let admin: AdminPerson;
let adminClient: SupabaseClient;
const savedEnv: Record<string, string | undefined> = {};
const ENV_KEYS = [...PLATFORM_SECRET_NAMES, "TOKEN_ENCRYPTION_KEY", "TEXTS_LIVE", "APP_ENV", "PHONIC_BASE_URL"];
const clearRows = () => db.from("platform_secrets").delete().in("name", [...PLATFORM_SECRET_NAMES]);
async function save(values: Partial<Values>) {
  for (const [name, value] of Object.entries(values)) expect(await saveSecret(adminClient, name, value)).toMatchObject({ ok: true });
  invalidateConfig();
}

beforeAll(async () => {
  for (const k of ENV_KEYS) savedEnv[k] = process.env[k];
  // vitest points Phonic at an unroutable address; this file checks the real host name, so it clears that for its run.
  delete process.env.PHONIC_BASE_URL;
  Object.assign(process.env, envValues, { TOKEN_ENCRYPTION_KEY: randomBytes(32).toString("base64"), TEXTS_LIVE: "on", APP_ENV: "local" });
  resetServerEnvForTests();
  vi.stubGlobal("fetch", stubFetch);
  // Backstop: a client that bypasses fetch and opens a socket to any non-local host is refused, and afterEach fails the test.
  for (const mod of [http, https]) {
    const real = mod.request;
    vi.spyOn(mod, "request").mockImplementation(((...args: Parameters<typeof real>) => {
      const target = String(typeof args[0] === "object" && !(args[0] instanceof URL) ? ((args[0] as { hostname?: string; host?: string }).hostname ?? (args[0] as { host?: string }).host) : new URL(String(args[0])).hostname);
      if (target === "127.0.0.1" || target === "localhost") return (real as (...a: unknown[]) => unknown)(...args);
      refused.push(target);
      throw new Error(`unintercepted socket to ${target}`);
    }) as typeof real);
  }
  await clearRows();
  invalidateConfig();
  admin = await createPlatformAdmin(db);
  adminClient = createClient(process.env.NEXT_PUBLIC_SUPABASE_URL!, process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY!, { auth: { persistSession: false, autoRefreshToken: false } });
  const signed = await adminClient.auth.signInWithPassword({ email: admin.email, password: admin.password });
  if (signed.error) throw signed.error;
  const verified = await adminClient.auth.mfa.challengeAndVerify({ factorId: admin.factorId, code: await nextTotpCode(admin) });
  if (verified.error) throw verified.error;
  await save(savedValues);
}, 90_000);

afterEach(() => {
  expect(refused).toEqual([]);
});

afterAll(async () => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  await clearRows();
  invalidateConfig();
  await db.auth.admin.deleteUser(admin.userId);
  for (const k of ENV_KEYS) {
    if (savedEnv[k] === undefined) delete process.env[k];
    else process.env[k] = savedEnv[k];
  }
  resetServerEnvForTests();
});

describe("the overlay under test", () => {
  it("getConfig returns the saved values, not the environment's", async () => {
    const cfg = await getConfig();
    for (const name of PLATFORM_SECRET_NAMES) {
      expect(cfg[name], name).toBe(savedValues[name]);
      expect(process.env[name], name).toBe(envValues[name]);
    }
  });
});

describe("Stripe SDK client", () => {
  const call = async () => {
    const s = await getStripeBilling();
    if (!s.ok) throw new Error("stripe not configured");
    return s.stripe.customers.retrieve("cus_q49");
  };
  it("sends the saved secret key as a Bearer token to api.stripe.com", async () => {
    const w = await sent(call, "api.stripe.com", [envValues.STRIPE_SECRET_KEY]);
    expect(w.headers.get("authorization")).toBe(`Bearer ${savedValues.STRIPE_SECRET_KEY}`);
  });
  it("after a new save and invalidateConfig the next request carries the new key", async () => {
    const next = `sk_test_${hex(12)}`;
    await save({ STRIPE_SECRET_KEY: next });
    expect((await sent(call, "api.stripe.com", [savedValues.STRIPE_SECRET_KEY])).headers.get("authorization")).toBe(`Bearer ${next}`);
  });
});

describe("Twilio SMS sender", () => {
  const input = { messagingServiceSid: `MG${hex(16)}`, to: "+15550100199", body: "synthetic", statusCallback: "https://app.example.test/api/webhooks/twilio/status?d=c1" };
  const call = async () => expect(await (await defaultSmsProvider()).send(input)).toMatchObject({ kind: "sent" });
  it("authenticates with the saved account SID and auth token, on the saved account's URL, at api.twilio.com", async () => {
    const w = await sent(call, "api.twilio.com", [envValues.TWILIO_ACCOUNT_SID, envValues.TWILIO_AUTH_TOKEN]);
    expect(w.headers.get("authorization")).toBe(basic(savedValues.TWILIO_ACCOUNT_SID, savedValues.TWILIO_AUTH_TOKEN));
    expect(w.url.pathname).toBe(`/2010-04-01/Accounts/${savedValues.TWILIO_ACCOUNT_SID}/Messages.json`);
    expect(w.method).toBe("POST");
    expect(form(w).MessagingServiceSid).toBe(input.messagingServiceSid);
  });
  it("after a new save and invalidateConfig the next request carries the new SID and token", async () => {
    const next = { TWILIO_ACCOUNT_SID: `AC${hex(16)}`, TWILIO_AUTH_TOKEN: hex(16) };
    await save(next);
    const w = await sent(call, "api.twilio.com", [savedValues.TWILIO_ACCOUNT_SID, savedValues.TWILIO_AUTH_TOKEN]);
    expect(w.headers.get("authorization")).toBe(basic(next.TWILIO_ACCOUNT_SID, next.TWILIO_AUTH_TOKEN));
    expect(w.url.pathname).toContain(next.TWILIO_ACCOUNT_SID);
  });
});

describe("Resend email sender", () => {
  const message = { to: "owner@example.com", subject: "synthetic", text: "t", html: "<p>t</p>", idempotencyKey: "q49-key" };
  const call = async () => expect(await (await defaultDeliverDeps(db)).email.send(message)).toEqual({ kind: "sent", providerMessageId: "em_q49" });
  it("sends the saved API key as a Bearer token, and the saved From address, to api.resend.com", async () => {
    const w = await sent(call, "api.resend.com", [envValues.RESEND_API_KEY, envValues.EMAIL_FROM]);
    expect(w.headers.get("authorization")).toBe(`Bearer ${savedValues.RESEND_API_KEY}`);
    expect(w.url.pathname).toBe("/emails");
    expect(JSON.parse(w.body).from).toBe(savedValues.EMAIL_FROM);
  });
  it("after a new save and invalidateConfig the next request carries the new key", async () => {
    const next = `re_${hex(16)}`;
    await save({ RESEND_API_KEY: next });
    expect((await sent(call, "api.resend.com", [savedValues.RESEND_API_KEY])).headers.get("authorization")).toBe(`Bearer ${next}`);
  });
});

describe("Phonic REST client", () => {
  const call = async () => expect(await createPhonicClient().getConversation("conv_q49")).toMatchObject({ ok: true });
  it("sends the saved API key as a Bearer token to api.phonic.ai", async () => {
    const w = await sent(call, "api.phonic.ai", [envValues.PHONIC_API_KEY]);
    expect(w.headers.get("authorization")).toBe(`Bearer ${savedValues.PHONIC_API_KEY}`);
    expect(w.url.pathname).toBe("/v1/conversations/conv_q49");
  });
  it("after a new save and invalidateConfig the next request carries the new key", async () => {
    const next = `phonic_${hex(16)}`;
    await save({ PHONIC_API_KEY: next });
    expect((await sent(call, "api.phonic.ai", [savedValues.PHONIC_API_KEY])).headers.get("authorization")).toBe(`Bearer ${next}`);
  });
});

describe("Google OAuth token exchange and refresh", () => {
  const config = async () => googleConfigFrom({ ...(await getConfig()) })!;
  const refresh = async () => expect(await refreshAccessToken(await config(), "refresh-q49", { fetch: stubFetch })).toMatchObject({ kind: "ok" });
  const exchange = async () => expect(await exchangeCode(await config(), { code: "code-q49", redirectUri: "https://app.example.test/cb" }, { fetch: stubFetch })).toBeDefined();
  it("the refresh request carries the saved client_id and client_secret to oauth2.googleapis.com", async () => {
    const w = await sent(refresh, "oauth2.googleapis.com", [envValues.GOOGLE_CLIENT_ID, envValues.GOOGLE_CLIENT_SECRET]);
    expect(form(w)).toMatchObject({ grant_type: "refresh_token", refresh_token: "refresh-q49", client_id: savedValues.GOOGLE_CLIENT_ID, client_secret: savedValues.GOOGLE_CLIENT_SECRET });
  });
  it("the code exchange request carries the saved client_id and client_secret to oauth2.googleapis.com", async () => {
    const w = await sent(exchange, "oauth2.googleapis.com", [envValues.GOOGLE_CLIENT_ID, envValues.GOOGLE_CLIENT_SECRET]);
    expect(form(w)).toMatchObject({ grant_type: "authorization_code", code: "code-q49", client_id: savedValues.GOOGLE_CLIENT_ID, client_secret: savedValues.GOOGLE_CLIENT_SECRET });
  });
  it("after a new save and invalidateConfig the next refresh carries the new client_id and client_secret", async () => {
    const next = { GOOGLE_CLIENT_ID: `${hex(8)}.apps.example.com`, GOOGLE_CLIENT_SECRET: `GOCSPX-${hex(12)}` };
    await save(next);
    const w = await sent(refresh, "oauth2.googleapis.com", [savedValues.GOOGLE_CLIENT_ID, savedValues.GOOGLE_CLIENT_SECRET]);
    expect(form(w)).toMatchObject({ client_id: next.GOOGLE_CLIENT_ID, client_secret: next.GOOGLE_CLIENT_SECRET });
  });
});
