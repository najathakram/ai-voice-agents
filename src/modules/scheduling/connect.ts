import "server-only";
import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import type { SupabaseClient } from "@supabase/supabase-js";
import { z } from "zod";
import { accountEmailFromIdToken, exchangeCode, hasRequiredScopes, primaryCalendarId, type OAuthHttpOptions } from "@/integrations/google/oauth";
import { disconnectConnection, googleConfigFrom, storeConnection, type GoogleConfig } from "@/integrations/google/tokens";
import { getConfig } from "@/server/config";
import { othersOnSameAccount, sameGoogleAccount, type AccountRef } from "./google-account";
import type { GoogleOutcome } from "./google-words";

export * from "./google-words";

/**
 * Connecting Google Calendar (S6 B8): the pure pieces the start and callback routes use, the whole of the callback's
 * decision (`finishConnect`), and the cores of the Disconnect and Check now actions. Server only.
 *
 * The rules, in one place:
 *  - the nonce is 32 random bytes; the database keeps only its sha256; the browser keeps the nonce in an HttpOnly cookie
 *    scoped to the Google path and Google echoes it as `state`; the two are compared in constant time;
 *  - a state is used once (one UPDATE in the database) and only by the user who started it, who must still be an owner of
 *    that business, for a person who still exists in it;
 *  - the redirect uri is built from APP_BASE_URL only (L-009), never from the request;
 *  - nothing here logs, and no outcome carries a token, a code, a nonce or a response body.
 */

// The __Secure- prefix: a browser refuses a cookie of this name unless it was set over https, so a plain-http sibling host cannot
// plant one (cookie tossing). __Host- is not possible: it requires Path=/, and this cookie stays scoped to the Google path.
export const STATE_COOKIE = "__Secure-oiee_google_state";
export const STATE_PATH = "/api/integrations/google";
export const STATE_MAX_AGE_SECONDS = 600;

export function newNonce(): string {
  return randomBytes(32).toString("base64url");
}

/** Lowercase hex sha256 of the nonce text: what the database stores. */
export function hashNonce(nonce: string): string {
  return createHash("sha256").update(nonce).digest("hex");
}

/** Constant-time equality of the cookie and the state parameter. Either side missing or empty is a mismatch. */
export function nonceMatches(cookie: string | null | undefined, state: string | null | undefined): boolean {
  if (!cookie || !state) return false;
  const a = Buffer.from(cookie);
  const b = Buffer.from(state);
  if (a.length !== b.length) return false;
  return timingSafeEqual(a, b);
}

export function stateCookieOptions() {
  return { httpOnly: true, secure: true, sameSite: "lax" as const, path: STATE_PATH, maxAge: STATE_MAX_AGE_SECONDS };
}

/** Google sign-in is set up when the keys and a usable APP_BASE_URL are all there (the same test as the routes). */
export async function googleConfigured(): Promise<boolean> {
  try {
    const env = await getConfig();
    return googleConfigFrom(env) !== null && googleRedirectUri(env.APP_BASE_URL) !== null;
  } catch {
    return false;
  }
}

/** `${APP_BASE_URL}/api/integrations/google/callback`, or null when the base is missing or not https (http only for a local host). */
export function googleRedirectUri(appBaseUrl: string | undefined): string | null {
  if (!appBaseUrl) return null;
  let u: URL;
  try {
    u = new URL(appBaseUrl);
  } catch {
    return null;
  }
  const local = u.hostname === "localhost" || u.hostname === "127.0.0.1";
  if (u.protocol !== "https:" && !(u.protocol === "http:" && local)) return null;
  return `${u.origin}${STATE_PATH}/callback`;
}

export type StartGate = "ok" | "not_set_up" | "wrong_address" | "refused";

