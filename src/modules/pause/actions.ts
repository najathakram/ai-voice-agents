"use server";

import "server-only";
import { revalidatePath } from "next/cache";
import { z } from "zod";
import { notConnectedRouting } from "@/integrations/voice-routing/not-connected";
import { createClient } from "@/lib/supabase/server";
import { createServiceClient } from "@/server/supabase-admin";
import { AuthorizationError, requireRole } from "@/modules/tenancy/context";
import {
  parseIds,
  parseOk,
  parsePauseNow,
  parseScheduled,
  type PauseFailCode,
  type PauseResult,
} from "./model";
import { runRoutingTick } from "./routing-job";

/**
 * Pause actions. Owner and manager only; the business is the one in the verified session, never one the caller names.
 * One action per database function; the function checks the role again and writes the audit row.
 */

const Day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
const Ids = z.array(z.string().uuid()).min(1).max(20);

type Fail = { ok: false; code: PauseFailCode };

async function owner(pageTenantId: string): Promise<{ tenantId: string } | Fail> {
  try {
    return { tenantId: (await requireRole(["owner", "manager"], pageTenantId)).active.tenantId };
  } catch (e) {
    if (e instanceof AuthorizationError) return { ok: false, code: e.reason === "stale_tenant" ? "stale_tenant" : "forbidden" };
    return { ok: false, code: "failed" };
  }
}

function done() {
  revalidatePath("/settings/pause");
  // The Today banner reads the same state.
  revalidatePath("/");
}

/** Pauses the receptionist now. */
export async function pauseNow(tenantId: string): Promise<PauseResult<{ id: string; already: boolean }>> {
  const who = await owner(tenantId);
  if ("ok" in who) return who;
  try {
    const supabase = await createClient();
    const { data, error } = await supabase.rpc("pause_now", { p_tenant_id: who.tenantId });
    if (error) return { ok: false, code: error.code === "42501" ? "forbidden" : "failed" };
    const result = parsePauseNow(data);
    if (result.ok) done();
    return result;
  } catch {
    return { ok: false, code: "failed" };
  }
}

/**
 * Ends the manual pause and any scheduled pause running now. Answers the ids it ended (for Undo). With `only` it ends
 * just those pauses: the Undo of "pause now" ends the pause it made and never a scheduled pause that began since.
 */
export async function resumeNow(tenantId: string, only?: string[]): Promise<PauseResult<{ ids: string[] }>> {
  const parsedOnly = only === undefined ? undefined : Ids.safeParse(only);
  if (parsedOnly && !parsedOnly.success) return { ok: false, code: "invalid" };
  const who = await owner(tenantId);
  if ("ok" in who) return who;
  try {
    const supabase = await createClient();
    const { data, error } = await supabase.rpc("pause_resume", {
      p_tenant_id: who.tenantId,
      ...(parsedOnly?.success ? { p_ids: parsedOnly.data } : {}),
    });
    if (error) return { ok: false, code: error.code === "42501" ? "forbidden" : "failed" };
    const result = parseIds(data);
    if (result.ok) done();
    return result;
  } catch {
    return { ok: false, code: "failed" };
  }
}

/** The Undo of a resume: puts back the pauses it ended (only for 60 seconds). */
export async function reopenPause(tenantId: string, ids: string[]): Promise<PauseResult<{ ids: string[] }>> {
  const parsed = Ids.safeParse(ids);
  if (!parsed.success) return { ok: false, code: "invalid" };
  const who = await owner(tenantId);
  if ("ok" in who) return who;
  try {
    const supabase = await createClient();
    const { data, error } = await supabase.rpc("pause_reopen", { p_tenant_id: who.tenantId, p_ids: parsed.data });
    if (error) return { ok: false, code: error.code === "42501" ? "forbidden" : "failed" };
    const result = parseIds(data);
    if (result.ok) done();
    return result;
  } catch {
    return { ok: false, code: "failed" };
  }
}

/** Schedules a pause from one day to another, both included, in the business's time zone. */
export async function schedulePause(input: { tenantId: string; firstDay: string; lastDay: string }): Promise<PauseResult<{ id: string }>> {
  const parsed = z.object({ firstDay: Day, lastDay: Day }).safeParse(input);
  if (!parsed.success) return { ok: false, code: "invalid" };
  const who = await owner(input.tenantId);
  if ("ok" in who) return who;
  try {
    const supabase = await createClient();
    const { data, error } = await supabase.rpc("pause_schedule", {
      p_tenant_id: who.tenantId,
      p_first_day: parsed.data.firstDay,
      p_last_day: parsed.data.lastDay,
    });
    if (error) {
      // 22007/22008: not a date the database accepts.
      return { ok: false, code: error.code === "42501" ? "forbidden" : error.code === "22007" || error.code === "22008" ? "invalid" : "failed" };
    }
    const result = parseScheduled(data);
    if (result.ok) done();
    return result;
  } catch {
    return { ok: false, code: "failed" };
  }
}

/** Cancels a scheduled pause that has not started. */
export async function cancelScheduledPause(tenantId: string, id: string): Promise<PauseResult<object>> {
  const parsed = z.string().uuid().safeParse(id);
  if (!parsed.success) return { ok: false, code: "invalid" };
  const who = await owner(tenantId);
  if ("ok" in who) return who;
  try {
    const supabase = await createClient();
    const { data, error } = await supabase.rpc("pause_cancel", { p_tenant_id: who.tenantId, p_id: parsed.data });
    if (error) return { ok: false, code: error.code === "42501" ? "forbidden" : "failed" };
    const result = parseOk(data);
    if (result.ok) done();
    return result;
  } catch {
    return { ok: false, code: "failed" };
  }
}

/**
 * "Try again": asks the routing job's own step to run now for THIS business only (the one in the verified session,
 * never one from the request): the same claim, read, apply-only-what-differs and record as the scheduled tick.
 */
export async function retryRouting(tenantId: string): Promise<{ ok: boolean; staleTenant?: true }> {
  const who = await owner(tenantId);
  if ("ok" in who) return { ok: false, ...(who.code === "stale_tenant" ? { staleTenant: true as const } : {}) };
  try {
    const result = await runRoutingTick(createServiceClient(), notConnectedRouting, { tenantId: who.tenantId });
    done();
    return { ok: result.failed === 0 };
  } catch {
    return { ok: false };
  }
}
