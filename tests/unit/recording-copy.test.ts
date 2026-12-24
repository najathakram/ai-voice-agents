import { describe, expect, it, vi } from "vitest";
import { Readable } from "node:stream";
import { createGzip, gzipSync } from "node:zlib";
import type { SupabaseClient } from "@supabase/supabase-js";
import {
  MAX_AUDIO_BYTES,
  audioKey,
  copyRecording,
  createCopyDeps,
  phonicAudioSource,
  runRecordingCopyBatch,
  type AudioSource,
  type CopyDeps,
  type RecordingFailReason,
} from "@/modules/calls/recording-copy";
import type { PhonicClient } from "@/integrations/phonic/client";

const TENANT = "11111111-1111-4111-8111-111111111111";
const CALL = "22222222-2222-4222-8222-222222222222";
const JOB = { tenant_id: TENANT, call_id: CALL, conversation_id: "conv_synthetic_1" };
const SYNTHETIC_LINK = "https://audio.synthetic.test/link-with-a-secret-token";

function wavBytes(size = 64): Buffer {
  const b = Buffer.alloc(size, 7);
  b.write("RIFF", 0, "ascii");
  return b;
}

async function gzipOfZeros(totalBytes: number): Promise<Buffer> {
  const mb = Buffer.alloc(16 * 1024);
  function* pieces() {
    for (let sent = 0; sent < totalBytes; sent += mb.length) yield mb;
  }
  const chunks: Buffer[] = [];
  for await (const c of Readable.from(pieces()).pipe(createGzip())) chunks.push(c as Buffer);
  return Buffer.concat(chunks);
}

interface Harness {
  deps: CopyDeps;
  uploaded: Array<{ key: string; size: number }>;
  removed: string[];
  failed: RecordingFailReason[];
  stored: string[];
  fetched: string[];
}

function harness(over: {
  body?: Buffer | null;
  status?: number;
  source?: AudioSource;
  call?: { recordingState: string; consentState: string } | null;
  discard?: boolean;
} = {}): Harness {
  const h: Harness = { deps: undefined as unknown as CopyDeps, uploaded: [], removed: [], failed: [], stored: [], fetched: [] };
  h.deps = {
    unkept: async () => "wait",
    forget: async () => {},
    deleteStuck: async () => {},
    audio:
      over.source ??
      ({ getConversationAudio: async () => ({ status: "ok", audioUrl: SYNTHETIC_LINK, audioDeletedAt: null }) } satisfies AudioSource),
    fetchAudio: async (url) => {
      h.fetched.push(url);
      return new Response(over.body === null ? null : new Uint8Array(over.body ?? wavBytes()), { status: over.status ?? 200 });
    },
    store: {
      upload: async (key, blob) => {
        h.uploaded.push({ key, size: blob.size });
      },
      remove: async (key) => {
        h.removed.push(key);
      },
      exists: async () => false,
    },
    loadCall: async () =>
      over.call === null
        ? null
        : { recordingState: over.call?.recordingState ?? "pending", consentState: over.call?.consentState ?? "unknown", providerConversationId: "conv_synthetic_1" },
    markStored: async (_t, _c, key) => {
      h.stored.push(key);
      return over.discard ? "discard" : "stored";
    },
    markFailed: async (_t, _c, reason) => {
      h.failed.push(reason);
    },
  };
  return h;
}

const signal = () => new AbortController().signal;