/**
 * Who may post the Connect form. The usual address (APP_BASE_URL) is the only place the flow can finish, because the state
 * cookie is scoped to it and Google sends the person back to it.
 *  - APP_BASE_URL missing or malformed: `not_set_up` (checked first, so a bad setting never throws and never blames the person);
 *  - an Origin header that is not that address: `wrong_address` ("Open oiee at its usual address"), even when the browser calls
 *    it same-origin, as it does for a second host of ours (www against the bare domain);
 *  - no Origin header: accepted only when the browser says `Sec-Fetch-Site: same-origin`, else `refused`.
 */
export function startRequestGate(input: { origin: string | null; secFetchSite: string | null; appBaseUrl: string | undefined }): StartGate {
  const uri = googleRedirectUri(input.appBaseUrl);
  if (!uri) return "not_set_up";
  if (input.origin !== null && input.origin !== "") return input.origin === new URL(uri).origin ? "ok" : "wrong_address";
  return input.secFetchSite === "same-origin" ? "ok" : "refused";
}

// ---------------------------------------------------------------- the transport seam (tests)
let testHttp: OAuthHttpOptions | null = null;

/** The seam exists for tests: allowed when NODE_ENV is "test", or APP_ENV is "local" or "test". Anywhere else it is refused. */
export function testSeamAllowed(env: { NODE_ENV?: string; APP_ENV?: string }): boolean {
  return env.NODE_ENV === "test" || env.APP_ENV === "local" || env.APP_ENV === "test";
}

/** Test seam: the transport Google is reached through. Refused unless the environment says this is a test or a local run. */
export function setGoogleHttpForTests(http: OAuthHttpOptions | null): void {
  if (!testSeamAllowed(process.env)) throw new Error("test seam refused");
  testHttp = http;
}
export function googleHttp(): OAuthHttpOptions {
  return testHttp ?? {};
}

// ---------------------------------------------------------------- start
const StateAnswer = z.object({ ok: z.literal(true) }).or(z.object({ error: z.string() }));

/** Stores the state for this owner and person. `not_found` = the person is not in this business. */
export async function beginConnect(
  service: SupabaseClient,
  input: { tenantId: string; staffId: string; userId: string; nonce: string },
): Promise<"ok" | "not_found" | "forbidden" | "failed"> {
  const { data, error } = await service.rpc("oauth_state_create_service", {
    p_tenant_id: input.tenantId,
    p_staff_id: input.staffId,
    p_user_id: input.userId,
    p_nonce_hash: hashNonce(input.nonce),
  });
  if (error) return "failed";
  const parsed = StateAnswer.safeParse(data);
  if (!parsed.success) return "failed";
  if ("ok" in parsed.data) return "ok";
  return parsed.data.error === "not_found" ? "not_found" : parsed.data.error === "forbidden" ? "forbidden" : "failed";
}

// ---------------------------------------------------------------- callback
const Consumed = z.object({ tenant_id: z.uuid(), staff_id: z.uuid(), user_id: z.uuid() }).or(z.object({ error: z.string() }));

export interface FinishDeps {
  service: SupabaseClient;
  config: GoogleConfig;
  redirectUri: string;
  http: OAuthHttpOptions;
}

export interface FinishInput {
  /** The cookie the browser sent. */
  cookie: string | null | undefined;
  /** The `state` query parameter. */
  state: string | null;
  code: string | null;
  /** The `error` query parameter Google sent (for example access_denied). */
  googleError: string | null;
  /** The signed-in user of THIS request, from the verified session; null when there is none. */
  userId: string | null;
}

/**
 * The whole callback decision. Returns the outcome code; the route turns it into a redirect. Nothing is saved except on
 * `connected`, and the state is consumed (burned) before anything else is asked of the person or of Google.
 */
