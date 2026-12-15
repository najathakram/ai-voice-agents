import { describe, expect, it } from "vitest";
import { readPagesById } from "@/lib/read-pages";

/** A table of n ids answered like the API: ascending after the cursor, never more than 1,000 rows a request. */
function table(n: number, failAt?: number) {
  const ids = Array.from({ length: n }, (_, i) => `id-${String(i).padStart(5, "0")}`);
  let calls = 0;
  const build = async (after: string | null, size: number) => {
    calls += 1;
    if (calls === failAt) return { data: null, error: new Error("boom") };
    return { data: ids.filter((id) => after === null || id > after).slice(0, Math.min(size, 1000)).map((id) => ({ id })), error: null };
  };
  return { build, calls: () => calls };
}

describe("readPagesById", () => {
  it("reads past 1,000 rows without a gap or a repeat", async () => {
    const t = table(2500);
    const got = await readPagesById(t.build, 5000);
    expect(got?.capped).toBe(false);
    expect(got?.rows).toHaveLength(2500);
    expect(new Set(got?.rows.map((r) => r.id)).size).toBe(2500);
  });
  it("says capped, and returns exactly the cap, when more rows matched", async () => {
    const got = await readPagesById(table(2501).build, 2000);
    expect(got?.capped).toBe(true);
    expect(got?.rows).toHaveLength(2000);
    expect((await readPagesById(table(2000).build, 2000))?.capped).toBe(false);
  });
  it("fails closed when any page fails", async () => {
    expect(await readPagesById(table(2500, 3).build, 5000)).toBeNull();
  });
  it("answers an empty table", async () => {
    expect(await readPagesById(table(0).build, 10)).toEqual({ rows: [], capped: false });
  });
});
