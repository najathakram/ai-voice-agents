import "server-only";
import { z } from "zod";
import { getConfig } from "@/server/config";

/**
 * Phonic REST client: get, list and delete (a refused recording, Q88) conversations; and (P50) the writes a release push needs: create or update a
 * tool, update an agent, read an agent. Plain fetch against docs/contracts/provider-contracts.md sections 1.5, 1.6, 1.8 (no SDK).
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
    /** The greeting the call was answered with (Q124). An odd value reads as none, never as a rejected conversation. */
    welcome_message: z.string().nullish().catch(null),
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

/** What a push reads back from an agent (GET /agents/{id}): only the fields a release sets, and the project it belongs to. */
export interface PhonicAgentReadBack {
  id: string;
  /** The agent's project ID: the value conversations and webhooks carry (`agents.provider_project_id`). Null when Phonic did not say. */
  projectId: string | null;
  /** The agent's project NAME (tools are created with `?project=<name>`; a project id is not accepted there). */
  project: string | null;
  generateWelcomeMessage: boolean | null;
  system_prompt: string | null;
  welcome_message: string | null;
  tools: string[];
}

/** A tool as Phonic returned it: its id and the whole tool. It may hold `endpoint_headers` (our secret): callers read only the fields they compare and never log or store it. */
export interface PhonicToolRead {
  id: string;
  fields: Record<string, unknown>;
}

/** The write side, separate so a publish can be tested with a fake. Bodies are plain JSON; nothing is echoed back on failure. */
export interface PhonicWriter {
  /** GET /tools/{name}?project=<name>. Tool names are unique per organisation; `not_found` when there is none (or it is in another project). */
  getTool(name: string, project: string): Promise<PhonicResult<PhonicToolRead>>;
  /** POST /tools?project=<name>. 409 (name taken) comes back as `conflict`. */
  createTool(project: string, tool: { name: string } & Record<string, unknown>): Promise<PhonicResult<null>>;
  /** PATCH /tools/{id}: by id, never by name. `type` is not part of Phonic's update contract and is never sent. */
  updateTool(toolId: string, tool: Record<string, unknown>): Promise<PhonicResult<null>>;
  /** PATCH /agents/{id} (partial); 409 means the agent is disabled. */
  updateAgent(agentId: string, body: Record<string, unknown>): Promise<PhonicResult<null>>;
  /** GET /agents/{nameOrId}: an agent's name always equals its slug, so a slug finds it too (`not_found` when there is none). */
  getAgent(nameOrId: string, project?: string): Promise<PhonicResult<PhonicAgentReadBack>>;
  /** POST /agents?project=<name> (P51). 400: the body was refused (for example a number); 409: the slug exists. */
  createAgent(project: string, body: Record<string, unknown>): Promise<PhonicResult<{ id: string }>>;
}

export interface PhonicClient {
  getConversation(id: string, options?: { audioContainer?: PhonicAudioContainer }): Promise<PhonicResult<PhonicConversation>>;
  listConversations(query: ListConversationsQuery): Promise<PhonicResult<ConversationPage>>;
  /** DELETE /conversations/{id}: the transcripts and audio are deleted, irreversibly. `conflict` while the call still runs. */
  deleteConversation(id: string): Promise<PhonicResult<null>>;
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

export function createPhonicClient(options: PhonicClientOptions = {}): PhonicClient & PhonicWriter {
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const doFetch = options.fetch ?? fetch;

  async function request(path: string, params: URLSearchParams, write?: { method: "POST" | "PATCH" | "DELETE"; body?: unknown }): Promise<PhonicResult<unknown>> {
    // Read per request, so a key saved on the dashboard takes effect without a restart.
    const cfg = options.apiKey === undefined ? await getConfig() : null;
    const apiKey = options.apiKey ?? cfg?.PHONIC_API_KEY;
    if (!apiKey) return { ok: false, reason: "not_configured" };
    // PHONIC_BASE_URL lets an environment (the browser suite) point the client at an address that goes nowhere.
    const baseUrl = options.baseUrl ?? cfg?.PHONIC_BASE_URL ?? BASE_URL;
    const query = params.toString();
    try {
      const response = await doFetch(`${baseUrl}${path}${query ? `?${query}` : ""}`, {
        ...(write ? { method: write.method, body: JSON.stringify(write.body) } : {}),
        headers: { Authorization: `Bearer ${apiKey}`, Accept: "application/json", ...(write?.body === undefined ? {} : { "Content-Type": "application/json" }) },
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
    agent: z
      .object({
        id: z.string().min(1),
        project: z.object({ id: z.string().min(1).nullish(), name: z.string().nullish() }).passthrough().nullish(),
        generate_welcome_message: z.boolean().nullish(),
        system_prompt: z.string().nullish(),
        welcome_message: z.string().nullish(),
        tools: z.array(z.string()).default([]),
      })
      .passthrough(),
  });
  const ToolRead = z.object({ tool: z.object({ id: z.string().min(1) }).passthrough() });

  return {
    async getTool(name, projectName) {
      const r = await request(`/tools/${encodeURIComponent(name)}`, project(projectName));
      if (!r.ok) return r;
      const parsed = ToolRead.safeParse(r.data);
      return parsed.success ? { ok: true, data: { id: parsed.data.tool.id, fields: parsed.data.tool } } : { ok: false, reason: "invalid_response" };
    },

    async createTool(projectName, tool) {
      const r = await request("/tools", project(projectName), { method: "POST", body: tool });
      return r.ok ? { ok: true, data: null } : r;
    },

    async updateTool(toolId, tool) {
      const body = { ...tool };
      delete body.type;
      const r = await request(`/tools/${encodeURIComponent(toolId)}`, new URLSearchParams(), { method: "PATCH", body });
      return r.ok ? { ok: true, data: null } : r;
    },

    async updateAgent(agentId, body) {
      const r = await request(`/agents/${encodeURIComponent(agentId)}`, new URLSearchParams(), { method: "PATCH", body });
      return r.ok ? { ok: true, data: null } : r;
    },

    async createAgent(projectName, body) {
      const r = await request("/agents", project(projectName), { method: "POST", body });
      if (!r.ok) return r;
      const parsed = z.object({ id: z.string().min(1) }).passthrough().safeParse(r.data);
      return parsed.success ? { ok: true, data: { id: parsed.data.id } } : { ok: false, reason: "invalid_response" };
    },

    async getAgent(agentId, projectName) {
      const r = await request(`/agents/${encodeURIComponent(agentId)}`, projectName ? project(projectName) : new URLSearchParams());
      if (!r.ok) return r;
      const parsed = AgentReadBack.safeParse(r.data);
      if (!parsed.success) return { ok: false, reason: "invalid_response" };
      const a = parsed.data.agent;
      return {
        ok: true,
        data: {
          id: a.id,
          projectId: a.project?.id ?? null,
          project: a.project?.name ?? null,
          generateWelcomeMessage: a.generate_welcome_message ?? null,
          system_prompt: a.system_prompt ?? null,
          welcome_message: a.welcome_message ?? null,
          tools: a.tools,
        },
      };
    },

    async deleteConversation(id) {
      const r = await request(`/conversations/${encodeURIComponent(id)}`, new URLSearchParams(), { method: "DELETE" });
      if (!r.ok) return r;
      // Only `success: true` is a delete; anything else is retried.
      return (r.data as { success?: unknown } | null)?.success === true ? { ok: true, data: null } : { ok: false, reason: "unavailable" };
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
