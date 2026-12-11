import { createHash, timingSafeEqual } from "node:crypto";
import { describe, expect, it, vi } from "vitest";
import { authenticateTool, parseToolBearer, type CredentialRow } from "@/server/tool-auth";

const AGENT = "3f6c1e52-8a0b-4d7e-9c11-0a1b2c3d4e5f";
const TENANT = "11111111-2222-4333-8444-555555555555";
const sha = (s: string) => createHash("sha256").update(s).digest("hex");
const row = (secret: string, over: Partial<CredentialRow> = {}): CredentialRow => ({
  tenant_id: TENANT,
  secret_hash: sha(secret),
  revoked: false,
  ...over,
});
const bearer = (token: string) => new Headers({ authorization: `Bearer ${token}` });
const lookupOf = (rows: CredentialRow[]) => vi.fn(async () => rows);

describe("authenticateTool", () => {
  it("accepts the right key and takes the tenant from the credential row", async () => {
    const auth = await authenticateTool(bearer(`${AGENT}.s3cret`), lookupOf([row("s3cret")]));
    expect(auth).toEqual({ tenantId: TENANT, agentId: AGENT });
  });

  it("rejects a wrong secret", async () => {
    expect(await authenticateTool(bearer(`${AGENT}.nope`), lookupOf([row("s3cret")]))).toBeNull();
  });

  it("rejects the old secret after a rotation (only the newest row can match)", async () => {
    const rows = [row("new-secret"), row("old-secret", { revoked: true })];
    expect(await authenticateTool(bearer(`${AGENT}.old-secret`), lookupOf(rows))).toBeNull();
    expect(await authenticateTool(bearer(`${AGENT}.new-secret`), lookupOf(rows))).not.toBeNull();
  });

  it("rejects the old secret even if the old row was not marked revoked", async () => {
    const rows = [row("new-secret"), row("old-secret")];
    expect(await authenticateTool(bearer(`${AGENT}.old-secret`), lookupOf(rows))).toBeNull();
  });

  it("rejects a revoked key", async () => {
    expect(await authenticateTool(bearer(`${AGENT}.s3cret`), lookupOf([row("s3cret", { revoked: true })]))).toBeNull();
  });

  it.each([
    ["no dot", AGENT],
    ["two dots", `${AGENT}.a.b`],
    ["empty secret", `${AGENT}.`],
    ["empty agent", ".s3cret"],
    ["agent that is not a uuid", "agent-1.s3cret"],
  ])("rejects a malformed token: %s", async (_name, token) => {
    const lookup = lookupOf([row("s3cret")]);
    expect(await authenticateTool(bearer(token), lookup)).toBeNull();
  });

  it("rejects a missing or non-bearer header", async () => {
    expect(await authenticateTool(new Headers(), lookupOf([row("s3cret")]))).toBeNull();
    expect(await authenticateTool(new Headers({ authorization: `Basic ${AGENT}.s3cret` }), lookupOf([row("s3cret")]))).toBeNull();
  });

  it("unknown agent compares against a fixed dummy digest, once", async () => {
    const compare = vi.fn((a: Buffer, b: Buffer) => timingSafeEqual(a, b));
    expect(await authenticateTool(bearer(`${AGENT}.s3cret`), lookupOf([]), compare)).toBeNull();
    expect(compare).toHaveBeenCalledTimes(1);
    const [supplied, expected] = compare.mock.calls[0]!;
    expect(supplied.length).toBe(32);
    expect(expected.length).toBe(32);
    expect(expected.equals(Buffer.from(sha("s3cret"), "hex"))).toBe(false);
  });

  it("a known agent also compares exactly once", async () => {
    const compare = vi.fn((a: Buffer, b: Buffer) => timingSafeEqual(a, b));
    await authenticateTool(bearer(`${AGENT}.s3cret`), lookupOf([row("s3cret")]), compare);
    expect(compare).toHaveBeenCalledTimes(1);
  });

  it("a stored hash that is not a sha256 digest never authenticates", async () => {
    const rows = [row("s3cret", { secret_hash: "not-hex" })];
    expect(await authenticateTool(bearer(`${AGENT}.s3cret`), lookupOf(rows))).toBeNull();
  });

  it("a comparison that says no wins even if everything else looks right", async () => {
    expect(await authenticateTool(bearer(`${AGENT}.s3cret`), lookupOf([row("s3cret")]), () => false)).toBeNull();
  });

  it("a lookup failure throws (an outage is not a bad key)", async () => {
    await expect(
      authenticateTool(bearer(`${AGENT}.s3cret`), async () => {
        throw new Error("credential_lookup_failed");
      }),
    ).rejects.toThrow();
  });
});

describe("parseToolBearer", () => {
  it("lowercases the agent id and keeps the secret as is", () => {
    expect(parseToolBearer(bearer(`${AGENT.toUpperCase()}.AbC`))).toEqual({ agentId: AGENT, secret: "AbC" });
  });
});
