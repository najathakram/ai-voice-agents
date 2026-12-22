import "server-only";
import { createGunzip } from "node:zlib";
import { Readable } from "node:stream";
import type { SupabaseClient } from "@supabase/supabase-js";
import { z } from "zod";
import type { PhonicClient } from "@/integrations/phonic/client";
import { createBillingNotifier } from "@/modules/billing/notifier";

/** The bucket limit (migration 20261209000100) and our hard cap on decompressed audio. */
export const MAX_AUDIO_BYTES = 104_857_600;
export const COPY_JOB_PREFIX = "recording.copy:";
/** `webhook_inbox.event_type` of the copy job; the route claims only this type from lane `job`. */
export const COPY_JOB_EVENT_TYPE = "recording.copy";
export const AUDIO_FILE_NAME = "audio.wav";
/** The copy stops this long before its queue lease ends, so a stale worker never writes after the lease. */
export const DEADLINE_MARGIN_SECONDS = 15;
/** A looping run ends after this many retried copies in a row. */
const MAX_RETRY_STREAK = 3;
/** Q88: a provider delete still failing at this attempt is for a person to do. */
const STUCK_DELETE_ATTEMPTS = 10;

export type RecordingFailReason = "too_large" | "provider_deleted" | "provider_error" | "expired" | "no_audio";

export function audioKey(tenantId: string, callId: string): string {
  return `${tenantId}/${callId}/${AUDIO_FILE_NAME}`;
}

/** What the copy needs from the phone service. The route adapts the Phonic client to this; the link never leaves it. */
export type ConversationAudio =
  | { status: "not_found" }
  | { status: "ok"; audioUrl: string | null; audioDeletedAt: string | null };

export interface AudioSource {
  getConversationAudio(
    conversationId: string,
    options: { audioContainer: "wav"; signal?: AbortSignal },
  ): Promise<ConversationAudio>;
}

export interface CopyStore {
  /** Throws on failure. Replaces an existing object at the key. */
  upload(key: string, body: Blob): Promise<void>;
  remove(key: string): Promise<void>;
  exists(key: string): Promise<boolean>;
}

export interface CopyCall {
  recordingState: string;
  consentState: string;
  providerConversationId: string;
}

/**
 * Q124, Q135: what we hold, now, of a call we were asked to delete and have no row for: counted and not stored, or refused
 * and deleted by the owner first. A delete is final, so only `delete` asks for one: `keep` = we store this call,
 * `wait` = it cannot be told.
 */
export type Unkept = "delete" | "keep" | "wait";

export interface CopyDeps {
  /** Q124: `refused` = the job carries a refusal (Q135). Throws when it cannot be read. */
  unkept(tenantId: string, conversationId: string, refused: boolean): Promise<Unkept>;
  /** Q88: deletes the conversation at the provider. Resolves when it is gone there; throws otherwise. */
  forget(conversationId: string): Promise<void>;
  /** Q88: tells staff that the provider keeps refusing that delete. */
  deleteStuck(tenantId: string, conversationId: string): Promise<void>;
  loadCall(tenantId: string, callId: string): Promise<CopyCall | null>;
  audio: AudioSource;
  fetchAudio(url: string, signal: AbortSignal): Promise<Response>;
  store: CopyStore;
  markStored(tenantId: string, callId: string, key: string): Promise<"stored" | "discard">;
  markFailed(tenantId: string, callId: string, reason: RecordingFailReason): Promise<void>;
  /** Overridable for tests. */
  maxBytes?: number;
}

const JobIds = { tenant_id: z.uuid(), conversation_id: z.string().min(1).max(200) };
export const CopyJobPayload = z.union([
  /** `forget` (Q88): the caller refused. Delete instead of copy (queued by the database, migration 20261221100000). */
  z.object({ ...JobIds, call_id: z.uuid(), forget: z.boolean().optional() }),
  /** Q124, Q135: a call we keep nothing of has no call row (queued through calls/held.ts). `refused`: what proved the no. */
  z.object({ ...JobIds, call_id: z.undefined().optional(), forget: z.literal(true), refused: z.enum(["tool", "words"]).optional() }),
]);
export type CopyJob = z.infer<typeof CopyJobPayload>;

