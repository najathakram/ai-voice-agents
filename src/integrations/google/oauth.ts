import "server-only";

/**
 * Google OAuth 2.0 for a web server application. Built only from docs/contracts/provider-contracts.md section 7
 * and 4.3. No SDK, plain fetch with a timeout. PKCE is NOT used: the contracts document does not record it as
 * verified for this flow (a signed, single-use `state` is the documented protection).
 *
 * Nothing here logs, and no outcome carries a token in an error.
 */

export const AUTH_URL = "https://accounts.google.com/o/oauth2/v2/auth";
export const TOKEN_URL = "https://oauth2.googleapis.com/token";
export const REVOKE_URL = "https://oauth2.googleapis.com/revoke";

/** Narrowest documented pair that covers free/busy plus event write on calendars the person owns (section 4.3). */
export const FREEBUSY_SCOPE = "https://www.googleapis.com/auth/calendar.freebusy";
export const EVENTS_SCOPE = "https://www.googleapis.com/auth/calendar.events.owned";
export const GOOGLE_SCOPES: readonly string[] = [FREEBUSY_SCOPE, EVENTS_SCOPE];

export interface OAuthClientConfig {
  clientId: string;
  clientSecret: string;
}

export interface OAuthHttpOptions {
  fetch?: typeof fetch;
  timeoutMs?: number;
}

export interface TokenSet {
  accessToken: string;
  /** Only present on the first consent with access_type=offline. Keep the stored one when absent. */
  refreshToken: string | null;
  expiresInSeconds: number;
  scope: string;
}

export type OAuthOutcome<T> =
  | { kind: "ok"; value: T }
  /** Code invalid or already used (exchange) or token dead (refresh): the person must connect again. */
  | { kind: "invalid_grant" }
  | { kind: "rate_limited" }
  | { kind: "timeout" }
  | { kind: "failed"; status?: number };

export function buildAuthorizationUrl(input: { clientId: string; redirectUri: string; state: string; loginHint?: string }): string {
  const url = new URL(AUTH_URL);
  url.searchParams.set("client_id", input.clientId);
  url.searchParams.set("redirect_uri", input.redirectUri);
  url.searchParams.set("response_type", "code");
  url.searchParams.set("scope", GOOGLE_SCOPES.join(" "));
  // offline is needed for a refresh token; consent makes Google send one again on a re-connect.
  url.searchParams.set("access_type", "offline");
  url.searchParams.set("prompt", "consent");
  url.searchParams.set("state", input.state);
  if (input.loginHint) url.searchParams.set("login_hint", input.loginHint);
  return url.toString();
}

/** People can untick scopes on the consent screen (granular consent): both are needed. */
export function hasRequiredScopes(scope: string): boolean {
  const granted = new Set(scope.split(/\s+/).filter(Boolean));
  return GOOGLE_SCOPES.every((s) => granted.has(s));
}

async function postForm(url: string, form: Record<string, string>, opts: OAuthHttpOptions): Promise<OAuthOutcome<Record<string, unknown>>> {
  const doFetch = opts.fetch ?? fetch;
  let res: Response;
  try {
    res = await doFetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams(form).toString(),
      signal: AbortSignal.timeout(opts.timeoutMs ?? 8000),
    });
  } catch {
    return { kind: "timeout" };
  }
  let body: Record<string, unknown> = {};
  try {
    const parsed: unknown = await res.json();
    if (parsed && typeof parsed === "object") body = parsed as Record<string, unknown>;
  } catch {
    // An empty body is fine (revoke); anything else is judged by status.
  }
  if (res.ok) return { kind: "ok", value: body };
  // RFC 6749 error body: {"error":"invalid_grant"}; the contracts document records the name invalid_grant.
  if (body.error === "invalid_grant") return { kind: "invalid_grant" };
  if (res.status === 429) return { kind: "rate_limited" };
  return { kind: "failed", status: res.status };
}

function toTokenSet(body: Record<string, unknown>): TokenSet | null {
  const accessToken = body.access_token;
  const expires = body.expires_in;
  if (typeof accessToken !== "string" || accessToken === "" || typeof expires !== "number") return null;
  return {
    accessToken,
    refreshToken: typeof body.refresh_token === "string" && body.refresh_token !== "" ? body.refresh_token : null,
    expiresInSeconds: expires,
    scope: typeof body.scope === "string" ? body.scope : "",
  };
}

export async function exchangeCode(
  config: OAuthClientConfig,
  input: { code: string; redirectUri: string },
  opts: OAuthHttpOptions = {},
): Promise<OAuthOutcome<TokenSet>> {
  const r = await postForm(
    TOKEN_URL,
    {
      client_id: config.clientId,
      client_secret: config.clientSecret,
      code: input.code,
      grant_type: "authorization_code",
      redirect_uri: input.redirectUri,
    },
    opts,
  );
  if (r.kind !== "ok") return r;
  const set = toTokenSet(r.value);
  return set ? { kind: "ok", value: set } : { kind: "failed" };
}

export async function refreshAccessToken(
  config: OAuthClientConfig,
  refreshToken: string,
  opts: OAuthHttpOptions = {},
): Promise<OAuthOutcome<TokenSet>> {
  const r = await postForm(
    TOKEN_URL,
    { client_id: config.clientId, client_secret: config.clientSecret, grant_type: "refresh_token", refresh_token: refreshToken },
    opts,
  );
  if (r.kind !== "ok") return r;
  const set = toTokenSet(r.value);
  return set ? { kind: "ok", value: set } : { kind: "failed" };
}

/** Revoking a refresh token also kills its access tokens (and the project-level grant). 200 is success. */
export async function revokeToken(token: string, opts: OAuthHttpOptions = {}): Promise<OAuthOutcome<null>> {
  const r = await postForm(REVOKE_URL, { token }, opts);
  return r.kind === "ok" ? { kind: "ok", value: null } : r;
}
