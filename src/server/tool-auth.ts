import "server-only";
import { createHash, timingSafeEqual } from "node:crypto";
import { SERVICE_RPC } from "@/modules/receptionist/types";
import { createServiceClient } from "@/server/supabase-admin";

/**
 * Tool endpoint authentication. Phonic sends `Authorization: Bearer <agentId>.<secret>` (the header is set
 * once per agent in endpoint_headers). The tenant comes only from the credential row, never from the body.
 */

export interface ToolAuth {
  tenantId: string;
  agentId: string;
}

export interface CredentialRow {
  tenant_id: string;
  secret_hash: string;
  revoked: boolean;
}

export type CredentialLookup = (agentId: string) => Promise<CredentialRow[]>;
export type DigestCompare = (a: Buffer, b: Buffer) => boolean;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const HEX64 = /^[0-9a-f]{64}$/i;

/** What an unknown, revoked or malformed credential is compared against, so the work done is the same. */
const DUMMY_DIGEST = createHash("sha256").update("tool-auth-dummy-digest").digest();

export function parseToolBearer(headers: Headers): { agentId: string; secret: string } | null {
  const match = /^Bearer (.+)$/.exec(headers.get("authorization") ?? "");
  const token = match?.[1];
  if (!token) return null;
  const parts = token.split(".");
  if (parts.length !== 2) return null;
  const [agentId, secret] = parts;
  if (!agentId || !secret || !UUID.test(agentId)) return null;
  return { agentId: agentId.toLowerCase(), secret };
}

export async function lookupCredentialRows(agentId: string): Promise<CredentialRow[]> {
  const { data, error } = await createServiceClient().rpc(SERVICE_RPC.toolCredentialLookup, { p_agent_id: agentId });
  if (error) throw new Error("credential_lookup_failed");
  return (data ?? []) as CredentialRow[];
}

/**
 * Returns the tenant and agent for a valid key, else null. Only the newest credential row of the agent can
 * match, and only while it is not revoked (an old secret after a rotation fails). Exactly one digest
 * comparison runs on every path; unknown agents compare against a fixed dummy digest.
 * A lookup failure throws: that is an outage, not a bad key.
 */
export async function authenticateTool(
  headers: Headers,
  lookup: CredentialLookup = lookupCredentialRows,
  compare: DigestCompare = (a, b) => timingSafeEqual(a, b),
): Promise<ToolAuth | null> {
  const parsed = parseToolBearer(headers);
  const supplied = createHash("sha256")
    .update(parsed?.secret ?? "")
    .digest();
  const rows = parsed ? await lookup(parsed.agentId) : [];
  const newest = rows[0];
  const usable = Boolean(parsed && newest && !newest.revoked && HEX64.test(newest.secret_hash));
  const expected = usable ? Buffer.from(newest!.secret_hash, "hex") : DUMMY_DIGEST;
  const equal = compare(supplied, expected);
  if (!usable || !equal || !parsed || !newest) return null;
  return { tenantId: newest.tenant_id, agentId: parsed.agentId };
}