describe("copyRecording", () => {
  it("Q88: a forget job removes any stored copy and deletes the conversation at the provider, and copies nothing", async () => {
    const deleted: string[] = [];
    const lookups = vi.fn(async () => ({ status: "not_found" as const }));
    const h = harness({ call: null, source: { getConversationAudio: lookups } });
    h.deps.forget = async (id) => void deleted.push(id);
    expect(await copyRecording({ ...JOB, forget: true }, h.deps, signal())).toEqual({ kind: "discarded" });
    expect(deleted).toEqual(["conv_synthetic_1"]);
    expect(h.removed).toEqual([audioKey(TENANT, CALL)]);
    expect([lookups.mock.calls.length, h.fetched, h.uploaded, h.stored]).toEqual([0, [], [], []]);
  });

  it("Q88: our own removal failing does not stop the provider being asked, and the job is retried", async () => {
    const deleted: string[] = [];
    const h = harness();
    h.deps.store.remove = async () => {
      throw new Error("synthetic");
    };
    h.deps.forget = async (id) => void deleted.push(id);
    expect((await copyRecording({ ...JOB, forget: true }, h.deps, signal())).kind).toBe("retry");
    expect(deleted).toEqual(["conv_synthetic_1"]);
  });

  it("Q88: a delete the provider did not take is retried, not dropped", async () => {
    const h = harness();
    h.deps.forget = async () => {
      throw new Error("synthetic");
    };
    expect((await copyRecording({ ...JOB, forget: true }, h.deps, signal())).kind).toBe("retry");
  });

  it("Q88: a refusal seen by a copy job that already uploaded removes the file", async () => {
    const h = harness({ call: { recordingState: "withheld", consentState: "refused" } });
    expect(await copyRecording(JOB, h.deps, signal())).toEqual({ kind: "discarded" });
    expect(h.removed).toEqual([audioKey(TENANT, CALL)]);
    expect([h.fetched, h.uploaded, h.stored]).toEqual([[], [], []]);
  });

  it.each([
    ["conflict", true],
    ["unavailable", true],
    ["unauthorized", true],
    ["not_found", false],
  ])("Q88: a provider delete answering %s throws: %s", async (reason, throws) => {
    const source = phonicAudioSource({ deleteConversation: async () => ({ ok: false, reason }) } as unknown as PhonicClient);
    const attempt = source.forget("conv_synthetic_1");
    if (throws) await expect(attempt).rejects.toThrow(`provider_delete_${reason}`);
    else await expect(attempt).resolves.toBeUndefined();
  });

  it("Q88: the stuck-delete alert has its own dedupe key, within the key's length limit", async () => {
    const rpcs: Array<{ name: string; args: Record<string, unknown> }> = [];
    const db = { rpc: async (name: string, args: Record<string, unknown>) => (rpcs.push({ name, args }), { data: true, error: null }) } as unknown as SupabaseClient;
    const deps = createCopyDeps(db, phonicAudioSource({} as PhonicClient));
    await deps.deleteStuck(TENANT, "conv_synthetic_1");
    await deps.deleteStuck(TENANT, "c".repeat(200));
    const keys = rpcs.filter((r) => r.name === "billing_alert_record").map((r) => r.args);
    expect(keys[0]).toMatchObject({ p_kind: "recording_refusal_not_saved", p_tenant_id: TENANT, p_dedupe_key: `recording_refusal_not_saved:${TENANT}:conv_synthetic_1:delete` });
    expect(String(keys[1]!.p_dedupe_key)).toHaveLength(200);
    expect(String(keys[1]!.p_dedupe_key).endsWith(":delete")).toBe(true);
  });

  it("Q124: a stuck-delete alert that could not be stored is an error, not silence", async () => {
    const db = { rpc: async () => ({ data: null, error: { code: "XX000" } }) } as unknown as SupabaseClient;
    const deps = createCopyDeps(db, phonicAudioSource({} as PhonicClient));
    await expect(deps.deleteStuck(TENANT, "conv_synthetic_1")).rejects.toThrow("alert_not_stored");
  });

  it("stores a plain wav at the fixed key and records it as stored", async () => {
    const h = harness();
    const outcome = await copyRecording(JOB, h.deps, signal());
    expect(outcome).toEqual({ kind: "stored" });
    expect(h.uploaded).toEqual([{ key: audioKey(TENANT, CALL), size: 64 }]);
    expect(h.uploaded[0]!.key).toBe(`${TENANT}/${CALL}/audio.wav`);
    expect(h.stored).toEqual([`${TENANT}/${CALL}/audio.wav`]);
    expect(h.failed).toEqual([]);
  });

  it("gunzips a wav.gz answer and stores the decompressed bytes", async () => {
    const h = harness({ body: gzipSync(wavBytes(1000)) });
    expect(await copyRecording(JOB, h.deps, signal())).toEqual({ kind: "stored" });
    expect(h.uploaded[0]!.size).toBe(1000);
  });

  it("the default cap is 100 MB", () => {
    expect(MAX_AUDIO_BYTES).toBe(104857600);
  });

  it("gzip stream over the cap decompressed aborts as too_large and uploads nothing", async () => {
    const cap = 64 * 1024;
    const compressed = await gzipOfZeros(cap + 64 * 1024);
    expect(compressed.length).toBeLessThan(cap);
    const h = harness({ body: compressed });
    h.deps.maxBytes = cap;
    const outcome = await copyRecording(JOB, h.deps, signal());
    expect(outcome).toEqual({ kind: "failed", reason: "too_large" });
    expect(h.failed).toEqual(["too_large"]);
    expect(h.uploaded).toEqual([]);
    expect(h.stored).toEqual([]);
  });

  it("a plain body whose declared length is over the cap is too_large without reading it", async () => {
    const h = harness();
    h.deps.fetchAudio = async () =>
      new Response(new Uint8Array(wavBytes()), { headers: { "content-length": String(MAX_AUDIO_BYTES + 1) } });
    expect(await copyRecording(JOB, h.deps, signal())).toEqual({ kind: "failed", reason: "too_large" });
    expect(h.uploaded).toEqual([]);
  });

  it("provider 404 is a final provider_deleted with one lookup and no download", async () => {
    const lookups = vi.fn(async () => ({ status: "not_found" as const }));
    const h = harness({ source: { getConversationAudio: lookups } });
    expect(await copyRecording(JOB, h.deps, signal())).toEqual({ kind: "failed", reason: "provider_deleted" });
    expect(lookups).toHaveBeenCalledTimes(1);
    expect(h.fetched).toEqual([]);
    expect(h.failed).toEqual(["provider_deleted"]);
  });

  it("a set audio deletion date is a final provider_deleted", async () => {
    const h = harness({
      source: { getConversationAudio: async () => ({ status: "ok", audioUrl: SYNTHETIC_LINK, audioDeletedAt: "2026-12-01T00:00:00.000Z" }) },
    });
    expect(await copyRecording(JOB, h.deps, signal())).toEqual({ kind: "failed", reason: "provider_deleted" });
    expect(h.fetched).toEqual([]);
  });

  it("a missing audio link is retried, and final no_audio only on the last attempt", async () => {
    const h = harness({ source: { getConversationAudio: async () => ({ status: "ok", audioUrl: null, audioDeletedAt: null }) } });
    expect(await copyRecording(JOB, h.deps, signal())).toEqual({ kind: "retry", error: "no_audio_yet" });
    expect(h.failed).toEqual([]);
    expect(await copyRecording(JOB, h.deps, signal(), { lastAttempt: true })).toEqual({ kind: "failed", reason: "no_audio" });
  });

  it("a failed-mark error on too_large is retried, not thrown", async () => {
    const h = harness({ body: gzipSync(Buffer.alloc(5000, 1)) });
    h.deps.maxBytes = 1000;
    h.deps.markFailed = async () => {
      throw new Error("rpc down");
    };
    expect(await copyRecording(JOB, h.deps, signal())).toEqual({ kind: "retry", error: "failed_rpc_failed" });
  });

  it("a discard answer deletes the object it just wrote", async () => {
    const h = harness({ discard: true });
    expect(await copyRecording(JOB, h.deps, signal())).toEqual({ kind: "discarded" });
    expect(h.removed).toEqual([audioKey(TENANT, CALL)]);
  });

  it("skips a call that is gone or already available, without any provider call", async () => {
    for (const call of [null, { recordingState: "available", consentState: "unknown" }]) {
      const lookups = vi.fn();
      const h = harness({ call, source: { getConversationAudio: lookups } });
      expect(await copyRecording(JOB, h.deps, signal())).toEqual({ kind: "skipped" });
      expect(lookups).not.toHaveBeenCalled();
    }
  });

  it("a failed call is copied again (a late copy is kept)", async () => {
    const h = harness({ call: { recordingState: "failed", consentState: "unknown" } });
    expect(await copyRecording(JOB, h.deps, signal())).toEqual({ kind: "stored" });
  });

  it("a download error is retried and says nothing about the link", async () => {
    const h = harness({ status: 403 });
    const outcome = await copyRecording(JOB, h.deps, signal());
    expect(outcome).toEqual({ kind: "retry", error: "download_status_403" });
    expect(JSON.stringify(outcome)).not.toContain("synthetic.test");
    expect(h.failed).toEqual([]);
  });

  it("an aborted copy (lease nearly over) is retried and never uploads", async () => {
    const controller = new AbortController();
    controller.abort();
    const h = harness();
    expect(await copyRecording(JOB, h.deps, controller.signal)).toMatchObject({ kind: "retry" });
    expect(h.uploaded).toEqual([]);
  });
});

