import "server-only";
import { randomUUID } from "node:crypto";
import type { SupabaseClient } from "@supabase/supabase-js";
import { decryptToken, encryptToken } from "@/server/crypto";
import type { AccessTokenSource } from "./calendar";
import { hasRequiredScopes, refreshAccessToken, revokeToken, type OAuthClientConfig, type OAuthHttpOptions, type TokenSet } from "./oauth";

/**
 * Where the OAuth tokens live and how they are used. The database holds ONLY ciphertext (AES-256-GCM, key from
 * TOKEN_ENCRYPTION_KEY); the plaintext exists in memory for the length of one request. Reads and writes use the
 * service client: the token table has no grant and no policy for signed-in users.
 *
 * Nothing in this file logs, and no return value carries a token except `get()`, which hands the access token to
 * the calendar adapter and nowhere else.
 */

export interface GoogleConfig extends OAuthClientConfig {
  /** base64, 32 bytes */
  encryptionKey: string;
}

/** Null when Google sign-in has not been set up for this workspace (any of the three values is missing). */
export function googleConfigFrom(env: {
  GOOGLE_CLIENT_ID?: string;
  GOOGLE_CLIENT_SECRET?: string;
  TOKEN_ENCRYPTION_KEY?: string;
}): GoogleConfig | null {
  if (!env.GOOGLE_CLIENT_ID || !env.GOOGLE_CLIENT_SECRET || !env.TOKEN_ENCRYPTION_KEY) return null;
  return { clientId: env.GOOGLE_CLIENT_ID, clientSecret: env.GOOGLE_CLIENT_SECRET, encryptionKey: env.TOKEN_ENCRYPTION_KEY };
}

interface Plain {
  accessToken: string;
  refreshToken: string;
  scope: string;
}

/** The ciphertext is bound to its own connection: a blob copied onto another connection cannot be decrypted. */
const aadFor = (tenantId: string, connectionId: string) => `${tenantId}:${connectionId}`;

/** Encrypts and stores the tokens of a new (or renewed) connection. Used by the OAuth callback. */
export async function storeConnection(
  service: SupabaseClient,
  config: GoogleConfig,
  input: { tenantId: string; staffId: string; providerCalendarId: string; accountEmail: string | null; tokens: Omit<TokenSet, "refreshToken" | "idToken"> & { refreshToken: string } },
): Promise<{ ok: true; connectionId: string } | { ok: false }> {
  const plain: Plain = { accessToken: input.tokens.accessToken, refreshToken: input.tokens.refreshToken, scope: input.tokens.scope };
  const expiresAt = new Date(input.tokens.expiresAt).toISOString();
  // Every connect is a NEW connection with a new id (J5): the database replaces the person's earlier connection and
  // flags its visits. The id is chosen before encrypting because it is part of the additional authenticated data.
  const connectionId = randomUUID();
  const blob = encryptToken(JSON.stringify(plain), config.encryptionKey, aadFor(input.tenantId, connectionId));
  const { data, error } = await service.rpc("calendar_connection_save_service", {
    p_tenant_id: input.tenantId,
    p_staff_id: input.staffId,
    p_connection_id: connectionId,
    p_provider_calendar_id: input.providerCalendarId,
    p_account_email: input.accountEmail,
    p_ciphertext: blob.ciphertext,
    p_iv: blob.iv,
    p_auth_tag: blob.authTag,
    p_expires_at: expiresAt,
  });
  if (error) return { ok: false };
  const answer = data as { id?: unknown; error?: unknown } | null;
  if (answer && typeof answer.id === "string" && !answer.error) return { ok: true, connectionId: answer.id };
  return { ok: false };
}

interface ConnectionRef {
  id: string;
}

const REFRESH_CLAIM_SECONDS = 30;
const REFRESH_WAIT_MS = 400;

/**
 * Bearer token for one connection. Refreshes when the stored access token is within 60 seconds of expiry (or after
 * a 401). One refresh at a time per connection (a claim on the connection row), so two requests never refresh at
 * once. A refresh the token endpoint refuses (HTTP 400 or 401) is counted by the database; at the third counted
 * failure, at least ten minutes apart, the connection becomes `error`. Until then the answer is `unavailable`:
 * nothing was sent, nothing is known.
 */
