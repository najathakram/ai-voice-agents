import { describe, expect, it } from "vitest";
import type { SupabaseClient } from "@supabase/supabase-js";
import { countUndeliveredAlerts, createBillingNotifier, type BillingNotification } from "@/modules/billing/notifier";

const T = "11111111-1111-4111-8111-111111111111";
const note = (over: Partial<BillingNotification> = {}): BillingNotification => ({
  kind: "refund_proposed",
  tenantId: T,
  subjectId: "22222222-2222-4222-8222-222222222222",
  dedupeKey: "refund_proposed:22222222-2222-4222-8222-222222222222",
  ...over,
});

type RpcAnswer = { data: unknown; error: { code?: string } | null };

/** A client that answers notify_service as told and remembers every RPC call. */
function fakeClient(answers: { notify?: RpcAnswer; record?: RpcAnswer | "throw" }) {
  const calls: Array<{ fn: string; args: Record<string, unknown> }> = [];
  const client = {
    rpc: async (fn: string, args: Record<string, unknown>) => {
      calls.push({ fn, args });
      if (fn === "notify_service") return answers.notify ?? { data: { event_id: "e", created: true }, error: null };
      if (answers.record === "throw") throw new Error("db down");
      return answers.record ?? { data: true, error: null };
    },
  };
  return { client: client as unknown as SupabaseClient, calls };
}

describe("an alert that did not go out is written down (review major 4)", () => {
  it("sent: nothing is recorded, and a record made earlier is marked delivered by dedupe key", async () => {
    const f = fakeClient({});
    expect(await createBillingNotifier(f.client).notify(note())).toBe("sent");
    expect(f.calls.map((c) => c.fn)).toEqual(["notify_service", "billing_alert_mark_delivered"]);
    expect(f.calls[1]?.args).toEqual({ p_dedupe_key: note().dedupeKey });
  });

  it("marking delivered answering false or throwing changes nothing: still sent", async () => {
    const no = fakeClient({ record: { data: false, error: null } });
    expect(await createBillingNotifier(no.client).notify(note())).toBe("sent");
    const boom = fakeClient({ record: "throw" });
    expect(await createBillingNotifier(boom.client).notify(note())).toBe("sent");
  });

  it("a record that cannot be written (the RPC answers an error, supabase-js does not throw) is a failure the job can count", async () => {
    const f = fakeClient({ notify: { data: { error: "invalid" }, error: null }, record: { data: null, error: { code: "42501" } } });
    expect(await createBillingNotifier(f.client).notify(note())).toBe("failed");
  });

  it("S4 does not accept the kind yet (invalid): not_connected, and the alert is recorded with its dedupe key and result", async () => {
    const f = fakeClient({ notify: { data: { error: "invalid" }, error: null } });
    expect(await createBillingNotifier(f.client).notify(note())).toBe("not_connected");
    expect(f.calls[1]).toEqual({
      fn: "billing_alert_record",
      args: { p_kind: "refund_proposed", p_tenant_id: T, p_dedupe_key: note().dedupeKey, p_result: "not_connected" },
    });
  });

  it("a platform-wide alert (no business) cannot be sent today, and is recorded with a null tenant", async () => {
    const f = fakeClient({});
    const n = note({ kind: "billing_job_stale", tenantId: null, subjectId: null, dedupeKey: "billing_job_stale:billing-reconcile-job:2026-12-20" });
    expect(await createBillingNotifier(f.client).notify(n)).toBe("not_connected");
    expect(f.calls).toEqual([
      { fn: "billing_alert_record", args: { p_kind: "billing_job_stale", p_tenant_id: null, p_dedupe_key: n.dedupeKey, p_result: "not_connected" } },
    ]);
  });

  it("S4 not merged (no such function) and a failed send are recorded too, with their own result", async () => {
    const missing = fakeClient({ notify: { data: null, error: { code: "PGRST202" } } });
    expect(await createBillingNotifier(missing.client).notify(note())).toBe("not_connected");
    expect(missing.calls[1]?.args.p_result).toBe("not_connected");
    const broken = fakeClient({ notify: { data: null, error: { code: "XX000" } } });
    expect(await createBillingNotifier(broken.client).notify(note())).toBe("failed");
    expect(broken.calls[1]?.args.p_result).toBe("failed");
  });

  it("the record holds ids and the key only: no names, no amounts", async () => {
    const f = fakeClient({ notify: { data: { error: "invalid" }, error: null } });
    await createBillingNotifier(f.client).notify(note());
    expect(Object.keys(f.calls[1]!.args).sort()).toEqual(["p_dedupe_key", "p_kind", "p_result", "p_tenant_id"]);
  });

  it("a record that throws never throws out of the notifier: the answer is failed", async () => {
    const f = fakeClient({ notify: { data: { error: "invalid" }, error: null }, record: "throw" });
    await expect(createBillingNotifier(f.client).notify(note())).resolves.toBe("failed");
  });
});

describe("countUndeliveredAlerts", () => {
  function countClient(answer: { count: number | null; error: unknown }) {
    const seen: string[] = [];
    const chain = {
      select: (cols: string, opts: Record<string, unknown>) => {
        seen.push(`select:${cols}:${JSON.stringify(opts)}`);
        return chain;
      },
      is: async (col: string, val: unknown) => {
        seen.push(`is:${col}:${String(val)}`);
        return answer;
      },
    };
    const client = {
      from: (table: string) => {
        seen.push(`from:${table}`);
        return chain;
      },
    };
    return { client: client as unknown as SupabaseClient, seen };
  }

  it("counts the rows of billing_alerts whose delivered_at is null", async () => {
    const c = countClient({ count: 4, error: null });
    expect(await countUndeliveredAlerts(c.client)).toBe(4);
    expect(c.seen[0]).toBe("from:billing_alerts");
    expect(c.seen).toContain("is:delivered_at:null");
    expect(c.seen[1]).toContain('"count":"exact"');
  });

  it("an empty table is 0, an unreadable one throws (so the job can say so)", async () => {
    expect(await countUndeliveredAlerts(countClient({ count: null, error: null }).client)).toBe(0);
    await expect(countUndeliveredAlerts(countClient({ count: null, error: { code: "42P01" } }).client)).rejects.toThrow();
  });
});
