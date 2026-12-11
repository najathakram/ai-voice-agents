import { beforeEach, describe, expect, it, vi } from "vitest";

// A plain recorder, not vi.fn: a spy that returns a rejected promise is reported by vitest as an unhandled error.
const handler = {
  calls: 0,
  impl: async (): Promise<string | null> => null,
};
vi.mock("@/modules/billing/events", () => {
  class BillingPermanentError extends Error {}
  return {
    BillingPermanentError,
    handleStripeInboxRow: async () => {
      handler.calls += 1;
      return handler.impl();
    },
  };
});

import { BillingPermanentError } from "@/modules/billing/events";
import { processInboxBatch } from "@/modules/calls/process";

const NOW = Date.parse("2026-12-11T12:00:00.000Z");
const at = (secondsLeft: number) => new Date(NOW + secondsLeft * 1000).toISOString();

interface Row {
  id: number;
  provider: string;
  event_type: string;
  payload: unknown;
  attempts?: number;
  max_attempts?: number;
  locked_until?: string | null;
}

function fakeDb(rows: Row[], failState: "failed" | "dead" = "failed") {
  const calls: Array<{ name: string; args: Record<string, unknown> }> = [];
  const db = {
    rpc: vi.fn(async (name: string, args: Record<string, unknown>) => {
      calls.push({ name, args });
      if (name === "inbox_claim") return { data: rows, error: null };
      if (name === "inbox_fail") return { data: failState, error: null };
      return { data: null, error: null };
    }),
  };
  return { db: db as never, calls, of: (n: string) => calls.filter((c) => c.name === n) };
}

const stripeRow = (over: Partial<Row> = {}): Row => ({
  id: 1,
  provider: "stripe",
  event_type: "invoice.paid",
  payload: { v: 1 },
  attempts: 1,
  max_attempts: 8,
  locked_until: at(60),
  ...over,
});

beforeEach(() => {
  handler.calls = 0;
  handler.impl = async () => null;
});

describe("processInboxBatch provider dispatch", () => {
  it("dispatches a stripe row to the billing handler once instead of dead-lettering it", async () => {
    handler.impl = async () => "tenant-1";
    const { db, of } = fakeDb([stripeRow()]);
    const result = await processInboxBatch({ now: () => NOW }, db);
    expect(handler.calls).toBe(1);
    expect(of("inbox_complete")[0]?.args).toEqual({ p_id: 1, p_tenant_id: "tenant-1" });
    expect(of("inbox_fail")).toHaveLength(0);
    expect(result).toMatchObject({ claimed: 1, processed: 1, dead: 0 });
  });

  it("completes a stripe row that is not ours (null tenant) without failing it", async () => {
    handler.impl = async () => null;
    const { db, of } = fakeDb([stripeRow()]);
    await processInboxBatch({ now: () => NOW }, db);
    expect(of("inbox_complete")[0]?.args).toEqual({ p_id: 1, p_tenant_id: null });
  });

  it("dead-letters a row from a provider with no handler as permanent", async () => {
    const { db, of } = fakeDb([stripeRow({ provider: "twilio" })], "dead");
    const result = await processInboxBatch({ now: () => NOW }, db);
    expect(handler.calls).toBe(0);
    expect(of("inbox_fail")[0]?.args).toMatchObject({ p_permanent: true, p_error: "unsupported_provider" });
    expect(result.dead).toBe(1);
  });

  it("does not let an object-prototype name pass as a provider", async () => {
    const { db, of } = fakeDb([stripeRow({ provider: "constructor" })], "dead");
    await processInboxBatch({ now: () => NOW }, db);
    expect(of("inbox_fail")[0]?.args).toMatchObject({ p_permanent: true, p_error: "unsupported_provider" });
  });

  it("fails a stripe row permanently when the handler says no retry can help", async () => {
    handler.impl = async () => {
      throw new BillingPermanentError("client_reference_mismatch");
    };
    const { db, of } = fakeDb([stripeRow()], "dead");
    await processInboxBatch({ now: () => NOW }, db);
    expect(of("inbox_fail")[0]?.args).toMatchObject({ p_permanent: true, p_error: "client_reference_mismatch" });
  });

  it("fails a stripe row transiently when the handler throws an ordinary error", async () => {
    handler.impl = async () => {
      throw new Error("stripe_timeout");
    };
    const { db, of } = fakeDb([stripeRow()]);
    const result = await processInboxBatch({ now: () => NOW }, db);
    expect(of("inbox_fail")[0]?.args).toMatchObject({ p_permanent: false });
    expect(result.retried).toBe(1);
  });

  it("keeps the phonic path: a phonic row is still parsed by the phonic schema", async () => {
    const { db, of } = fakeDb([{ id: 5, provider: "phonic", event_type: "x", payload: { nope: true } }], "dead");
    await processInboxBatch({ now: () => NOW }, db);
    expect(handler.calls).toBe(0);
    expect(of("inbox_fail")[0]?.args).toMatchObject({ p_permanent: true, p_error: "payload_schema_mismatch" });
  });
});

describe("Stripe lease guard", () => {
  it("releases a stripe row with under 20 s of lease left, without applying it", async () => {
    const { db, of } = fakeDb([stripeRow({ locked_until: at(19) })]);
    const result = await processInboxBatch({ now: () => NOW }, db);
    expect(handler.calls).toBe(0);
    expect(of("inbox_fail")[0]?.args).toEqual({ p_id: 1, p_error: "lease_too_short", p_permanent: false });
    expect(of("inbox_complete")).toHaveLength(0);
    expect(result).toMatchObject({ claimed: 1, processed: 0, retried: 1, dead: 0 });
  });

  it("starts a stripe row with 21 s of lease left", async () => {
    handler.impl = async () => "t";
    const { db } = fakeDb([stripeRow({ locked_until: at(21) })]);
    await processInboxBatch({ now: () => NOW }, db);
    expect(handler.calls).toBe(1);
  });

  it("does not release a stripe row on its last attempt (releasing would dead-letter it)", async () => {
    handler.impl = async () => "t";
    const { db } = fakeDb([stripeRow({ locked_until: at(5), attempts: 8, max_attempts: 8 })]);
    await processInboxBatch({ now: () => NOW }, db);
    expect(handler.calls).toBe(1);
  });

  it("never applies the guard to a phonic row", async () => {
    const { db, of } = fakeDb(
      [{ id: 7, provider: "phonic", event_type: "x", payload: {}, locked_until: at(1), attempts: 1, max_attempts: 8 }],
      "dead",
    );
    await processInboxBatch({ now: () => NOW }, db);
    expect(of("inbox_fail")[0]?.args).toMatchObject({ p_error: "payload_schema_mismatch" });
  });
});