export function createTokenSource(
  service: SupabaseClient,
  config: GoogleConfig,
  tenantId: string,
  connection: ConnectionRef,
  http: OAuthHttpOptions & { now?: () => Date; sleep?: (ms: number) => Promise<void> } = {},
): AccessTokenSource {
  const now = http.now ?? (() => new Date());
  const sleep = http.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  let cached: { accessToken: string; expiresAt: number } | null = null;
  let forceRefresh = false;

  async function load(): Promise<{ plain: Plain; expiresAt: number } | "missing" | "unreadable"> {
    const { data, error } = await service
      .from("calendar_tokens")
      .select("ciphertext, iv, auth_tag, expires_at")
      .eq("connection_id", connection.id)
      .eq("tenant_id", tenantId)
      .maybeSingle();
    if (error) return "unreadable";
    if (!data) return "missing";
    try {
      const text = decryptToken(
        { ciphertext: data.ciphertext as string, iv: data.iv as string, authTag: data.auth_tag as string },
        config.encryptionKey,
        aadFor(tenantId, connection.id),
      );
      const plain = JSON.parse(text) as Plain;
      if (typeof plain.accessToken !== "string" || typeof plain.refreshToken !== "string") return "unreadable";
      return { plain, expiresAt: data.expires_at ? Date.parse(data.expires_at as string) : 0 };
    } catch {
      return "unreadable";
    }
  }

  const fresh = (expiresAt: number) => expiresAt - now().getTime() > 60_000;

  async function noteUnavailable(): Promise<void> {
    await service.rpc("calendar_connection_note_available_service", {
      p_tenant_id: tenantId,
      p_connection_id: connection.id,
      p_available: false,
    });
  }

  async function release(claim: string): Promise<void> {
    await service.rpc("calendar_refresh_release_service", { p_tenant_id: tenantId, p_connection_id: connection.id, p_token: claim });
  }

  type Got = Awaited<ReturnType<AccessTokenSource["get"]>>;

  async function refresh(): Promise<Got> {
    const claim = randomUUID();
    const { data: claimed, error } = await service.rpc("calendar_refresh_claim_service", {
      p_tenant_id: tenantId,
      p_connection_id: connection.id,
      p_token: claim,
      p_seconds: REFRESH_CLAIM_SECONDS,
    });
    if (error) return { ok: false, kind: "unavailable" };
    if (claimed !== true) {
      // Someone else is refreshing this connection right now: wait a moment and use what they stored.
      for (let i = 0; i < 3; i += 1) {
        await sleep(REFRESH_WAIT_MS);
        const again = await load();
        if (typeof again !== "string" && fresh(again.expiresAt)) {
          cached = { accessToken: again.plain.accessToken, expiresAt: again.expiresAt };
          forceRefresh = false;
          return { ok: true, accessToken: again.plain.accessToken };
        }
      }
      return { ok: false, kind: "unavailable" };
    }

    // Read again now that the claim is ours: the refresh may have been done just before we got here.
    const stored = await load();
    if (typeof stored === "string") {
      await release(claim);
      await noteUnavailable();
      return { ok: false, kind: "unavailable" };
    }
    if (!forceRefresh && fresh(stored.expiresAt)) {
      await release(claim);
      cached = { accessToken: stored.plain.accessToken, expiresAt: stored.expiresAt };
      return { ok: true, accessToken: stored.plain.accessToken };
    }

    const refreshed = await refreshAccessToken(config, stored.plain.refreshToken, http);
    if (refreshed.kind === "refused") {
      const { data } = await service.rpc("calendar_refresh_failed_service", {
        p_tenant_id: tenantId,
        p_connection_id: connection.id,
        p_token: claim,
      });
      cached = null;
      return { ok: false, kind: (data as { status?: string } | null)?.status === "error" ? "auth_revoked" : "unavailable" };
    }
    if (refreshed.kind !== "ok") {
      await release(claim);
      if (refreshed.kind === "unknown") await noteUnavailable();
      return { ok: false, kind: refreshed.kind === "rate_limited" ? "rate_limited" : "unavailable" };
    }
    // A refresh that reports a narrower grant than we need (a box unticked or withdrawn at Google) cannot do the job: say Reconnect now.
    if (refreshed.value.scope && !hasRequiredScopes(refreshed.value.scope)) {
      await release(claim);
      await service.rpc("calendar_connection_set_status_service", { p_tenant_id: tenantId, p_connection_id: connection.id, p_status: "error", p_error_code: "missing_scope" });
      cached = null;
      return { ok: false, kind: "auth_revoked" };
    }
    // The refresh answer carries no new refresh token (section 7): keep the stored one.
    const next: Plain = {
      accessToken: refreshed.value.accessToken,
      refreshToken: refreshed.value.refreshToken ?? stored.plain.refreshToken,
      scope: refreshed.value.scope || stored.plain.scope,
    };
    const blob = encryptToken(JSON.stringify(next), config.encryptionKey, aadFor(tenantId, connection.id));
    const { data: rotated, error: rotateError } = await service.rpc("calendar_token_rotate_service", {
      p_tenant_id: tenantId,
      p_connection_id: connection.id,
      p_ciphertext: blob.ciphertext,
      p_iv: blob.iv,
      p_auth_tag: blob.authTag,
      p_expires_at: new Date(refreshed.value.expiresAt).toISOString(),
    });
    // Rotation clears the claim; when it did not run, give the claim back so the next call can try.
    if (rotateError || rotated !== true) await release(claim);
    forceRefresh = false;
    cached = { accessToken: next.accessToken, expiresAt: refreshed.value.expiresAt };
    return { ok: true, accessToken: next.accessToken };
  }

  return {
    async get() {
      if (cached && !forceRefresh && fresh(cached.expiresAt)) {
        return { ok: true, accessToken: cached.accessToken };
      }
      const stored = await load();
      if (typeof stored === "string") {
        await noteUnavailable();
        return { ok: false, kind: "unavailable" };
      }
      if (!forceRefresh && fresh(stored.expiresAt)) {
        cached = { accessToken: stored.plain.accessToken, expiresAt: stored.expiresAt };
        return { ok: true, accessToken: stored.plain.accessToken };
      }
      return refresh();
    },
    invalidate() {
      cached = null;
      forceRefresh = true;
    },
  };
}