export async function finishConnect(deps: FinishDeps, input: FinishInput): Promise<GoogleOutcome> {
  // 1. The cookie and the state parameter are the same nonce.
  if (!input.state || !nonceMatches(input.cookie, input.state)) return "state_mismatch";

  // 2. One call: the state is used now, or it is not.
  const consumed = await deps.service.rpc("oauth_state_consume_service", { p_nonce_hash: hashNonce(input.state) });
  if (consumed.error) return "save_failed";
  const state = Consumed.safeParse(consumed.data);
  if (!state.success) return "save_failed";
  if ("error" in state.data) {
    return state.data.error === "state_used" || state.data.error === "state_expired" ? state.data.error : "state_unknown";
  }

  // 3. The person finishing is the person who started, and is still an owner of that business, for a person who still exists in it.
  if (!input.userId || input.userId !== state.data.user_id) return "refused";
  const stillOwner = await ownerStillOf(deps.service, state.data.tenant_id, state.data.user_id, state.data.staff_id);
  if (stillOwner === "error") return "save_failed";
  if (!stillOwner) return "refused";

  // 4. Google says the person said no (or anything else went wrong on its side).
  if (input.googleError) return "consent_refused";
  if (!input.code) return "google_failed";

  // 5. Exchange the code. 6. Every option must have been allowed. 7. A refresh token is the only way to stay connected.
  const exchanged = await exchangeCode(deps.config, { code: input.code, redirectUri: deps.redirectUri }, deps.http);
  if (exchanged.kind !== "ok") return "google_failed";
  const tokens = exchanged.value;
  if (!hasRequiredScopes(tokens.scope)) return "missing_scope";
  if (!tokens.refreshToken) return "no_refresh_token";

  // 8. The real calendar id (never the alias "primary") and the account email. The email is shown to people, and P26 uses it with the
  //    calendar id to tell calendars apart; it is never an identity for sign-in, and it comes only from Google's own id token.
  const accountEmail = accountEmailFromIdToken(tokens.idToken, deps.config.clientId);
  const calendarId = await primaryCalendarId(tokens.accessToken, accountEmail, deps.http);
  if (!calendarId) return "google_failed";

  // 9. Save: the database replaces the person's earlier connection only now, in one transaction.
  const saved = await storeConnection(deps.service, deps.config, {
    tenantId: state.data.tenant_id,
    staffId: state.data.staff_id,
    providerCalendarId: calendarId,
    accountEmail,
    tokens: { ...tokens, refreshToken: tokens.refreshToken },
  });
  return saved.ok ? "connected" : "save_failed";
}

/** True when the user is an active owner of the business (not suspended) and the person is still a staff row of it. */
async function ownerStillOf(service: SupabaseClient, tenantId: string, userId: string, staffId: string): Promise<boolean | "error"> {
  const [member, person] = await Promise.all([
    service.from("memberships").select("tenants!inner(status)").eq("tenant_id", tenantId).eq("user_id", userId).eq("role", "owner").eq("active", true).maybeSingle(),
    service.from("staff").select("id").eq("tenant_id", tenantId).eq("id", staffId).maybeSingle(),
  ]);
  if (member.error || person.error) return "error";
  if (!member.data || !person.data) return false;
  const t = member.data.tenants as { status?: unknown } | Array<{ status?: unknown }> | null;
  const status = Array.isArray(t) ? t[0]?.status : t?.status;
  return status !== "suspended";
}

// ---------------------------------------------------------------- disconnect and check now (cores of the actions)
async function liveConnection(service: SupabaseClient, tenantId: string, staffId: string): Promise<{ id: string; status: string } | null | "error"> {
  const { data, error } = await service
    .from("calendar_connections")
    .select("id, status")
    .eq("tenant_id", tenantId)
    .eq("staff_id", staffId)
    .in("status", ["connected", "error"])
    .maybeSingle();
  if (error) return "error";
  return data ? { id: data.id as string, status: data.status as string } : null;
}

const likeEscape = (v: string) => v.replace(/[\\%_]/g, (c) => `\\${c}`);

/**
 * Whether a live connection in ANOTHER business is on the same Google account (same rule as `sameGoogleAccount`). Only a
 * yes or no leaves this function: nothing about the other business reaches the caller or the page. The service role reads
 * across businesses here on purpose and selects only the two columns the rule needs. An error is "error" (fail closed).
 */
