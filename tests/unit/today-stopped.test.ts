import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import type { SupabaseClient } from "@supabase/supabase-js";
import { describe, expect, it, vi } from "vitest";

// Q104: the Today screen of a business that is out of service, and the empty list of one that has calls. Synthetic only.

vi.mock("next/navigation", () => ({ useRouter: () => ({ push: () => undefined, replace: () => undefined, refresh: () => undefined }) }));
vi.mock("@/modules/calls/actions", () => ({ setFollowUpMany: vi.fn(), undoFollowUpMany: vi.fn() }));

const { CountHeadline } = await import("@/components/today/count-headline");
const { todayState } = await import("@/components/today/live");
const { TodayQueue } = await import("@/components/today/today-queue");
const { queryToday } = await import("@/modules/calls/queries");

const HEADING = "Your receptionist is not taking calls";
const LINE = "Callers are told to try again later. Owners can open Billing, or write to hello@oiee.io.";
type State = ReturnType<typeof todayState>;

const headline = (count: number, state: State, answered7d = 3) =>
  renderToStaticMarkup(createElement(CountHeadline, { count, answered7d, state, headingRef: null }));

const list = (state: State, anyCalls: boolean) => {
  const props = { tab: "needs" as const, q: "", searching: false, shortQuery: false, needsCount: 0, answered7d: 0, state, anyCalls, items: [], truncated: false, selectedId: null, explicit: false, pinned: false, children: null };
  return renderToStaticMarkup(createElement(TodayQueue, props));
};
const CHECK = "text-success";

describe("todayState", () => {
  it("is stopped when the business is lapsed or suspended, whatever else is true", () => {
    for (const service of ["lapsed", "suspended"] as const) {
      expect(todayState("active", 5, service)).toBe("stopped");
      expect(todayState("onboarding", 0, service)).toBe("stopped");
    }
  });

  it("in service, or a state that could not be read: live once set up or once it has answered a call, else setup", () => {
    for (const service of ["in_service", "unknown"] as const) {
      expect(todayState("active", 0, service)).toBe("live");
      expect(todayState("onboarding", 0, service)).toBe("setup");
      expect(todayState("onboarding", 2, service)).toBe("live");
    }
  });
});

describe("Today headline, stopped", () => {
  it("with nobody waiting says the receptionist is not taking calls, with what to do, and never all caught up", () => {
    const html = headline(0, "stopped");
    expect(html).toContain(HEADING);
    expect(html).toContain(LINE);
    expect(html).not.toContain("all caught up");
    expect(html).not.toContain("not live yet");
    expect(html).not.toContain("once you are live");
  });

  it("with callers waiting keeps the count and still says the line", () => {
    const html = headline(2, "stopped");
    expect(html).toContain("callers need you");
    expect(html).toContain(LINE);
  });

  it("is said for no other state", () => {
    for (const state of ["live", "setup"] as const) {
      expect(headline(0, state)).not.toContain(HEADING);
      expect(headline(0, state)).not.toContain("hello@oiee.io");
    }
  });
});

describe("Today, an empty needs list", () => {
  it("live: the green check, as before", () => {
    const html = list("live", true);
    expect(html).toContain("Nobody is waiting on you.");
    expect(html).toContain(CHECK);
    expect(html).toContain("See handled calls");
  });

  it("not live but with calls: nobody is waiting, without the check, and the handled link stays", () => {
    const html = list("setup", true);
    expect(html).toContain("Nobody is waiting on you.");
    expect(html).not.toContain(CHECK);
    expect(html).toContain("See handled calls");
    expect(html).not.toContain("No calls yet.");
  });

  it("not live and truly no calls: no calls yet", () => {
    const html = list("setup", false);
    expect(html).toContain("No calls yet.");
    expect(html).toContain("They appear here");
    expect(html).not.toContain("Nobody is waiting");
  });

  it("stopped: never nobody is waiting, never the check", () => {
    for (const anyCalls of [true, false]) {
      const html = list("stopped", anyCalls);
      expect(html).not.toContain("Nobody is waiting");
      expect(html).not.toContain(CHECK);
      expect(html).not.toContain("They appear here");
      expect(html.includes("See handled calls")).toBe(anyCalls);
      expect(html).not.toContain("No calls yet.");
      expect(html.includes("No calls to show.")).toBe(!anyCalls);
    }
  });
});

describe("queryToday.anyCalls", () => {
  const isProbe = (calls: [string, unknown[]][]) => calls.every(([m]) => m === "select" || m === "eq" || m === "limit");

  /** A client where only the unfiltered one-row read of calls answers with rows: every filtered list and count is empty. */
  const client = (rows: { id: string }[], error: unknown = null, reads: [string, unknown[]][][] = []) =>
    ({
      from() {
        const calls: [string, unknown[]][] = [];
        reads.push(calls);
        const q: unknown = new Proxy(
          {},
          {
            get: (_t, name: string) => {
              if (name === "then") {
                const probe = isProbe(calls);
                return (ok: (v: unknown) => void) => ok(probe ? { data: rows, error, count: 0 } : { data: [], error: null, count: 0 });
              }
              return (...args: unknown[]) => (calls.push([name, args]), q);
            },
          },
        );
        return q;
      },
    }) as unknown as SupabaseClient;

  it("reads this business's calls only", async () => {
    const reads: [string, unknown[]][][] = [];
    await queryToday(client([], null, reads), "t-1", { tab: "needs" });
    const probes = reads.filter(isProbe);
    expect(probes).toHaveLength(1);
    expect(probes[0]!.filter(([m]) => m === "eq").map(([, args]) => args)).toEqual([["tenant_id", "t-1"]]);
  });

  it("is true for a business whose calls are all outside the lists, false for one with none; a failed read throws", async () => {
    expect((await queryToday(client([{ id: "c-1" }]), "t-1", { tab: "needs" })).anyCalls).toBe(true);
    expect((await queryToday(client([]), "t-1", { tab: "needs" })).anyCalls).toBe(false);
    await expect(queryToday(client([], { message: "down" }), "t-1", { tab: "needs" })).rejects.toThrow("today_failed");
  });
});
