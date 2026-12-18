"use server";

import "server-only";
import { revalidatePath } from "next/cache";
import { z } from "zod";
import { createClient } from "@/lib/supabase/server";
import { RESEND_GAP_SECONDS } from "@/modules/team/model";
import { sendInvitationEmail } from "@/modules/team/send";
import { loadAdminState } from "./context";
import { getConfig } from "@/server/config";
import { serverEnv } from "@/server/env";
import { keyRootValid } from "./keys";
import { connectAgent as runConnect } from "@/modules/receptionist/connect";
import { CONNECT_MESSAGES, connectMessage, type ConnectActionResult } from "@/modules/receptionist/connect-model";
import { connectDeps } from "@/modules/receptionist/connect-server";
import { CLEAR_FAILED, PROVIDERS, saveMessage, type ProviderId } from "./keys-model";
import { loadTenant } from "./queries";
import { runProviderTest } from "./secret-tests";
import { clearSecret, saveSecret } from "./secrets";
import {
  explainInviteRefusal,
  normalizeOwnerEmail,
  parseCreateAnswer,
  parseFirstOwnerAnswer,
  parseRevokeAnswer,
  parseStatusAnswer,
  sessionActiveFrom,
  type PlatformFailCode,
  type SetStatusResult,
} from "./model";

/**
 * Platform admin actions. Each is one audited database function on the person's OWN client: the database refuses anyone
 * who is not an admin with a fresh aal2 session, so a stale tab cannot do anything. `not_found` shows as "forbidden".
 * The invitation email goes through the same send path the team screen uses (that path holds the Auth admin call; nothing
 * under /admin touches the service client itself).
 */
type Fail = { ok: false; code: PlatformFailCode };
const fail = (code: PlatformFailCode): Fail => ({ ok: false, code });
const Id = z.uuid();
const Status = z.enum(["onboarding", "active", "suspended"]);
/** Shape only: the database judges the values and answers with the field that is wrong. */
const CreateInput = z.object({ name: z.string().max(400), slug: z.string().max(100), timezone: z.string().max(100), ownerEmail: z.string().max(400) });

async function adminOk(): Promise<boolean> {
  return (await loadAdminState()).access === "ok";
}

export type CreateAndInviteResult =
  | { ok: true; tenantId: string; invited: true; emailState: "sent" | "failed" | "unknown" }
  /** The business exists but the first owner invitation was not saved: the tenant page offers it again. */
  | { ok: true; tenantId: string; invited: false }
  | Fail;

/** New business plus its first owner invitation. The two steps are separate database calls; the result says which one landed. */
export async function createTenant(input: { name: string; slug: string; timezone: string; ownerEmail: string }): Promise<CreateAndInviteResult> {
  const parsed = CreateInput.safeParse(input);
  if (!parsed.success) return fail("invalid");
  const email = normalizeOwnerEmail(parsed.data.ownerEmail);
  if (!email) return fail("invalid_email");
  if (!(await adminOk())) return fail("forbidden");
  try {
    const supabase = await createClient();
    const made = await supabase.rpc("platform_tenant_create", { p_name: parsed.data.name, p_slug: parsed.data.slug, p_timezone: parsed.data.timezone });
    if (made.error) return fail("failed");
    const tenant = parseCreateAnswer(made.data);
    if (!tenant.ok) return tenant;
    revalidatePath("/admin");
    const invited = await inviteOwner(tenant.tenantId, email);
    if (!invited.ok) return { ok: true, tenantId: tenant.tenantId, invited: false };
    return { ok: true, tenantId: tenant.tenantId, invited: true, emailState: invited.emailState };
  } catch {
    return fail("failed");
  }
}

/**
 * `invitation_create` answers `not_found` for a lost admin session, the admin's own address and a business that already has
 * an owner. Re-read each fact on the person's own client (not `adminOk`: that is remembered for the whole request) and say the
 * true one.
 */
async function whyNotInvited(tenantId: string, email: string): Promise<PlatformFailCode> {
  const supabase = await createClient();
  const { data, error } = await supabase.rpc("platform_access");
  const sessionActive = sessionActiveFrom(error, data);
  const { data: claims } = await supabase.auth.getClaims();
  const own = claims?.claims?.email;
  const tenant = sessionActive === true ? await loadTenant(tenantId) : null;
  return explainInviteRefusal({
    sessionActive,
    ownAddress: typeof own === "string" && own.trim().toLowerCase() === email,
    activeOwners: tenant ? tenant.activeOwners : null,
  });
}