/** The stored refresh token of a connection, or null when it is missing or unreadable. Never throws. */
async function readRefreshToken(service: SupabaseClient, config: GoogleConfig, tenantId: string, connectionId: string): Promise<string | null> {
  try {
    const stored = await service
      .from("calendar_tokens")
      .select("ciphertext, iv, auth_tag")
      .eq("connection_id", connectionId)
      .eq("tenant_id", tenantId)
      .maybeSingle();
    if (!stored.data) return null;
    const plain = JSON.parse(
      decryptToken(
        { ciphertext: stored.data.ciphertext as string, iv: stored.data.iv as string, authTag: stored.data.auth_tag as string },
        config.encryptionKey,
        aadFor(tenantId, connectionId),
      ),
    ) as Plain;
    return plain.refreshToken;
  } catch {
    return null;
  }
}

/**
 * A reconnect that saved while the disconnect was still running holds tokens Google may just have killed with the revoke
 * (a revoke ends the whole grant). Tries one refresh of the person's newer connection; if Google refuses it as
 * `invalid_grant` the connection is marked error at once, so the page asks for a reconnect instead of the person's
 * calendar going dark for several refresh failures. A live answer is left alone. Never throws.
 */
async function settleNewerConnection(service: SupabaseClient, config: GoogleConfig, tenantId: string, oldId: string, http: OAuthHttpOptions): Promise<void> {
  try {
    const old = await service.from("calendar_connections").select("staff_id").eq("id", oldId).eq("tenant_id", tenantId).maybeSingle();
    if (!old.data) return;
    const newer = await service
      .from("calendar_connections")
      .select("id")
      .eq("tenant_id", tenantId)
      .eq("staff_id", old.data.staff_id as string)
      .eq("status", "connected")
      .neq("id", oldId)
      .maybeSingle();
    if (!newer.data) return;
    const refreshToken = await readRefreshToken(service, config, tenantId, newer.data.id as string);
    if (!refreshToken) return;
    const answer = await refreshAccessToken(config, refreshToken, http);
    if (answer.kind === "refused" && answer.error === "invalid_grant") {
      await service.rpc("calendar_connection_set_status_service", {
        p_tenant_id: tenantId,
        p_connection_id: newer.data.id as string,
        p_status: "error",
        p_error_code: "auth_revoked",
      });
    }
  } catch {
    // Best effort: the normal refresh path finds a dead grant too, only later.
  }
}

/**
 * "Disconnect": marks the connection revoked (which deletes the stored tokens), and only if the database did that, revokes
 * the grant at Google (best effort, a refusal does not stop the disconnect). The order matters: a revoke at Google kills the
 * whole grant, including the tokens of a reconnect that replaced this connection a moment ago, so a connection the database
 * no longer calls live must never trigger one. A reconnect that saved after the database step is checked afterwards
 * (`settleNewerConnection`). Returns whether the connection is now withdrawn.
 */
export async function disconnectConnection(
  service: SupabaseClient,
  config: GoogleConfig | null,
  tenantId: string,
  connection: ConnectionRef,
  http: OAuthHttpOptions = {},
): Promise<boolean> {
  // Read before the database deletes the tokens. A failure to read only skips the remote revoke.
  const refreshToken = config ? await readRefreshToken(service, config, tenantId, connection.id) : null;
  const { data, error } = await service.rpc("calendar_connection_set_status_service", {
    p_tenant_id: tenantId,
    p_connection_id: connection.id,
    p_status: "revoked",
    p_error_code: "disconnected",
  });
  const revoked = !error && (data as { status?: string } | null)?.status === "revoked";
  if (revoked && config && refreshToken) {
    const remote = await revokeToken(refreshToken, config, http);
    if (remote.kind === "ok") await settleNewerConnection(service, config, tenantId, connection.id, http);
  }
  return revoked;
}