function fakeDb(rows: unknown[]) {
  const calls: Array<{ name: string; args: Record<string, unknown> }> = [];
  const db = {
    rpc: vi.fn(async (name: string, args: Record<string, unknown>) => {
      calls.push({ name, args });
      if (name === "inbox_claim") return { data: rows, error: null };
      if (name === "inbox_complete") return { data: true, error: null };
      return { data: "failed", error: null };
    }),
  } as unknown as SupabaseClient;
  return { db, calls };
}

const claimed = (over: Partial<{ attempts: number; max_attempts: number; payload: unknown }> = {}) => ({
  id: 41,
  payload: JOB,
  attempts: 1,
  max_attempts: 8,
  claim_token: "33333333-3333-4333-8333-333333333333",
  ...over,
});

describe("runRecordingCopyBatch", () => {
  it("claims one job of its own type from lane job and settles with the claim token", async () => {
    const { db, calls } = fakeDb([claimed()]);
    const h = harness();
    const result = await runRecordingCopyBatch(db, h.deps, { leaseSeconds: 330 });
    expect(result).toMatchObject({ claimed: 1, stored: 1 });
    expect(calls[0]).toEqual({
      name: "inbox_claim",
      args: { p_batch: 1, p_lease_seconds: 330, p_lane: "job", p_event_type: "recording.copy" },
    });
    expect(calls[1]).toEqual({
      name: "inbox_complete",
      args: { p_id: 41, p_tenant_id: TENANT, p_claim_token: "33333333-3333-4333-8333-333333333333" },
    });
  });

  it("provider audio deleted ends after one attempt: completed, never failed for retry", async () => {
    const { db, calls } = fakeDb([claimed({ attempts: 1 })]);
    const h = harness({ source: { getConversationAudio: async () => ({ status: "not_found" }) } });
    const result = await runRecordingCopyBatch(db, h.deps, { leaseSeconds: 330 });
    expect(result).toMatchObject({ claimed: 1, failed: 1, retried: 0 });
    expect(h.failed).toEqual(["provider_deleted"]);
    expect(calls.map((c) => c.name)).toEqual(["inbox_claim", "inbox_complete"]);
  });

  it("a transient error is failed for retry with the token; the last attempt also marks the call failed", async () => {
    const early = fakeDb([claimed({ attempts: 2 })]);
    const h1 = harness({ status: 500 });
    expect(await runRecordingCopyBatch(early.db, h1.deps, { leaseSeconds: 330 })).toMatchObject({ retried: 1 });
    expect(early.calls[1]).toMatchObject({ name: "inbox_fail", args: { p_permanent: false, p_claim_token: "33333333-3333-4333-8333-333333333333" } });
    expect(h1.failed).toEqual([]);

    const last = fakeDb([claimed({ attempts: 8, max_attempts: 8 })]);
    const h2 = harness({ status: 500 });
    await runRecordingCopyBatch(last.db, h2.deps, { leaseSeconds: 330 });
    expect(h2.failed).toEqual(["provider_error"]);
  });

  it("a payload that does not parse is dead-lettered, never copied", async () => {
    const { db, calls } = fakeDb([claimed({ payload: { tenant_id: "nope" } })]);
    const h = harness();
    await runRecordingCopyBatch(db, h.deps, { leaseSeconds: 330 });
    expect(calls[1]).toMatchObject({ name: "inbox_fail", args: { p_permanent: true } });
    expect(h.fetched).toEqual([]);
  });

  it("never puts the provider link in a queue call, an error or the log", async () => {
    const log = vi.spyOn(console, "log");
    const warn = vi.spyOn(console, "warn");
    const err = vi.spyOn(console, "error");
    const { db, calls } = fakeDb([claimed()]);
    const h = harness({ status: 403 });
    await runRecordingCopyBatch(db, h.deps, { leaseSeconds: 330 });
    expect(JSON.stringify(calls)).not.toContain("synthetic.test");
    expect(log).not.toHaveBeenCalled();
    expect(warn).not.toHaveBeenCalled();
    expect(err).not.toHaveBeenCalled();
    vi.restoreAllMocks();
  });
});