async function inviteOwner(tenantId: string, email: string): Promise<{ ok: true; emailState: "sent" | "failed" | "unknown" } | Fail> {
  const supabase = await createClient();
  const { data, error } = await supabase.rpc("invitation_create", { p_tenant_id: tenantId, p_email: email, p_role: "owner" });
  if (error) return fail("failed");
  const made = parseFirstOwnerAnswer(data);
  // An open invitation from an earlier try (the database has already checked the admin, the no-owner rule and the address):
  // send that one again, so the screen's "try again" works and answers like a first send.
  const invitationId = made.ok ? made.invitationId : made.code === "already_invited" ? made.invitationId : undefined;
  if (!invitationId) {
    if (made.ok) return fail("failed");
    return fail(made.code === "forbidden" ? await whyNotInvited(tenantId, email) : made.code);
  }
  try {
    const sent = await sendInvitationEmail(invitationId, { tenantId, minGapSeconds: RESEND_GAP_SECONDS });
    if (sent.status === "too_soon") return fail("too_soon");
    return { ok: true, emailState: sent.status === "done" ? (sent.state === "sent" ? "sent" : sent.state === "failed" ? "failed" : "unknown") : "unknown" };
  } catch {
    return { ok: true, emailState: "unknown" };
  }
}

/** The first owner invitation for a business that has no owner (the database refuses anything else, and the admin's own address). */
export async function inviteFirstOwner(input: { tenantId: string; ownerEmail: string }): Promise<{ ok: true; emailState: "sent" | "failed" | "unknown" } | Fail> {
  const id = Id.safeParse(input?.tenantId);
  const email = normalizeOwnerEmail(input?.ownerEmail);
  if (!id.success) return fail("invalid");
  if (!email) return fail("invalid_email");
  if (!(await adminOk())) return fail("forbidden");
  try {
    const r = await inviteOwner(id.data, email);
    if (r.ok) revalidatePath(`/admin/tenants/${id.data}`);
    return r;
  } catch {
    return fail("failed");
  }
}

/** Suspend or resume. `expected` is the status the screen showed; the database refuses a stale one. */
export async function setTenantStatus(input: { tenantId: string; to: "suspended" | "active"; expected: "onboarding" | "active" | "suspended" }): Promise<SetStatusResult> {
  const id = Id.safeParse(input?.tenantId);
  const to = z.enum(["suspended", "active"]).safeParse(input?.to);
  const expected = Status.safeParse(input?.expected);
  if (!id.success || !to.success || !expected.success) return fail("invalid");
  if (!(await adminOk())) return fail("forbidden");
  try {
    const supabase = await createClient();
    const { data, error } = await supabase.rpc("platform_tenant_set_status", { p_tenant_id: id.data, p_status: to.data, p_expected_status: expected.data });
    if (error) return fail("failed");
    const r = parseStatusAnswer(data);
    revalidatePath("/admin");
    revalidatePath(`/admin/tenants/${id.data}`);
    return r;
  } catch {
    return fail("failed");
  }
}

/**
 * Withdraw an open first owner invitation. The database answers `not_found` for every refusal, so after one the business is
 * re-read: unreadable means the admin session ended, readable means the page was behind (an owner joined, or it was already withdrawn).
 */
export async function revokeFirstOwnerInvitation(input: { tenantId: string; invitationId: string }): Promise<{ ok: true } | Fail> {
  const tenantId = Id.safeParse(input?.tenantId);
  const invitationId = Id.safeParse(input?.invitationId);
  if (!tenantId.success || !invitationId.success) return fail("invalid");
  if (!(await adminOk())) return fail("forbidden");
  try {
    const supabase = await createClient();
    const { data, error } = await supabase.rpc("platform_first_owner_invitation_revoke", { p_tenant_id: tenantId.data, p_invitation_id: invitationId.data });
    if (error) return fail("failed");
    const answer = parseRevokeAnswer(data);
    revalidatePath(`/admin/tenants/${tenantId.data}`);
    if (answer === "done") return { ok: true };
    if (answer === "failed") return fail("failed");
    return fail((await loadTenant(tenantId.data)) ? "stale" : "forbidden");
  } catch {
    return fail("failed");
  }
}

export type SaveKeyResult = { ok: true; last4: string } | { ok: false; message: string };

