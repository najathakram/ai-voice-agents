import { beforeEach, describe, expect, it, vi } from "vitest";
import { removeNotice } from "@/modules/team/model";
import { loadBookableUserIds } from "@/modules/team/queries";

/** Q127: removing a member leaves them bookable in Scheduling; the confirmation says so. */
const fake = vi.hoisted(() => ({ from: vi.fn(), filters: [] as unknown[][], answer: { data: null as unknown, error: null as unknown } }));
vi.mock("@/lib/supabase/server", () => ({
  createClient: async () => ({
    from: (table: string) => {
      fake.from(table);
      const q = {
        select: () => q,
        eq: (...f: unknown[]) => (fake.filters.push(f), q),
        not: (...f: unknown[]) => (fake.filters.push(f), q),
        then: (done: (a: unknown) => unknown) => done(fake.answer),
      };
      return q;
    },
  }),
}));
vi.mock("@/server/supabase-admin", () => ({ createServiceClient: vi.fn() }));

const BOOKABLE = "They can still be booked for visits until you make them inactive in Scheduling.";
const sam = { name: "Sam Synthetic", isMe: false };

beforeEach(() => {
  fake.from.mockClear();
  fake.filters.length = 0;
  fake.answer = { data: [{ user_id: "u-1" }], error: null };
});

describe("loadBookableUserIds", () => {
  it("reads only this business's active people who are linked to an account", async () => {
    expect(await loadBookableUserIds("t-1")).toEqual(["u-1"]);
    expect(fake.from).toHaveBeenCalledWith("staff");
    expect(fake.filters).toEqual([["tenant_id", "t-1"], ["active", true], ["user_id", "is", null]]);
  });

  it("a failed read claims nothing", async () => {
    fake.answer = { data: null, error: { message: "synthetic" } };
    expect(await loadBookableUserIds("t-1")).toEqual([]);
  });
});

describe("the remove confirmation", () => {
  it("says an active person in Scheduling can still be booked", () => {
    expect(removeNotice(sam, true)).toBe(`Sam loses access to this business right away. Their past work stays. You can invite them again, or press Undo straight after. ${BOOKABLE}`);
  });

  it("has no extra sentence for a person without an active staff row", () => {
    expect(removeNotice(sam, false)).toBe("Sam loses access to this business right away. Their past work stays. You can invite them again, or press Undo straight after.");
  });

  it("speaks to you when you remove yourself", () => {
    const me = { name: "Sam Synthetic", isMe: true };
    expect(removeNotice(me, true)).toMatch(/cannot undo this yourself.*You can still be booked for visits until another owner makes you inactive in Scheduling\.$/);
    expect(removeNotice(me, false)).not.toContain("booked");
  });
});
