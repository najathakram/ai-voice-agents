import "server-only";
import { OAuth2Client } from "google-auth-library";

/**
 * Google OAuth 2.0 for a web server application, on the official `google-auth-library` OAuth2 client (consent URL,
 * code exchange, refresh, revoke). Built from docs/contracts/provider-contracts.md sections 7, 4.3 and 13.
 *
 * Ours, on top of the library:
 *  - the library's default request and response interceptors are not installed (`useAuthRequestParameters: false`,
 *    a public option): they log request URLs and token response bodies when GOOGLE_SDK_NODE_LOGGING is set;
 *  - the library's automatic retries are switched off (our own request interceptor) so our rules decide what is retried;
 *  - revoke is our own POST with the token in the form body, never in the URL (the library's carries it in the query);
 *  - every error is mapped to an `OAuthOutcome`; no outcome carries a token, a response body or an error message;
 *  - the account email shown on the screen comes from the id token the token endpoint returns (provider-contracts.md section 19);
 *    it is shown to people AND, with the calendar id, P26 uses it to tell calendars apart (grouping and generations), but it is
 *    never an identity for sign-in; the calendar id is looked up separately (primaryCalendarId);
 *  - PKCE is NOT used: section 7 records no PKCE for this flow. A signed, single-use `state` is the documented
 *    protection and stays ours (the caller creates and verifies it);
 *  - nothing here logs.
 */

/** Narrowest documented pair that covers free/busy plus event write on calendars the person owns (section 4.3). */
export const FREEBUSY_SCOPE = "https://www.googleapis.com/auth/calendar.freebusy";
export const EVENTS_SCOPE = "https://www.googleapis.com/auth/calendar.events.owned";
/** Lets us read the id of the primary calendar (calendars.get). The id of a calendar is never the alias "primary". */
export const CALENDAR_META_SCOPE = "https://www.googleapis.com/auth/calendar.calendars.readonly";
export const GOOGLE_SCOPES: readonly string[] = [FREEBUSY_SCOPE, EVENTS_SCOPE, CALENDAR_META_SCOPE];
/** Asked for so the token endpoint returns an id token with the account email. */
export const SIGN_IN_SCOPES: readonly string[] = ["openid", "email"];
/** Google may report the email scope as this full URL instead of "email". */
const EMAIL_SCOPE_URL = "https://www.googleapis.com/auth/userinfo.email";

export interface OAuthClientConfig {
  clientId: string;
  clientSecret: string;
}

export interface OAuthHttpOptions {
  /** Test seam: the transport the library calls instead of the network. */
  fetch?: typeof fetch;
  timeoutMs?: number;
}

export interface TokenSet {
  accessToken: string;
  /** Only present on the first consent with access_type=offline. Keep the stored one when absent. */
  refreshToken: string | null;
  /** Epoch milliseconds. */
  expiresAt: number;
  scope: string;
  /** The raw id token (present when openid was granted). Read with accountEmailFromIdToken; never stored or logged. */
  idToken: string | null;
}

export type OAuthOutcome<T> =
  | { kind: "ok"; value: T }
  /**
   * The token endpoint answered HTTP 400 or 401. `error` is the RFC 6749 section 5.2 error string (for example
   * `invalid_grant`) when the body is JSON and carries one. Section 13 of the contracts document records NO token
   * error body, so nothing may depend on `error`: it is for display and logs of codes only.
   */
  | { kind: "refused"; status: number; error?: string }
  | { kind: "rate_limited" }
  /** Timeout, dropped connection, a 5xx, or an answer we cannot read: nothing is known. */
  | { kind: "unknown" };

const REVOKE_URL = "https://oauth2.googleapis.com/revoke";

function client(config: OAuthClientConfig, redirectUri: string | undefined, http: OAuthHttpOptions): OAuth2Client {
  const c = new OAuth2Client({
    clientId: config.clientId,
    clientSecret: config.clientSecret,
    redirectUri,
    useAuthRequestParameters: false,
    transporterOptions: {
      timeout: http.timeoutMs ?? 8000,
      ...(http.fetch ? { fetchImplementation: http.fetch } : {}),
    },
  });
  // The library switches retries ON for every token call it makes (`retry: true` on each request). Our rules
  // decide what is retried, so every request leaves here with retries off.
  c.transporter.interceptors.request.add({
    resolved: async (opts) => {
      opts.retry = false;
      opts.retryConfig = { ...opts.retryConfig, retry: 0, noResponseRetries: 0, shouldRetry: () => false };
      return opts;
    },
  });
  return c;
}

export function buildAuthorizationUrl(
  config: OAuthClientConfig,
  input: { redirectUri: string; state: string; loginHint?: string },
): string {
  return client(config, input.redirectUri, {}).generateAuthUrl({
    // offline is needed for a refresh token; consent makes Google send one again on a re-connect.
    access_type: "offline",
    prompt: "consent",
    scope: [...GOOGLE_SCOPES, ...SIGN_IN_SCOPES],
    state: input.state,
    ...(input.loginHint ? { login_hint: input.loginHint } : {}),
  });
}

/**
 * People can untick scopes on the consent screen (granular consent): all five are needed (three calendar scopes, openid
 * and email). Google may spell the email scope as its full URL.
 */
export function hasRequiredScopes(scope: string): boolean {
  const granted = new Set(scope.split(/\s+/).filter(Boolean));
  return GOOGLE_SCOPES.every((s) => granted.has(s)) && granted.has("openid") && (granted.has("email") || granted.has(EMAIL_SCOPE_URL));
}