/** Saves one provider value on the admin's OWN client (the database refuses anyone else). The answer never carries the value. */
export async function saveProviderKey(input: { name: string; value: string }): Promise<SaveKeyResult> {
  const name = z.string().max(100).safeParse(input?.name);
  const value = z.string().max(8000).safeParse(input?.value);
  if (!name.success || !value.success) return { ok: false, message: saveMessage("failed") };
  if (!(await adminOk())) return { ok: false, message: saveMessage("forbidden") };
  try {
    const r = await saveSecret(await createClient(), name.data, value.data);
    if (!r.ok) return { ok: false, message: saveMessage(r.reason) };
    revalidatePath("/admin/keys");
    return { ok: true, last4: r.last4 };
  } catch {
    return { ok: false, message: saveMessage("failed") };
  }
}

export type ClearKeyResult = { ok: true } | { ok: false; message: string };

/** Clears one stored value on the admin's OWN client (the database refuses anyone else). Nothing about the value is read or returned. */
export async function clearProviderKey(input: { name: string }): Promise<ClearKeyResult> {
  const name = z.string().max(100).safeParse(input?.name);
  if (!name.success) return { ok: false, message: CLEAR_FAILED };
  if (!(await adminOk())) return { ok: false, message: saveMessage("forbidden") };
  try {
    const r = await clearSecret(await createClient(), name.data);
    if (!r.ok) return { ok: false, message: r.reason === "not_found" ? saveMessage("forbidden") : CLEAR_FAILED };
    revalidatePath("/admin/keys");
    return { ok: true };
  } catch {
    return { ok: false, message: CLEAR_FAILED };
  }
}

export type TestKeyResult = { ok: boolean; message: string };

/**
 * Test connection: one read-only call with the values the app really uses (stored over hosting), then the result is recorded
 * (`platform_secret_tested`, provider and ok only). A provider that could not be reached records nothing.
 */
export async function testProviderKeys(provider: ProviderId): Promise<TestKeyResult> {
  if (!PROVIDERS.some((p) => p.id === provider)) return { ok: false, message: saveMessage("failed") };
  if (!(await adminOk())) return { ok: false, message: saveMessage("forbidden") };
  try {
    const creds = { ...(await getConfig()), keyRootValid: keyRootValid(serverEnv().TOKEN_ENCRYPTION_KEY) };
    const r = await runProviderTest(provider, creds);
    if (!r.conclusive) return { ok: false, message: r.message };
    const { data, error } = await (await createClient()).rpc("platform_secret_tested", { p_provider: provider, p_ok: r.ok });
    revalidatePath("/admin/keys");
    if ((data as { error?: string } | null)?.error === "not_found") return { ok: false, message: saveMessage("forbidden") };
    return { ok: r.ok, message: error || !(data as { ok?: boolean } | null)?.ok ? `${r.message} The result could not be recorded.` : r.message };
  } catch {
    return { ok: false, message: "The test could not run. Check that hosting has TOKEN_ENCRYPTION_KEY and the database migrations are applied, then try again." };
  }
}

/**
 * P51: connect a Phonic agent and a phone number to a business, move the number of a connected one, or repair its connection.
 * Same guard as the key actions (admin, aal2, fresh code); the work itself needs the service role (a service-only database
 * function), so it runs in the receptionist module and its dependencies are built only AFTER the admin check passes. The
 * answer is a plain sentence; it never carries a secret, an id or a provider message.
 */
async function runConnectAction(tenantId: string, number: string | null): Promise<ConnectActionResult> {
  const id = Id.safeParse(tenantId);
  const n = number === null ? { success: true as const, data: null } : z.string().max(40).safeParse(number);
  if (!id.success || !n.success) return { ok: false, message: CONNECT_MESSAGES.failed };
  if (!(await adminOk())) return { ok: false, message: CONNECT_MESSAGES.forbidden };
  try {
    const { data: claims } = await (await createClient()).auth.getClaims();
    const deps = await connectDeps(id.data, typeof claims?.claims?.sub === "string" ? claims.claims.sub : null);
    if (!deps) return { ok: false, message: CONNECT_MESSAGES.failed };
    // A repair (no number) takes the agent's number inside runConnect, after it holds the lease.
    const r = await runConnect(deps, id.data, n.data?.trim() ?? null, { repair: n.data === null });
    revalidatePath(`/admin/tenants/${id.data}`);
    return r.ok ? { ok: true, state: r.value.state } : { ok: false, message: connectMessage(r.reason, r.changed, r.numberOnly) };
  } catch {
    return { ok: false, message: CONNECT_MESSAGES.failed };
  }
}

