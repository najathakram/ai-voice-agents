/** Q153: which Stripe key the portal script takes. It only calls the pure check: nothing here can reach Stripe. */
import { describe, expect, it } from "vitest";
import { checkPortalKey } from "../../scripts/stripe-portal-config.mjs";

const TEST_KEY = "sk_test_fake";
const LIVE_KEY = "sk_live_fake";

describe("checkPortalKey", () => {
  it("takes a test key without --live and a live key with it, with different idempotency keys", () => {
    expect(checkPortalKey(TEST_KEY, [])).toEqual({ idempotencyKey: "portal-config:v1" });
    expect(checkPortalKey(LIVE_KEY, ["--live"])).toEqual({ idempotencyKey: "portal-config:live:v1" });
  });

  it.each([
    ["a live key without --live", LIVE_KEY, []],
    ["a test key with --live", TEST_KEY, ["--live"]],
    ["no key", undefined, []],
    ["no key with --live", undefined, ["--live"]],
    ["another kind of key", "rk_live_fake", ["--live"]],
  ])("refuses %s, saying why and that nothing was created, without any of the key", (_name, key, args) => {
    const answer = checkPortalKey(key, args);
    expect(answer).not.toHaveProperty("idempotencyKey");
    expect(answer.error).toContain("Nothing was created.");
    expect(answer.error).not.toContain("fake");
  });
});