describe("Q88: a delete the provider keeps refusing is not silent", () => {
  const forgetJob = (attempts: number) => claimed({ attempts, max_attempts: 50, payload: { ...JOB, forget: true } });
  async function run(attempts: number, over: { forget?: () => Promise<void>; alert?: () => Promise<void> } = {}) {
    const alerts: string[][] = [];
    const h = harness();
    h.deps.forget = over.forget ?? (async () => Promise.reject(new Error("synthetic")));
    h.deps.deleteStuck = async (tenantId, conversationId) => {
      alerts.push([tenantId, conversationId]);
      await over.alert?.();
    };
    const { db, calls } = fakeDb([forgetJob(attempts)]);
    await runRecordingCopyBatch(db, h.deps, { leaseSeconds: 330 });
    return { alerts, settled: calls[1]!.name };
  }

  it("says nothing before the tenth attempt", async () => {
    expect(await run(9)).toEqual({ alerts: [], settled: "inbox_fail" });
  });
  it.each([10, 11])("tells staff from attempt 10 (attempt %s), and keeps retrying", async (attempts) => {
    expect(await run(attempts)).toEqual({ alerts: [[TENANT, "conv_synthetic_1"]], settled: "inbox_fail" });
  });
  it("says nothing when the tenth attempt works", async () => {
    expect(await run(10, { forget: async () => {} })).toEqual({ alerts: [], settled: "inbox_complete" });
  });
  it("an alert that cannot be written still settles the job", async () => {
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    expect(await run(10, { alert: async () => Promise.reject(new Error("synthetic")) })).toMatchObject({ settled: "inbox_fail" });
    vi.restoreAllMocks();
  });
});