export type CopyOutcome =
  | { kind: "stored" }
  | { kind: "discarded" }
  | { kind: "skipped" }
  | { kind: "failed"; reason: RecordingFailReason }
  | { kind: "retry"; error: string };

class TooLargeError extends Error {}
class TransientError extends Error {}

/** Reads a response body as bytes, gunzipping when the first bytes say so, counting DECOMPRESSED bytes. */
async function readAudio(res: Response, maxBytes: number, signal: AbortSignal): Promise<Uint8Array[]> {
  if (!res.body) throw new TransientError("empty_body");
  const source = Readable.fromWeb(res.body as Parameters<typeof Readable.fromWeb>[0]);
  const iterator = source[Symbol.asyncIterator]();
  const first = await iterator.next();
  if (first.done) throw new TransientError("empty_body");
  const head = first.value as Buffer;
  const gzipped = head.length >= 2 && head[0] === 0x1f && head[1] === 0x8b;
  if (!gzipped) {
    const declared = Number(res.headers.get("content-length"));
    if (Number.isFinite(declared) && declared > maxBytes) {
      source.destroy();
      throw new TooLargeError("too_large");
    }
  }

  const rest = Readable.from(
    (async function* () {
      yield head;
      for (;;) {
        const next = await iterator.next();
        if (next.done) return;
        yield next.value as Buffer;
      }
    })(),
  );
  const stream = gzipped ? rest.pipe(createGunzip()) : rest;
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    for await (const chunk of stream) {
      if (signal.aborted) throw new TransientError("deadline");
      const piece = chunk as Buffer;
      total += piece.length;
      if (total > maxBytes) throw new TooLargeError("too_large");
      chunks.push(piece);
    }
  } catch (err) {
    stream.destroy();
    rest.destroy();
    source.destroy();
    if (err instanceof TooLargeError || err instanceof TransientError) throw err;
    throw new TransientError("download_failed");
  }
  if (signal.aborted) throw new TransientError("deadline");
  if (total === 0) throw new TransientError("empty_body");
  return chunks;
}

/**
 * Copies one call's audio into private storage at the fixed key. Never throws: every answer is a CopyOutcome.
 * The provider link is held in a local variable only; it is never logged, stored or put in an error.
 */
export async function copyRecording(
  job: CopyJob,
  deps: CopyDeps,
  signal: AbortSignal,
  options: { lastAttempt?: boolean } = {},
): Promise<CopyOutcome> {
  const maxBytes = deps.maxBytes ?? MAX_AUDIO_BYTES;
  const { tenant_id: tenantId } = job;
  try {
    if (job.forget) {
      if (!job.call_id) {
        const verdict = await deps.unkept(tenantId, job.conversation_id, "refused" in job && Boolean(job.refused));
        if (verdict === "keep") return { kind: "skipped" };
        if (verdict !== "delete") throw new TransientError("unkept_unclear");
      }
      // No call row needed: a customer deleted meanwhile must not leave the recording at the provider.
      // Both are tried, so our own removal failing never stops the provider being asked. Either failure retries the job.
      const removed = job.call_id ? deps.store.remove(audioKey(tenantId, job.call_id)) : Promise.resolve();
      const tried = await Promise.allSettled([removed, deps.forget(job.conversation_id)]);
      for (const t of tried) if (t.status === "rejected") throw t.reason;
      return { kind: "discarded" };
    }
    const callId = job.call_id;
    const call = await deps.loadCall(tenantId, callId);
    if (!call) return { kind: "skipped" };
    if (call.consentState === "refused") {
      // An earlier attempt may have uploaded and then failed before the no arrived.
      await deps.store.remove(audioKey(tenantId, callId));
      return { kind: "discarded" };
    }
    if (call.recordingState !== "pending" && call.recordingState !== "failed") return { kind: "skipped" };

    const found = await deps.audio.getConversationAudio(call.providerConversationId, { audioContainer: "wav", signal });
    if (found.status === "not_found") return await fail(deps, tenantId, callId, "provider_deleted");
    if (found.audioDeletedAt) return await fail(deps, tenantId, callId, "provider_deleted");
    if (!found.audioUrl) {
      // The job exists because the ended event said audio exists: a missing link may be brief. Final only on the last attempt.
      if (!options.lastAttempt) throw new TransientError("no_audio_yet");
      return await fail(deps, tenantId, callId, "no_audio");
    }

    const res = await deps.fetchAudio(found.audioUrl, signal);
    if (!res.ok) throw new TransientError(`download_status_${res.status}`);
    const chunks = await readAudio(res, maxBytes, signal);

    const key = audioKey(tenantId, callId);
    await deps.store.upload(key, new Blob(chunks as BlobPart[], { type: "audio/wav" }));
    if (signal.aborted) throw new TransientError("deadline");

    const answer = await deps.markStored(tenantId, callId, key);
    if (answer === "discard") {
      await deps.store.remove(key);
      return { kind: "discarded" };
    }
    return { kind: "stored" };
  } catch (err) {
    if (err instanceof TooLargeError && job.call_id) {
      try {
        return await fail(deps, tenantId, job.call_id, "too_large");
      } catch {
        return { kind: "retry", error: "failed_rpc_failed" };
      }
    }
    if (err instanceof TransientError) return { kind: "retry", error: err.message };
    return { kind: "retry", error: "copy_failed" };
  }
}

