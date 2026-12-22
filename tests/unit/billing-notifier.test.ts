import { describe, expect, it, vi } from "vitest";
import type { SupabaseClient } from "@supabase/supabase-js";
import { countUndeliveredAlerts, createBillingAlert, createBillingNotifier, type BillingNotification } from "@/modules/billing/notifier";

const T = "11111111-1111-4111-8111-111111111111";
const note = (over: Partial<BillingNotification> = {}): BillingNotification => ({
  kind: "payment_failed",
  tenantId: T,
  subjectId: "22222222-2222-4222-8222-222222222222",
  dedupeKey: "alert:payment_failed:invoice_id=in_1,tenant_id=11111111-1111-4111-8111-111111111111",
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

describe("new_business_paid is for the platform staff only", () => {
  it("makes no owner notification: only the undelivered record the staff mail works from", async () => {
    const f = fakeClient({});
    const n = note({ kind: "new_business_paid", subjectId: null, dedupeKey: `alert:new_business_paid:tenant_id=${T}` });
    expect(await createBillingNotifier(f.client).notify(n)).toBe("not_connected");
    expect(f.calls.map((c) => c.fn)).toEqual(["billing_alert_record"]);
    expect(f.calls[0]?.args).toEqual({ p_kind: "new_business_paid", p_tenant_id: T, p_dedupe_key: n.dedupeKey, p_result: "not_connected" });
  });
});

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

  it("a record that cannot be written (the RPC answers an error, supabase-js does not throw) is not_stored", async () => {
    const f = fakeClient({ notify: { data: { error: "invalid" }, error: null }, record: { data: null, error: { code: "42501" } } });
    expect(await createBillingNotifier(f.client).notify(note())).toBe("not_stored");
  });

  it("S4 does not accept the kind yet (invalid): not_connected, and the alert is recorded with its dedupe key and result", async () => {
    const f = fakeClient({ notify: { data: { error: "invalid" }, error: null } });
    expect(await createBillingNotifier(f.client).notify(note())).toBe("not_connected");
    expect(f.calls[1]).toEqual({
      fn: "billing_alert_record",
      args: { p_kind: "payment_failed", p_tenant_id: T, p_dedupe_key: note().dedupeKey, p_result: "not_connected" },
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

  it("a record that throws never throws out of the notifier: the answer is not_stored", async () => {
    const f = fakeClient({ notify: { data: { error: "invalid" }, error: null }, record: "throw" });
    await expect(createBillingNotifier(f.client).notify(note())).resolves.toBe("not_stored");
  });

  it("createBillingAlert raises only when the alert was not stored; a failed send that is written down is logged, not raised (Q115)", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const raise = (f: ReturnType<typeof fakeClient>) => createBillingAlert(createBillingNotifier(f.client))("payment_failed", { tenant_id: T, invoice_id: "in_1" });
    const down = { data: null, error: { code: "XX000" } };
    await expect(raise(fakeClient({ notify: down }))).resolves.toBeUndefined();
    expect(log).toHaveBeenCalledWith("billing_alert_failed", "payment_failed");
    await expect(raise(fakeClient({ notify: down, record: { data: null, error: { code: "42501" } } }))).rejects.toThrow("billing_alert_failed");
    log.mockRestore();
  });
});

describe("a kind the owner and the platform admin are both told (billing_lapsed)", () => {
  const shared = note({ kind: "billing_lapsed", dedupeKey: "lapsed:22222222-2222-4222-8222-222222222222:2026-12-01T00:00:00+00:00" });
  const adminRow = { p_kind: "platform_billing_lapsed", p_tenant_id: T, p_dedupe_key: `platform:${shared.dedupeKey}`, p_result: "not_connected" };

  it("the owner was told: the owner's row is cleared and the admin still gets a row of their own to be mailed from", async () => {
    const f = fakeClient({});
    expect(await createBillingNotifier(f.client).notify(shared)).toBe("sent");
    expect(f.calls).toEqual([
      { fn: "notify_service", args: expect.objectContaining({ p_kind: "billing_lapsed", p_dedupe_key: shared.dedupeKey }) },
      { fn: "billing_alert_record", args: adminRow },
      { fn: "billing_alert_mark_delivered", args: { p_dedupe_key: shared.dedupeKey } },
    ]);
  });

  it("the owner was not told: the owner's row (own kind and key) and the admin's row are both written, so neither hides the other", async () => {
    const f = fakeClient({ notify: { data: null, error: { code: "XX000" } } });
    expect(await createBillingNotifier(f.client).notify(shared)).toBe("failed");
    expect(f.calls.map((c) => c.fn)).toEqual(["notify_service", "billing_alert_record", "billing_alert_record"]);
    expect(f.calls[1]!.args).toEqual(adminRow);
    expect(f.calls[2]!.args).toEqual({ p_kind: "billing_lapsed", p_tenant_id: T, p_dedupe_key: shared.dedupeKey, p_result: "failed" });
  });

  it("an admin row that cannot be written is not_stored, even though the owner was told; the next run asks again", async () => {
    const f = fakeClient({ record: { data: null, error: { code: "42501" } } });
    expect(await createBillingNotifier(f.client).notify(shared)).toBe("not_stored");
  });

  it("an owner-only kind writes no admin row, and an admin-only kind writes only its own row", async () => {
    const owner = fakeClient({});
    await createBillingNotifier(owner.client).notify(note({ kind: "setup_fee_refunded" }));
    expect(owner.calls.map((c) => c.fn)).toEqual(["notify_service", "billing_alert_mark_delivered"]);
    const admin = fakeClient({});
    await createBillingNotifier(admin.client).notify(note({ kind: "refund_failed" }));
    expect(admin.calls.map((c) => [c.fn, c.args.p_kind])).toEqual([["billing_alert_record", "refund_failed"]]);
  });
});

describe("a refund that waits for a decision is told to the platform admin only (Q51 test 8)", () => {
  it("at proposed there is no owner call at all (no email, no bell): only the admin's own row", async () => {
    const f = fakeClient({});
    const n = note({ kind: "refund_proposed", dedupeKey: "refund_proposed:22222222-2222-4222-8222-222222222222:2026-12-01T00:00:00+00:00" });
    expect(await createBillingNotifier(f.client).notify(n)).toBe("not_connected");
    expect(f.calls.map((c) => [c.fn, c.args.p_kind])).toEqual([["billing_alert_record", "refund_proposed"]]);
  });

  it("the result of a closed refund is the owner's (an owner call, no admin row)", async () => {
    const f = fakeClient({});
    expect(await createBillingNotifier(f.client).notify(note({ kind: "setup_fee_refund_closed", dedupeKey: "setup_fee_refund_closed:r:2026-12-01T00:00:00.000Z" }))).toBe("sent");
    expect(f.calls.map((c) => [c.fn, c.args.p_kind])).toEqual([["notify_service", "setup_fee_refund_closed"], ["billing_alert_mark_delivered", undefined]]);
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