/**
 * The account email from the id token. It is shown to people, and P26 uses it together with the calendar id to tell calendars
 * apart (a null email falls back to the connection id), so it must only ever come from here: never fill it from anything less
 * trusted. It is never an identity for sign-in. The token came straight from Google's token endpoint over HTTPS in the code
 * exchange, so the signature is not checked (provider-contracts.md section 19); the audience, issuer and verified flag are.
 * Anything unexpected is null.
 */
export function accountEmailFromIdToken(idToken: string | null, clientId: string): string | null {
  if (typeof idToken !== "string") return null;
  const parts = idToken.split(".");
  if (parts.length !== 3 || !parts[1]) return null;
  let claims: unknown;
  try {
    claims = JSON.parse(Buffer.from(parts[1], "base64url").toString("utf8"));
  } catch {
    return null;
  }
  if (!claims || typeof claims !== "object" || Array.isArray(claims)) return null;
  const c = claims as { aud?: unknown; iss?: unknown; email?: unknown; email_verified?: unknown };
  if (c.aud !== clientId) return null;
  if (c.iss !== "accounts.google.com" && c.iss !== "https://accounts.google.com") return null;
  // Google documents the flag as the string "true" in the id-token example and sends a boolean in practice: accept both.
  if (c.email_verified !== true && c.email_verified !== "true") return null;
  if (typeof c.email !== "string" || c.email.length === 0 || c.email.length > 254) return null;
  return c.email;
}

const PRIMARY_CALENDAR_URL = "https://www.googleapis.com/calendar/v3/calendars/primary";

/**
 * The id of this account's primary calendar, from calendars.get (the one place the id comes from; provider-contracts.md section 19).
 * Never the alias "primary": an answer that is not ok, not JSON, or has no usable id is null, and the caller saves
 * nothing. One try, eight seconds. The bearer token goes in the header, never the URL; nothing is logged or thrown.
 * `idTokenEmail` is unused in this version (it is the seam for a lookup that needs no extra scope).
 */
export async function primaryCalendarId(accessToken: string, idTokenEmail: string | null, http: OAuthHttpOptions = {}): Promise<string | null> {
  void idTokenEmail;
  try {
    const res = await (http.fetch ?? fetch)(PRIMARY_CALENDAR_URL, {
      method: "GET",
      headers: { Authorization: `Bearer ${accessToken}`, Accept: "application/json" },
      signal: AbortSignal.timeout(http.timeoutMs ?? 8000),
    });
    if (res.status !== 200) return null;
    const body: unknown = await res.json();
    const id = body && typeof body === "object" && !Array.isArray(body) ? (body as { id?: unknown }).id : undefined;
    if (typeof id !== "string" || id.length < 1 || id.length > 1024 || id === "primary") return null;
    return id;
  } catch {
    return null;
  }
}

/** Maps whatever the library threw. Reads only the status and, when it is a plain string, the `error` field. */
function outcomeOfError(e: unknown): OAuthOutcome<never> {
  const err = e as { status?: unknown; response?: { status?: unknown; data?: unknown } } | null;
  const raw = typeof err?.response?.status === "number" ? err.response.status : typeof err?.status === "number" ? err.status : undefined;
  if (raw === undefined) return { kind: "unknown" };
  if (raw === 429) return { kind: "rate_limited" };
  if (raw === 400 || raw === 401) {
    const data = err?.response?.data;
    // RFC 6749 section 5.2 shape: {"error": "invalid_grant"}. Optional, never relied on (see OAuthOutcome).
    const code = data && typeof data === "object" ? (data as { error?: unknown }).error : undefined;
    return { kind: "refused", status: raw, ...(typeof code === "string" && /^[a-z_]{1,40}$/.test(code) ? { error: code } : {}) };
  }
  return { kind: "unknown" };
}

export async function exchangeCode(
  config: OAuthClientConfig,
  input: { code: string; redirectUri: string },
  http: OAuthHttpOptions = {},
): Promise<OAuthOutcome<TokenSet>> {
  try {
    const { tokens } = await client(config, input.redirectUri, http).getToken(input.code);
    return tokensToSet(tokens);
  } catch (e) {
    return outcomeOfError(e);
  }
}

export async function refreshAccessToken(
  config: OAuthClientConfig,
  refreshToken: string,
  http: OAuthHttpOptions = {},
): Promise<OAuthOutcome<TokenSet>> {
  try {
    const c = client(config, undefined, http);
    c.setCredentials({ refresh_token: refreshToken });
    const { credentials } = await c.refreshAccessToken();
    return tokensToSet(credentials);
  } catch (e) {
    return outcomeOfError(e);
  }
}

/** Revoking a refresh token also kills its access tokens (and the project-level grant). 200 is success. */
export async function revokeToken(token: string, config: OAuthClientConfig, http: OAuthHttpOptions = {}): Promise<OAuthOutcome<null>> {
  try {
    const c = client(config, undefined, http);
    await c.transporter.request({ url: REVOKE_URL, method: "POST", data: new URLSearchParams({ token }), retry: false });
    return { kind: "ok", value: null };
  } catch (e) {
    return outcomeOfError(e);
  }
}

function tokensToSet(t: { access_token?: string | null; refresh_token?: string | null; expiry_date?: number | null; scope?: string; id_token?: string | null }): OAuthOutcome<TokenSet> {
  if (typeof t.access_token !== "string" || t.access_token === "" || typeof t.expiry_date !== "number") return { kind: "unknown" };
  return {
    kind: "ok",
    value: {
      accessToken: t.access_token,
      refreshToken: typeof t.refresh_token === "string" && t.refresh_token !== "" ? t.refresh_token : null,
      expiresAt: t.expiry_date,
      scope: typeof t.scope === "string" ? t.scope : "",
      idToken: typeof t.id_token === "string" && t.id_token !== "" ? t.id_token : null,
    },
  };
}
