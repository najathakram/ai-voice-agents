import "server-only";
import { z } from "zod";
import { getConfig } from "@/server/config";

/**
 * Phonic REST client: get one conversation, list conversations; and the writes a release push needs (P50): create or update a
 * tool, update an agent, read an agent; and (P51) create an agent and find one by slug. Plain fetch against docs/contracts/provider-contracts.md sections 1.5, 1.6, 1.8 (no SDK).
 * Never logs a URL, a body or a key; the audio link in a conversation is a bearer link to caller audio and is passed on to the
 * one caller that needs it, nothing else. A write body may hold the tool secret: it goes to Phonic and nowhere else.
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

export type PhonicFailure =
  | "not_configured"
  | "not_found"
  | "unauthorized"
  | "rate_limited"
  | "unavailable"
  | "invalid_response"
  | "invalid_request"
  | "conflict";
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

/** What a push reads back from an agent (GET /agents/{id}): only the fields a release sets. */
export interface PhonicAgentReadBack {
  system_prompt: string | null;
  welcome_message: string | null;
  tools: string[];
  /** Whether the agent's template_variables carry a `tool_secret` key; null when the response has no template_variables. The value is never read out. */
  toolSecretSet: boolean | null;
}

/** The write side, separate so a publish can be tested with a fake. Bodies are plain JSON; nothing is echoed back on failure. */
export interface PhonicWriter {
  /** POST /tools, and on 409 (the name exists) PATCH /tools/{name}. Tool names are unique per organisation. */
  upsertTool(project: string, tool: { name: string } & Record<string, unknown>): Promise<PhonicResult<null>>;
  /** PATCH /agents/{id}; 409 means the agent is disabled. */
  updateAgent(project: string, agentId: string, body: Record<string, unknown>): Promise<PhonicResult<null>>;
  getAgent(project: string, agentId: string): Promise<PhonicResult<PhonicAgentReadBack>>;
}

/** P51: create an agent and find one. Kept apart from PhonicWriter so a release push can never be handed these. */
export interface PhonicAgentAdmin {
  /** POST /agents (P51): 201 {id, name}. 400 means the body was refused (for example a number), 409 that the slug exists. */
  createAgent(project: string, body: Record<string, unknown>): Promise<PhonicResult<{ id: string }>>;
  /**
   * GET /agents/{nameOrId} (an agent's name always equals its slug): its id and its project's id, or `not_found`. Finds an agent a
   * crashed connect created, and reads back the project id that conversations carry (the `project` parameter takes the NAME).
   */
  findAgent(project: string, nameOrId: string): Promise<PhonicResult<{ id: string; projectId: string }>>;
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
  if (status === 400) return "invalid_request";
  if (status === 409) return "conflict";
  if (status === 404) return "not_found";
  if (status === 401 || status === 403) return "unauthorized";
  if (status === 429) return "rate_limited";
  return "unavailable";
}

export function createPhonicClient(options: PhonicClientOptions = {}): PhonicClient & PhonicWriter & PhonicAgentAdmin {
  const baseUrl = options.baseUrl ?? BASE_URL;
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const doFetch = options.fetch ?? fetch;

  async function request(path: string, params: URLSearchParams, write?: { method: "POST" | "PATCH"; body: unknown }): Promise<PhonicResult<unknown>> {
    // Read per request, so a key saved on the dashboard takes effect without a restart.
    const apiKey = options.apiKey ?? (await getConfig()).PHONIC_API_KEY;
    if (!apiKey) return { ok: false, reason: "not_configured" };
    const query = params.toString();
    try {
      const response = await doFetch(`${baseUrl}${path}${query ? `?${query}` : ""}`, {
        ...(write ? { method: write.method, body: JSON.stringify(write.body) } : {}),
        headers: { Authorization: `Bearer ${apiKey}`, Accept: "application/json", ...(write ? { "Content-Type": "application/json" } : {}) },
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

  const project = (name: string) => new URLSearchParams({ project: name });
  const AgentReadBack = z.object({
    agent: z.object({ system_prompt: z.string().nullish(), welcome_message: z.string().nullish(), tools: z.array(z.string()).default([]), template_variables: z.record(z.string(), z.unknown()).nullish() }).passthrough(),
  });

  return {
    async upsertTool(projectName, tool) {
      const created = await request("/tools", project(projectName), { method: "POST", body: tool });
      if (created.ok) return { ok: true, data: null };
      if (created.reason !== "conflict") return created;
      const updated = await request(`/tools/${encodeURIComponent(tool.name)}`, project(projectName), { method: "PATCH", body: tool });
      return updated.ok ? { ok: true, data: null } : updated;
    },

    async updateAgent(projectName, agentId, body) {
      const r = await request(`/agents/${encodeURIComponent(agentId)}`, project(projectName), { method: "PATCH", body });
      return r.ok ? { ok: true, data: null } : r;
    },

    async createAgent(projectName, body) {
      const r = await request("/agents", project(projectName), { method: "POST", body });
      const parsed = r.ok ? z.object({ id: z.string().min(1) }).passthrough().safeParse(r.data) : null;
      if (!r.ok) return r;
      return parsed?.success ? { ok: true, data: { id: parsed.data.id } } : { ok: false, reason: "invalid_response" };
    },

    async findAgent(projectName, nameOrId) {
      const r = await request(`/agents/${encodeURIComponent(nameOrId)}`, project(projectName));
      if (!r.ok) return r;
      const Project = z.union([z.string().min(1), z.object({ id: z.string().min(1) }).passthrough()]);
      const parsed = z.object({ agent: z.object({ id: z.string().min(1), project: Project }).passthrough() }).safeParse(r.data);
      if (!parsed.success) return { ok: false, reason: "invalid_response" };
      const p = parsed.data.agent.project;
      return { ok: true, data: { id: parsed.data.agent.id, projectId: typeof p === "string" ? p : p.id } };
    },

    async getAgent(projectName, agentId) {
      const r = await request(`/agents/${encodeURIComponent(agentId)}`, project(projectName));
      if (!r.ok) return r;
      const parsed = AgentReadBack.safeParse(r.data);
      if (!parsed.success) return { ok: false, reason: "invalid_response" };
      const a = parsed.data.agent;
      const toolSecretSet = a.template_variables ? "tool_secret" in a.template_variables : null;
      return { ok: true, data: { system_prompt: a.system_prompt ?? null, welcome_message: a.welcome_message ?? null, tools: a.tools, toolSecretSet } };
    },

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