async function fail(deps: CopyDeps, tenantId: string, callId: string, reason: RecordingFailReason): Promise<CopyOutcome> {
  await deps.markFailed(tenantId, callId, reason);
  return { kind: "failed", reason };
}

// ---------------------------------------------------------------- real dependencies

/** Adapts the read-only Phonic client. Only a 404 means the conversation is gone; any other failure is retried. */
export function phonicAudioSource(client: PhonicClient): AudioSource & Pick<CopyDeps, "forget"> {
  return {
    async forget(conversationId) {
      const result = await client.deleteConversation(conversationId);
      if (!result.ok && result.reason !== "not_found") throw new TransientError(`provider_delete_${result.reason}`);
    },
    async getConversationAudio(conversationId, { audioContainer }) {
      const result = await client.getConversation(conversationId, { audioContainer });
      if (!result.ok) {
        if (result.reason === "not_found") return { status: "not_found" };
        throw new TransientError("provider_unavailable");
      }
      return {
        status: "ok",
        audioUrl: result.data.audio_url ?? null,
        audioDeletedAt: result.data.deletion_info?.audio_recordings_deleted_at ?? null,
      };
    },
  };
}

export function supabaseCopyStore(db: SupabaseClient): CopyStore {
  const bucket = () => db.storage.from("recordings");
  return {
    async upload(key, body) {
      const { error } = await bucket().upload(key, body, { upsert: true, contentType: "audio/wav" });
      if (error) throw new TransientError("upload_failed");
    },
    async remove(key) {
      const { error } = await bucket().remove([key]);
      if (error) throw new TransientError("remove_failed");
    },
    async exists(key) {
      const slash = key.lastIndexOf("/");
      const { data, error } = await bucket().list(key.slice(0, slash), { search: key.slice(slash + 1), limit: 5 });
      if (error) throw new TransientError("list_failed");
      return (data ?? []).some((o) => o.name === key.slice(slash + 1));
    },
  };
}

