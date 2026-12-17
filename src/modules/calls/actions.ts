"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { createClient } from "@/lib/supabase/server";
import type { FollowUpStatus } from "./types";
import { AuthorizationError, requireRole } from "@/modules/tenancy/context";
import { STALE_TENANT_TEXT } from "@/modules/tenancy/model";

const Input = z.object({
  callId: z.uuid(),
  status: z.enum(["none", "needs_action", "done"]),
});

export type FollowUpResult = { ok: boolean; message: string; signedOut?: true };

/** SRS-10: any member may set follow-up status on their tenant's calls. Audited. */
async function applyFollowUp(tenantId: string, callId: unknown, status: unknown): Promise<FollowUpResult> {
  const parsed = Input.safeParse({ callId, status });
  if (!parsed.success) return { ok: false, message: "That change could not be saved." };

  let ctx;
  try {
    ctx = await requireRole(["owner", "manager", "staff"], tenantId);
  } catch (e) {
    if (e instanceof AuthorizationError && e.reason === "unauthenticated") {
      return { ok: false, message: "You have been signed out. Sign in to continue.", signedOut: true };
    }
    if (e instanceof AuthorizationError && e.reason === "stale_tenant") return { ok: false, message: STALE_TENANT_TEXT };
    if (e instanceof AuthorizationError) return { ok: false, message: "You no longer have access to this business." };
    throw e;
  }

  // One RPC: membership check, update and audit row commit together (migration 0300, review F2).
  const supabase = await createClient();
  const { data: updated, error } = await supabase.rpc("set_follow_up_status", {
    p_tenant_id: ctx.active.tenantId,
    p_call_id: parsed.data.callId,
    p_status: parsed.data.status,
  });
  if (error || updated !== true) return { ok: false, message: "That change could not be saved. Try again." };

  revalidatePath(`/calls/${parsed.data.callId}`);
  revalidatePath("/calls");
  revalidatePath("/");
  return { ok: true, message: parsed.data.status === "done" ? "Marked as done." : parsed.data.status === "needs_action" ? "Marked as needing follow-up." : "Follow-up cleared." };
}

/** Programmatic entry for client components (Today queue). Same validation, role check and RPC. */
export async function setFollowUp(tenantId: string, callId: string, status: FollowUpStatus): Promise<FollowUpResult> {
  return applyFollowUp(tenantId, callId, status);
}

const Status = z.enum(["none", "needs_action", "done"]);
const ManyInput = z.object({ callIds: z.array(z.uuid()).min(1).max(100), statuses: z.array(Status), onlyIf: Status.nullable() });
const Changed = z.array(z.object({ id: z.uuid(), from: Status }));

/** A call a list save really changed, and the state it was in before. */
export type FollowUpChange = { id: string; from: FollowUpStatus };

/** One all-or-nothing save for a list of calls (migration 0300, `set_follow_up_status_many`). Null means refused; "stale_tenant" means the page is for another business. */
async function applyMany(tenantId: string, callIds: string[], statuses: FollowUpStatus[], onlyIf: FollowUpStatus | null): Promise<FollowUpChange[] | null | "stale_tenant"> {
  const parsed = ManyInput.safeParse({ callIds, statuses, onlyIf });
  if (!parsed.success || new Set(parsed.data.callIds).size !== parsed.data.callIds.length || parsed.data.statuses.length !== parsed.data.callIds.length) return null;

  let ctx;
  try {
    ctx = await requireRole(["owner", "manager", "staff"], tenantId);
  } catch (e) {
    if (e instanceof AuthorizationError) return e.reason === "stale_tenant" ? "stale_tenant" : null;
    throw e;
  }

  const supabase = await createClient();
  const { data, error } = await supabase.rpc("set_follow_up_status_many", {
    p_tenant_id: ctx.active.tenantId,
    p_call_ids: parsed.data.callIds,
    p_statuses: parsed.data.statuses,
    ...(parsed.data.onlyIf ? { p_only_if: parsed.data.onlyIf } : {}),
  });
  const changed = Changed.safeParse(data);
  if (error || !changed.success) return null;

  revalidatePath("/calls");
  revalidatePath("/");
  for (const c of changed.data) revalidatePath(`/calls/${c.id}`);
  return changed.data;
}

/**
 * Today: one save for every call a card stands for. All of them change or none does. Returns the calls it really
 * changed (a call already in that state is left out) with the state each one was in, which is what Undo needs.
 */
export async function setFollowUpMany(tenantId: string, callIds: string[], status: FollowUpStatus): Promise<{ ok: boolean; changed: FollowUpChange[]; staleTenant?: true }> {
  const changed = await applyMany(tenantId, callIds, callIds.map(() => status), null);
  if (changed === "stale_tenant") return { ok: false, changed: [], staleTenant: true };
  return changed ? { ok: true, changed } : { ok: false, changed: [] };
}

/**
 * Undo for `setFollowUpMany`: sends exactly the calls it changed back to where each was, and only the ones still in
 * the state `left` (the state that save left them in). A call someone else changed since is not touched.
 */
export async function undoFollowUpMany(tenantId: string, changes: FollowUpChange[], left: FollowUpStatus): Promise<{ ok: boolean; restored: number; skipped: number; staleTenant?: true }> {
  if (changes.length === 0) return { ok: true, restored: 0, skipped: 0 };
  const restored = await applyMany(tenantId, changes.map((c) => c.id), changes.map((c) => c.from), left);
  if (restored === "stale_tenant") return { ok: false, restored: 0, skipped: 0, staleTenant: true };
  return restored ? { ok: true, restored: restored.length, skipped: changes.length - restored.length } : { ok: false, restored: 0, skipped: 0 };
}
