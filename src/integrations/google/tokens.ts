import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import { decryptToken, encryptToken, TokenCryptoError } from "@/server/crypto";
import type { AccessTokenSource } from "./calendar";
import { refreshAccessToken, revokeToken, type OAuthClientConfig, type OAuthHttpOptions, type TokenSet } from "./oauth";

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

const aadFor = (tenantId: string, staffId: string) => `${tenantId}:${staffId}`;

/** Encrypts and stores the tokens of a new (or renewed) connection. Used by the OAuth callback. */
export async function storeConnection(
  service: SupabaseClient,
  config: GoogleConfig,
  input: { tenantId: string; staffId: string; providerCalendarId: string; accountEmail: string | null; tokens: TokenSet & { refreshToken: string }; now?: Date },
): Promise<{ ok: true; connectionId: string } | { ok: false }> {
  const plain: Plain = { accessToken: input.tokens.accessToken, refreshToken: input.tokens.refreshToken, scope: input.tokens.scope };
  const blob = encryptToken(JSON.stringify(plain), config.encryptionKey, aadFor(input.tenantId, input.staffId));
  const expiresAt = new Date((input.now ?? new Date()).getTime() + input.tokens.expiresInSeconds * 1000).toISOString();
  const { data, error } = await service.rpc("calendar_connection_save_service", {
    p_tenant_id: input.tenantId,
    p_staff_id: input.staffId,
    p_provider_calendar_id: input.providerCalendarId,
    p_account_email: input.accountEmail,
    p_ciphertext: blob.ciphertext,
    p_iv: blob.iv,
    p_auth_tag: blob.authTag,
    p_expires_at: expiresAt,
  });
  const id = (data as { id?: unknown } | null)?.id;
  if (error || typeof id !== "string") return { ok: false };
  return { ok: true, connectionId: id };
}

interface ConnectionRef {
  id: string;
  staffId: string;
}

/**
 * Bearer token for one connection. Refreshes when the stored access token is within 60 seconds of expiry (or after
 * a 401), stores the new one, and marks the connection `revoked` when Google says the grant is dead.
 */
export function createTokenSource(
  service: SupabaseClient,
  config: GoogleConfig,
  tenantId: string,
  connection: ConnectionRef,
  http: OAuthHttpOptions & { now?: () => Date } = {},
): AccessTokenSource {
  const now = http.now ?? (() => new Date());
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
        aadFor(tenantId, connection.staffId),
      );
      const plain = JSON.parse(text) as Plain;
      if (typeof plain.accessToken !== "string" || typeof plain.refreshToken !== "string") return "unreadable";
      return { plain, expiresAt: data.expires_at ? Date.parse(data.expires_at as string) : 0 };
    } catch (e) {
      if (e instanceof TokenCryptoError) return "unreadable";
      return "unreadable";
    }
  }

  async function markRevoked(code: string) {
    await service.rpc("calendar_connection_set_status_service", {
      p_tenant_id: tenantId,
      p_connection_id: connection.id,
      p_status: "revoked",
      p_error_code: code,
    });
  }

  return {
    async get() {
      if (cached && !forceRefresh && cached.expiresAt - now().getTime() > 60_000) {
        return { ok: true, accessToken: cached.accessToken };
      }
      const stored = await load();
      if (stored === "missing") return { ok: false, kind: "auth_revoked" };
      if (stored === "unreadable") return { ok: false, kind: "failed" };
      if (!forceRefresh && stored.expiresAt - now().getTime() > 60_000) {
        cached = { accessToken: stored.plain.accessToken, expiresAt: stored.expiresAt };
        return { ok: true, accessToken: stored.plain.accessToken };
      }

      const refreshed = await refreshAccessToken(config, stored.plain.refreshToken, http);
      if (refreshed.kind === "invalid_grant") {
        await markRevoked("auth_revoked");
        return { ok: false, kind: "auth_revoked" };
      }
      if (refreshed.kind !== "ok") {
        return { ok: false, kind: refreshed.kind === "timeout" ? "timeout" : refreshed.kind === "rate_limited" ? "rate_limited" : "failed" };
      }
      // The refresh answer carries no new refresh token (section 7): keep the stored one.
      const next: Plain = {
        accessToken: refreshed.value.accessToken,
        refreshToken: refreshed.value.refreshToken ?? stored.plain.refreshToken,
        scope: refreshed.value.scope || stored.plain.scope,
      };
      const expiresAt = now().getTime() + refreshed.value.expiresInSeconds * 1000;
      const blob = encryptToken(JSON.stringify(next), config.encryptionKey, aadFor(tenantId, connection.staffId));
      await service.rpc("calendar_token_rotate_service", {
        p_tenant_id: tenantId,
        p_connection_id: connection.id,
        p_ciphertext: blob.ciphertext,
        p_iv: blob.iv,
        p_auth_tag: blob.authTag,
        p_expires_at: new Date(expiresAt).toISOString(),
      });
      forceRefresh = false;
      cached = { accessToken: next.accessToken, expiresAt };
      return { ok: true, accessToken: next.accessToken };
    },
    invalidate() {
      cached = null;
      forceRefresh = true;
    },
  };
}

/**
 * "Disconnect": revokes the grant at Google (best effort, a refusal does not stop the disconnect) and marks the
 * connection revoked, which deletes the stored tokens. Returns whether the connection is now withdrawn.
 */
export async function disconnectConnection(
  service: SupabaseClient,
  config: GoogleConfig | null,
  tenantId: string,
  connection: ConnectionRef,
  http: OAuthHttpOptions = {},
): Promise<boolean> {
  if (config) {
    // A failure to read the token only skips the remote revoke; the local disconnect below still happens.
    const stored = await service
      .from("calendar_tokens")
      .select("ciphertext, iv, auth_tag")
      .eq("connection_id", connection.id)
      .eq("tenant_id", tenantId)
      .maybeSingle();
    if (stored.data) {
      try {
        const plain = JSON.parse(
          decryptToken(
            { ciphertext: stored.data.ciphertext as string, iv: stored.data.iv as string, authTag: stored.data.auth_tag as string },
            config.encryptionKey,
            aadFor(tenantId, connection.staffId),
          ),
        ) as Plain;
        await revokeToken(plain.refreshToken, http);
      } catch {
        // Unreadable token: nothing to revoke remotely.
      }
    }
  }
  const { data, error } = await service.rpc("calendar_connection_set_status_service", {
    p_tenant_id: tenantId,
    p_connection_id: connection.id,
    p_status: "revoked",
    p_error_code: "disconnected",
  });
  return !error && (data as { status?: string } | null)?.status === "revoked";
}
