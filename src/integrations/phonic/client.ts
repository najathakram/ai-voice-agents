import "server-only";
import { z } from "zod";
import { getConfig } from "@/server/config";

/**
 * Read-only Phonic REST client: get one conversation, list conversations. Plain fetch against
 * docs/contracts/provider-contracts.md section 1.5 (no SDK). Never logs a URL, a body or a key; the audio link in a
 * conversation is a bearer link to caller audio and is passed on to the one caller that needs it, nothing else.
 */

const BASE_URL = "https://api.phonic.ai/v1";
const DEFAULT_TIMEOUT_MS = 20_000;

export type PhonicAudioContainer = "wav" | "wav.gz";

const Item = z
  .object({
    item_idx: z.number().int().nonnegative().optional(),
    role: z.enum(["user", "assistant"]),
    live_transcript: z.string().nullish(),
    post_call_transcript: z.string().nullish(),
    redacted_transcript: z.string().nullish(),
    started_at: z.string().nullish(),
    duration_ms: z.number().nonnegative().nullish(),
  })
  .passthrough();

/** The fields we read from a Conversation (OpenAPI `Conversation`); everything else is tolerated and kept out. */
export const PhonicConversation = z
  .object({
    id: z.string().min(1),
    agent: z.object({ id: z.string().min(1) }).passthrough().nullish(),
    project: z.object({ id: z.string().min(1), name: z.string().nullish() }).passthrough().nullish(),
    summary: z.string().nullish(),
    duration_ms: z.number().nonnegative().nullish(),
    audio_url: z.string().nullish(),
    started_at: z.string().nullish(),
    ended_at: z.string().nullish(),
    ended_by: z.string().nullish(),
    items: z.array(Item).default([]),
    call_info: z
      .object({ from_phone_number: z.string().nullish(), to_phone_number: z.string().nullish() })
      .passthrough()
      .nullish(),
    deletion_info: z
      .object({
        transcripts_deleted_at: z.string().nullish(),
        audio_recordings_deleted_at: z.string().nullish(),
      })
      .passthrough()
      .nullish(),
  })
  .passthrough();
export type PhonicConversation = z.infer<typeof PhonicConversation>;

export type PhonicFailure = "not_configured" | "not_found" | "unauthorized" | "rate_limited" | "unavailable" | "invalid_response";
export type PhonicResult<T> = { ok: true; data: T } | { ok: false; reason: PhonicFailure };

export interface ListConversationsQuery {
  /** Phonic `project` query parameter (a project name; see provider-contracts.md 1.5). */
  project: string;
  /** Inclusive lower and upper bound on `started_at`. */
  startedAtMin: Date;
  startedAtMax: Date;
  /** `pagination.next_cursor` of the previous page (goes to `after`: older). */
  after?: string | null;
  /** 1 to 100. */
  limit?: number;
}

export interface ConversationPage {
  conversations: PhonicConversation[];
  nextCursor: string | null;
}

export interface PhonicClient {
  getConversation(id: string, options?: { audioContainer?: PhonicAudioContainer }): Promise<PhonicResult<PhonicConversation>>;
  listConversations(query: ListConversationsQuery): Promise<PhonicResult<ConversationPage>>;
}

const ListResponse = z.object({
  conversations: z.array(z.unknown()).default([]),
  pagination: z.object({ next_cursor: z.string().nullish() }).passthrough().nullish(),
});
const GetResponse = z.object({ conversation: z.unknown() });

export interface PhonicClientOptions {
  apiKey?: string;
  baseUrl?: string;
  timeoutMs?: number;
  /** Test seam. */
  fetch?: typeof fetch;
}

function failureFor(status: number): PhonicFailure {
  if (status === 404) return "not_found";
  if (status === 401 || status === 403) return "unauthorized";
  if (status === 429) return "rate_limited";
  return "unavailable";
}

export function createPhonicClient(options: PhonicClientOptions = {}): PhonicClient {
  const baseUrl = options.baseUrl ?? BASE_URL;
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const doFetch = options.fetch ?? fetch;

  async function request(path: string, params: URLSearchParams): Promise<PhonicResult<unknown>> {
    // Read per request, so a key saved on the dashboard takes effect without a restart.
    const apiKey = options.apiKey ?? (await getConfig()).PHONIC_API_KEY;
    if (!apiKey) return { ok: false, reason: "not_configured" };
    const query = params.toString();
    try {
      const response = await doFetch(`${baseUrl}${path}${query ? `?${query}` : ""}`, {
        headers: { Authorization: `Bearer ${apiKey}`, Accept: "application/json" },
        signal: AbortSignal.timeout(timeoutMs),
        cache: "no-store",
      });
      if (!response.ok) return { ok: false, reason: failureFor(response.status) };
      return { ok: true, data: await response.json() };
    } catch {
      // A timeout, a refused connection or a body that is not JSON: say nothing about which.
      return { ok: false, reason: "unavailable" };
    }
  }

  return {
    async getConversation(id, opts = {}) {
      const params = new URLSearchParams();
      if (opts.audioContainer) params.set("audio_container", opts.audioContainer);
      const raw = await request(`/conversations/${encodeURIComponent(id)}`, params);
      if (!raw.ok) return raw;
      const envelope = GetResponse.safeParse(raw.data);
      const parsed = envelope.success ? PhonicConversation.safeParse(envelope.data.conversation) : null;
      if (!parsed?.success) return { ok: false, reason: "invalid_response" };
      return { ok: true, data: parsed.data };
    },

    async listConversations(query) {
      const params = new URLSearchParams({
        project: query.project,
        started_at_min: query.startedAtMin.toISOString(),
        started_at_max: query.startedAtMax.toISOString(),
        limit: String(Math.min(Math.max(query.limit ?? 25, 1), 100)),
      });
      if (query.after) params.set("after", query.after);
      const raw = await request("/conversations", params);
      if (!raw.ok) return raw;
      const envelope = ListResponse.safeParse(raw.data);
      if (!envelope.success) return { ok: false, reason: "invalid_response" };
      const conversations: PhonicConversation[] = [];
      for (const item of envelope.data.conversations) {
        const parsed = PhonicConversation.safeParse(item);
        // One malformed item must not hide the others; it is counted by the caller as missing from the page.
        if (parsed.success) conversations.push(parsed.data);
      }
      return { ok: true, data: { conversations, nextCursor: envelope.data.pagination?.next_cursor ?? null } };
    },
  };
}