export function createCopyDeps(db: SupabaseClient, audio: AudioSource & Pick<CopyDeps, "forget">): CopyDeps {
  return {
    audio,
    forget: (conversationId) => audio.forget(conversationId),
    async deleteStuck(tenantId, conversationId) {
      // Its own key (":delete", 200 characters at most), so the alert for a save that failed does not swallow it.
      const result = await createBillingNotifier(db).notify({
        kind: "recording_refusal_not_saved",
        tenantId,
        subjectId: null,
        dedupeKey: `${`recording_refusal_not_saved:${tenantId}:${conversationId}`.slice(0, 193)}:delete`,
      });
      // The runner logs it: an alert nobody could write down must not look sent.
      if (result === "not_stored") throw new Error("alert_not_stored");
    },
    async unkept(tenantId, conversationId, refused) {
      const read = async <T>(query: PromiseLike<{ data: T; error: unknown }>): Promise<T> => {
        const { data, error } = await query;
        if (error) throw new TransientError("unkept_lookup_failed");
        return data;
      };
      // Conversation ids are unique across businesses, so the call row is looked up whoever's it is: a stored call is never
      // deleted from here. A refused one gets its own delete (Q88 trigger calls_forget_refused).
      const call = await read(db.from("calls").select("consent_state").eq("provider", "phonic").eq("provider_conversation_id", conversationId).maybeSingle());
      // Q135: the blank row a customer delete leaves for billing may not say refused: still never deleted from here, and a
      // person is told.
      if (call) return refused && call.consent_state !== "refused" ? "wait" : "keep";
      if (refused) {
        // The no came with the event that queued this. Delete only what this business's owner deleted.
        const gone = await read(db.from("deleted_conversations").select("tenant_id").eq("tenant_id", tenantId).eq("provider", "phonic").eq("provider_conversation_id", conversationId).maybeSingle());
        return gone ? "delete" : "wait";
      }
      // The same facts service_held_call_record_service checked when it counted the call, read again: an ended event in the
      // queue (storing pending or failed) or a tool that ran means it cannot be told.
      const [counted, ended, tools] = await Promise.all([
        read(db.from("service_held_calls").select("tenant_id").eq("tenant_id", tenantId).eq("provider_conversation_id", conversationId).maybeSingle()),
        read(db.from("webhook_inbox").select("id").eq("provider", "phonic").in("dedupe_key", [`conversation.ended:${conversationId}`, `reconcile.ended:${conversationId}`]).limit(1)),
        read(db.from("tool_calls").select("id").eq("tenant_id", tenantId).eq("provider_conversation_id", conversationId).limit(1)),
      ]);
      return counted && !ended?.length && !tools?.length ? "delete" : "wait";
    },
    store: supabaseCopyStore(db),
    fetchAudio: (url, signal) => fetch(url, { signal, redirect: "follow", cache: "no-store" }),
    async loadCall(tenantId, callId) {
      const { data, error } = await db
        .from("calls")
        .select("recording_state, consent_state, provider_conversation_id")
        .eq("tenant_id", tenantId)
        .eq("id", callId)
        .maybeSingle();
      if (error) throw new TransientError("call_lookup_failed");
      if (!data) return null;
      return {
        recordingState: data.recording_state as string,
        consentState: data.consent_state as string,
        providerConversationId: data.provider_conversation_id as string,
      };
    },
    async markStored(tenantId, callId, key) {
      const { data, error } = await db.rpc("call_recording_stored_service", {
        p_tenant_id: tenantId,
        p_call_id: callId,
        p_key: key,
      });
      if (error) throw new TransientError("stored_rpc_failed");
      return data === "stored" ? "stored" : "discard";
    },
    async markFailed(tenantId, callId, reason) {
      const { error } = await db.rpc("call_recording_failed_service", {
        p_tenant_id: tenantId,
        p_call_id: callId,
        p_reason: reason,
      });
      if (error) throw new TransientError("failed_rpc_failed");
    },
  };
}

// ---------------------------------------------------------------- queue runner

interface ClaimedJob {
  id: number;
  payload: unknown;
  attempts: number;
  max_attempts: number;
  claim_token: string;
}

export interface RecordingBatchResult {
  claimed: number;
  stored: number;
  discarded: number;
  skipped: number;
  failed: number;
  retried: number;
}

/**
 * Claims lane `job` rows, copies each recording, and settles the row with its claim token (a stale worker's
 * settle is a no-op). `leaseSeconds` is the queue lease; the copy stops DEADLINE_MARGIN_SECONDS before it ends.
 * One pass by default. With `loopSeconds` it keeps claiming until that many seconds have passed or the queue is
 * empty, and stops after MAX_RETRY_STREAK retried copies in a row (a provider fault would otherwise spend one attempt of
 * every queued row; one bad recording does not end the run).
 */