async function connectedElsewhereOnAccount(service: SupabaseClient, tenantId: string, mine: AccountRef): Promise<boolean | "error"> {
  const base = () => service.from("calendar_connections").select("account_email, provider_calendar_id").neq("tenant_id", tenantId).eq("status", "connected");
  const email = mine.accountEmail?.trim() ?? "";
  const [byCalendar, byEmail] = await Promise.all([
    base().eq("provider_calendar_id", mine.providerCalendarId),
    // ilike is a superset of the case-insensitive email match; the rule below makes the exact call.
    email ? base().ilike("account_email", likeEscape(email)) : Promise.resolve({ data: [], error: null }),
  ]);
  if (byCalendar.error || byEmail.error) return "error";
  return [...(byCalendar.data ?? []), ...(byEmail.data ?? [])].some((r) =>
    sameGoogleAccount(mine, { accountEmail: typeof r.account_email === "string" ? r.account_email : null, providerCalendarId: String(r.provider_calendar_id) }),
  );
}

/**
 * Marks this person's live connection revoked (its tokens are deleted) and, unless someone else still uses the same Google
 * account, revokes oiee's grant at Google first (best effort). A revoke at Google removes the grant for the whole account, so
 * when another live connection (of this business, per `othersOnSameAccount`, the rule the dialog uses to name them; or of any
 * other business, per `connectedElsewhereOnAccount`, never named) is on the same account the remote revoke is skipped and only
 * this connection ends. Fails closed: if the others cannot be read, nothing
 * is revoked or changed. The person must be in this business.
 */
export async function disconnectCore(
  service: SupabaseClient,
  config: GoogleConfig | null,
  tenantId: string,
  staffId: string,
  http: OAuthHttpOptions = {},
): Promise<"ok" | "not_found" | "failed"> {
  const { data, error } = await service
    .from("calendar_connections")
    .select("id, staff_id, status, account_email, provider_calendar_id")
    .eq("tenant_id", tenantId)
    .in("status", ["connected", "error"]);
  if (error) return "failed";
  const rows = (data ?? []).map((r) => ({
    id: r.id as string,
    staffId: r.staff_id as string,
    status: r.status as string,
    accountEmail: typeof r.account_email === "string" ? r.account_email : null,
    providerCalendarId: String(r.provider_calendar_id),
  }));
  const mine = rows.find((r) => r.staffId === staffId);
  if (!mine) return "not_found";
  let sharedAccount = othersOnSameAccount(rows, staffId).length > 0;
  if (!sharedAccount) {
    const elsewhere = await connectedElsewhereOnAccount(service, tenantId, mine);
    if (elsewhere === "error") return "failed";
    sharedAccount = elsewhere;
  }
  // A null config skips the remote revoke inside disconnectConnection; the local revoke and the token delete still happen.
  return (await disconnectConnection(service, sharedAccount ? null : config, tenantId, { id: mine.id }, http)) ? "ok" : "failed";
}

/**
 * "Check now": asks the next reconcile run to list this person's calendar now (`calendar_check_now_service` sets
 * next_reconcile_at to now). It never calls Google itself, and it never touches the reconcile or delete path.
 * `waiting` is true when the engine is holding the calendar back after a failure.
 */
export async function checkNowCore(
  service: SupabaseClient,
  tenantId: string,
  staffId: string,
): Promise<{ ok: true; waiting: boolean } | { ok: false; code: "not_found" | "failed" }> {
  const live = await liveConnection(service, tenantId, staffId);
  if (live === "error") return { ok: false, code: "failed" };
  if (!live || live.status !== "connected") return { ok: false, code: "not_found" };
  const { data, error } = await service.rpc("calendar_check_now_service", { p_tenant_id: tenantId, p_connection_id: live.id });
  if (error) return { ok: false, code: "failed" };
  const a = data as { ok?: unknown; waiting?: unknown; error?: unknown } | null;
  if (a?.ok === true) return { ok: true, waiting: a.waiting === true };
  return { ok: false, code: a?.error === "not_found" ? "not_found" : "failed" };
}