describe("runRecordingCopyBatch loop", () => {
  // A queue that hands out one row per claim and advances an injected clock by `stepMs` on every claim.
  function queueDb(count: number, stepMs: number) {
    let left = count;
    let t = 0;
    let claims = 0;
    const db = {
      rpc: vi.fn(async (name: string) => {
        if (name === "inbox_claim") {
          claims += 1;
          t += stepMs;
          return { data: left-- > 0 ? [claimed()] : [], error: null };
        }
        return { data: true, error: null };
      }),
    } as unknown as SupabaseClient;
    return { db, now: () => t, claims: () => claims };
  }

  it("drains a backlog in one run and stops when the queue is empty", async () => {
    const q = queueDb(3, 1000);
    const result = await runRecordingCopyBatch(q.db, harness().deps, { leaseSeconds: 330, loopSeconds: 240, now: q.now });
    expect(result).toMatchObject({ claimed: 3, stored: 3 });
    expect(q.claims()).toBe(4);
  });

  it("stops claiming once the time budget has passed", async () => {
    const q = queueDb(10, 100_000);
    const result = await runRecordingCopyBatch(q.db, harness().deps, { leaseSeconds: 330, loopSeconds: 240, now: q.now });
    expect(result.claimed).toBe(3);
  });

  it("three retried copies in a row end the run instead of spending an attempt of every queued row", async () => {
    const q = queueDb(5, 1000);
    const result = await runRecordingCopyBatch(q.db, harness({ status: 500 }).deps, { leaseSeconds: 330, loopSeconds: 240, now: q.now });
    expect(result).toMatchObject({ claimed: 3, retried: 3 });
    expect(q.claims()).toBe(3);
  });

  it("one retried copy between good ones does not end the run", async () => {
    const q = queueDb(4, 1000);
    const h = harness();
    let n = 0;
    const fetchAudio = h.deps.fetchAudio;
    h.deps.fetchAudio = async (url, signal) => (++n === 2 ? new Response(null, { status: 500 }) : fetchAudio(url, signal));
    const result = await runRecordingCopyBatch(q.db, h.deps, { leaseSeconds: 330, loopSeconds: 240, now: q.now });
    expect(result).toMatchObject({ claimed: 4, stored: 3, retried: 1 });
  });
});
