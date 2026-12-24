import type {
  ConversationPage,
  ListConversationsQuery,
  PhonicAudioContainer,
  PhonicClient,
  PhonicConversation,
  PhonicFailure,
  PhonicResult,
} from "@/integrations/phonic/client";

/**
 * An in-memory Phonic REST API for tests: conversations kept in a list, listing newest first with a cursor that is a
 * conversation id (as in provider-contracts.md 1.5), plus a switch to make the next call fail. Synthetic data only;
 * nothing here touches the network.
 */
export class FakePhonic implements PhonicClient {
  private readonly conversations = new Map<string, PhonicConversation>();
  /** Every call, in order, for assertions. Ids only. */
  readonly calls: Array<{ op: "get" | "list" | "delete"; id?: string; after?: string | null; limit?: number; project?: string; audioContainer?: PhonicAudioContainer }> = [];
  private failures: PhonicFailure[] = [];

  add(conversation: PhonicConversation): this {
    this.conversations.set(conversation.id, conversation);
    return this;
  }

  /** Makes the next call (get or list) fail with this reason, once. */
  failNext(reason: PhonicFailure): this {
    this.failures.push(reason);
    return this;
  }

  getCount(id?: string): number {
    return this.calls.filter((c) => c.op === "get" && (id === undefined || c.id === id)).length;
  }

  listCount(): number {
    return this.calls.filter((c) => c.op === "list").length;
  }

  async getConversation(id: string, options: { audioContainer?: PhonicAudioContainer } = {}): Promise<PhonicResult<PhonicConversation>> {
    this.calls.push({ op: "get", id, audioContainer: options.audioContainer });
    const failure = this.failures.shift();
    if (failure) return { ok: false, reason: failure };
    const found = this.conversations.get(id);
    return found ? { ok: true, data: found } : { ok: false, reason: "not_found" };
  }

  async deleteConversation(id: string): Promise<PhonicResult<null>> {
    this.calls.push({ op: "delete", id });
    const failure = this.failures.shift();
    if (failure) return { ok: false, reason: failure };
    return this.conversations.delete(id) ? { ok: true, data: null } : { ok: false, reason: "not_found" };
  }

  async listConversations(query: ListConversationsQuery): Promise<PhonicResult<ConversationPage>> {
    this.calls.push({ op: "list", after: query.after ?? null, limit: query.limit, project: query.project });
    const failure = this.failures.shift();
    if (failure) return { ok: false, reason: failure };

    const min = query.startedAtMin.getTime();
    const max = query.startedAtMax.getTime();
    const inWindow = [...this.conversations.values()]
      .filter((c) => c.project?.id === query.project || c.project?.name === query.project)
      .filter((c) => {
        const t = c.started_at ? Date.parse(c.started_at) : NaN;
        return Number.isFinite(t) && t >= min && t <= max;
      })
      // Newest first; ties by id so a page boundary is stable.
      .sort((a, b) => Date.parse(b.started_at!) - Date.parse(a.started_at!) || (a.id < b.id ? -1 : 1));

    const start = query.after ? inWindow.findIndex((c) => c.id === query.after) + 1 : 0;
    const limit = Math.min(Math.max(query.limit ?? 20, 1), 100);
    const page = inWindow.slice(start, start + limit);
    const hasMore = start + limit < inWindow.length;
    return { ok: true, data: { conversations: page, nextCursor: hasMore ? page[page.length - 1]!.id : null } };
  }
}

let counter = 0;

/** A synthetic conversation record. `endedAgoMs` null means still in progress. */
export function fakeConversation(opts: {
  id?: string;
  agentId: string;
  projectId: string;
  startedAt: Date;
  endedAgoMs?: number | null;
  now?: Date;
  postCall?: boolean;
  from?: string | null;
  audio?: boolean;
  greeting?: string;
}): PhonicConversation {
  counter += 1;
  const id = opts.id ?? `conv_00000000-0000-4000-8000-${String(counter).padStart(12, "0")}`;
  const now = opts.now ?? new Date();
  const ended = opts.endedAgoMs === null ? null : new Date(now.getTime() - (opts.endedAgoMs ?? 20 * 60_000));
  const postCall = opts.postCall ?? true;
  return {
    id,
    agent: { id: opts.agentId },
    project: { id: opts.projectId, name: "main" },
    summary: ended ? "SYNTHETIC: caller asked about a callback." : null,
    duration_ms: ended ? 90_000 : null,
    audio_url: opts.audio === false ? null : "https://audio.synthetic.test/conv.wav",
    started_at: opts.startedAt.toISOString(),
    ended_at: ended ? ended.toISOString() : null,
    ended_by: ended ? "user" : null,
    welcome_message: opts.greeting,
    items: [
      { item_idx: 0, role: "assistant", live_transcript: "Thanks for calling.", started_at: opts.startedAt.toISOString(), duration_ms: 2000 },
      {
        item_idx: 1,
        role: "user",
        live_transcript: "hi i need a callback",
        post_call_transcript: postCall ? "Hi, I need a callback." : null,
        started_at: new Date(opts.startedAt.getTime() + 5000).toISOString(),
        duration_ms: 2500,
      },
    ],
    call_info: opts.from === null ? null : { from_phone_number: opts.from ?? "+15550100001", to_phone_number: "+15550100002" },
    deletion_info: null,
  };
}
