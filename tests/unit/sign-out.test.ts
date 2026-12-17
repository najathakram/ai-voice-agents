import { afterEach, describe, expect, it, vi } from "vitest";
import { signOutAndLeave } from "@/components/app-shell/sign-out";

// One sign-out path for the sidebar button, the phone More sheet and the "no access" page (P61, B2).
afterEach(() => vi.useRealTimers());

const run = (o: { unsubscribe?: () => Promise<unknown>; signOut?: () => Promise<unknown> }) => {
  const calls: string[] = [];
  return {
    calls,
    done: signOutAndLeave({
      unsubscribe: async () => (calls.push("unsubscribe"), o.unsubscribe?.()),
      signOut: async () => (calls.push("signOut"), o.signOut?.()),
      leave: () => void calls.push("leave"),
    }),
  };
};

describe("sign-out", () => {
  it("unsubscribes this device's push, signs out, then navigates, in that order", async () => {
    const t = run({});
    await t.done;
    expect(t.calls).toEqual(["unsubscribe", "signOut", "leave"]);
  });
  it("still signs out and navigates when the unsubscribe rejects", async () => {
    const t = run({ unsubscribe: async () => Promise.reject(new Error("no worker")) });
    await t.done;
    expect(t.calls).toEqual(["unsubscribe", "signOut", "leave"]);
  });
  it("still navigates when the sign-out rejects (it never strands the person on the page)", async () => {
    const t = run({ signOut: async () => Promise.reject(new Error("offline")) });
    await t.done;
    expect(t.calls).toEqual(["unsubscribe", "signOut", "leave"]);
  });
  it("does not wait more than 2 seconds for an unsubscribe that hangs", async () => {
    vi.useFakeTimers();
    const t = run({ unsubscribe: () => new Promise(() => {}) });
    await vi.advanceTimersByTimeAsync(2000);
    await t.done;
    expect(t.calls).toEqual(["unsubscribe", "signOut", "leave"]);
  });
});