export async function connectAgent(tenantId: string, number: string): Promise<ConnectActionResult> {
  return runConnectAction(tenantId, number);
}

/** The same path with the agent's current number: a new secret, every tool written again; prompt, greeting and tool list untouched. */
export async function repairConnection(tenantId: string): Promise<ConnectActionResult> {
  return runConnectAction(tenantId, null);
}

// ---------------------------------------------------------------- the setup fee refund (Q51)
const RefundIds = z.object({ tenantId: z.uuid(), refundId: z.uuid() });

/** One audited database move on the person's own client. `false` from the database is "the screen was stale". */
async function refundMove(tenantId: string, fn: string, args: Record<string, unknown>): Promise<{ ok: true } | Fail> {
  if (!(await adminOk())) return fail("forbidden");
  try {
    const supabase = await createClient();
    const { data, error } = await supabase.rpc(fn, args);
    revalidatePath("/admin");
    revalidatePath(`/admin/tenants/${tenantId}`);
    if (error) return fail(error.code === "42501" ? "forbidden" : error.code === "22023" ? "invalid" : "failed");
    return data === true ? { ok: true } : fail("stale");
  } catch {
    return fail("failed");
  }
}

/** "No refund: this was a real call." The picked call must be a candidate of this business, the row proposed or held. */
export async function confirmFirstCall(input: { tenantId: string; refundId: string; from: "proposed" | "held"; callId: string }): Promise<{ ok: true } | Fail> {
  const ids = RefundIds.safeParse(input);
  const rest = z.object({ from: z.enum(["proposed", "held"]), callId: z.uuid() }).safeParse(input);
  if (!ids.success || !rest.success) return fail("invalid");
  return refundMove(ids.data.tenantId, "billing_confirm_first_call", { p_id: ids.data.refundId, p_from: rest.data.from, p_call_id: rest.data.callId });
}

/** Approve carries the key of the facts the screen showed; a call that arrived, changed or went, or a changed amount, is "stale". */
export async function approveRefund(input: { tenantId: string; refundId: string; from: "proposed" | "failed"; factsKey: string }): Promise<{ ok: true } | Fail> {
  const ids = RefundIds.safeParse(input);
  const rest = z.object({ from: z.enum(["proposed", "failed"]), factsKey: z.string().min(1).max(64) }).safeParse(input);
  if (!ids.success || !rest.success) return fail("invalid");
  return refundMove(ids.data.tenantId, "billing_approve_refund", { p_id: ids.data.refundId, p_from: rest.data.from, p_facts_key: rest.data.factsKey });
}

/** "Close without refund": only a held row (the screen offers it nowhere else). */
export async function closeRefund(input: { tenantId: string; refundId: string }): Promise<{ ok: true } | Fail> {
  const ids = RefundIds.safeParse(input);
  if (!ids.success) return fail("invalid");
  return refundMove(ids.data.tenantId, "billing_decline_refund", { p_id: ids.data.refundId, p_from: "held" });
}

/** "Send back for approval": a held row goes to proposed with the amount the admin states. */
export async function releaseRefund(input: { tenantId: string; refundId: string; amountCents: number }): Promise<{ ok: true } | Fail> {
  const ids = RefundIds.safeParse(input);
  const rest = z.object({ amountCents: z.number().int().min(1).max(100_000_000) }).safeParse(input);
  if (!ids.success || !rest.success) return fail("invalid");
  return refundMove(ids.data.tenantId, "billing_release_hold", { p_id: ids.data.refundId, p_amount_cents: rest.data.amountCents });
}

/** "Check again": a wrong "no refund" or a wrong close is undone until a refund is submitted. */
export async function reopenRefund(input: { tenantId: string; refundId: string; from: "ended_live" | "canceled" }): Promise<{ ok: true } | Fail> {
  const ids = RefundIds.safeParse(input);
  const rest = z.object({ from: z.enum(["ended_live", "canceled"]) }).safeParse(input);
  if (!ids.success || !rest.success) return fail("invalid");
  return refundMove(ids.data.tenantId, "billing_reopen_refund", { p_id: ids.data.refundId, p_from: rest.data.from });
}