export async function runRecordingCopyBatch(
  db: SupabaseClient,
  deps: CopyDeps,
  options: { leaseSeconds: number; batch?: number; maxDurationSeconds?: number; loopSeconds?: number; now?: () => number },
): Promise<RecordingBatchResult> {
  const result: RecordingBatchResult = { claimed: 0, stored: 0, discarded: 0, skipped: 0, failed: 0, retried: 0 };
  const now = options.now ?? Date.now;
  const startedAt = now();
  let streak = 0;
  do {
    const { data: rows, error } = await db.rpc("inbox_claim", {
      p_batch: options.batch ?? 1,
      p_lease_seconds: options.leaseSeconds,
      p_lane: "job",
      p_event_type: COPY_JOB_EVENT_TYPE,
    });
    if (error) throw new Error("inbox_claim_failed");
    const claimed = (rows ?? []) as ClaimedJob[];
    if (claimed.length === 0) break;
    const retriedBefore = result.retried;
    await copyClaimed(db, deps, options, claimed, result, startedAt, now);
    streak = result.retried > retriedBefore ? streak + 1 : 0;
    if (streak >= MAX_RETRY_STREAK) break;
  } while (options.loopSeconds !== undefined && now() - startedAt < options.loopSeconds * 1000);
  return result;
}

async function copyClaimed(
  db: SupabaseClient,
  deps: CopyDeps,
  options: { leaseSeconds: number; maxDurationSeconds?: number },
  rows: ClaimedJob[],
  result: RecordingBatchResult,
  startedAt: number,
  now: () => number,
): Promise<void> {
  for (const row of rows) {
    result.claimed += 1;
    const parsed = CopyJobPayload.safeParse(row.payload);
    if (!parsed.success) {
      await db.rpc("inbox_fail", { p_id: row.id, p_error: "payload_schema_mismatch", p_permanent: true, p_claim_token: row.claim_token });
      result.failed += 1;
      continue;
    }

    const controller = new AbortController();
    const deadlineSeconds = Math.min(options.leaseSeconds, options.maxDurationSeconds ?? options.leaseSeconds) - DEADLINE_MARGIN_SECONDS;
    const remainingMs = deadlineSeconds * 1000 - (now() - startedAt);
    const timer = setTimeout(() => controller.abort(), Math.max(remainingMs, 0));
    let outcome: CopyOutcome;
    try {
      outcome = await copyRecording(parsed.data, deps, controller.signal, { lastAttempt: row.attempts >= row.max_attempts });
    } finally {
      clearTimeout(timer);
    }

    if (outcome.kind === "retry") {
      if (parsed.data.forget && row.attempts >= STUCK_DELETE_ATTEMPTS) {
        // The job keeps retrying; the dedupe key sends the alert once.
        try {
          await deps.deleteStuck(parsed.data.tenant_id, parsed.data.conversation_id);
        } catch {
          console.error("recording_delete_alert_failed", parsed.data.tenant_id, parsed.data.conversation_id);
        }
      }
      if (row.attempts >= row.max_attempts && parsed.data.call_id) {
        // Last attempt: the row goes dead, so say so on the call instead of leaving it pending for the sweep.
        try {
          await deps.markFailed(parsed.data.tenant_id, parsed.data.call_id, "provider_error");
        } catch {
          // The sweep marks it at 26 hours.
        }
      }
      await db.rpc("inbox_fail", { p_id: row.id, p_error: outcome.error, p_permanent: false, p_claim_token: row.claim_token });
      result.retried += 1;
      continue;
    }
    const done = await db.rpc("inbox_complete", { p_id: row.id, p_tenant_id: parsed.data.tenant_id, p_claim_token: row.claim_token });
    // A business deleted since the job was queued cannot be named on the row (foreign key): settle it with no business, not by lease expiry and retries.
    if (done.error?.code === "23503") await db.rpc("inbox_complete", { p_id: row.id, p_tenant_id: null, p_claim_token: row.claim_token });
    if (outcome.kind === "stored") result.stored += 1;
    else if (outcome.kind === "discarded") result.discarded += 1;
    else if (outcome.kind === "skipped") result.skipped += 1;
    else result.failed += 1;
  }
}
