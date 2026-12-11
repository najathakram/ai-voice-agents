import { describe, expect, it, vi } from "vitest";
import { strictFake } from "../support/strict-fake";

describe("strictFake: a fake names the members it lacks", () => {
  it("records a missing nested member by path and keeps present members as they are", async () => {
    const misses: string[] = [];
    const list = vi.fn().mockResolvedValue({ data: [] });
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const fake = strictFake<any>({ isConfigured: true, client: { items: { list } } }, "stripe", misses);

    expect(fake.isConfigured).toBe(true);
    await fake.client.items.list({});
    expect(list).toHaveBeenCalledTimes(1);
    expect(fake.client.checkout).toBeUndefined();
    expect(fake.client.items.del).toBeUndefined();

    expect(misses).toEqual(["stripe.client.checkout", "stripe.client.items.del"]);
  });

  it("keeps object identity and ignores the probes the runner and promises make", async () => {
    const misses: string[] = [];
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const fake = strictFake<any>({ client: { a: {} } }, "stripe", misses);

    expect(fake.client).toBe(fake.client);
    await Promise.resolve(fake.client);
    expect(fake).toEqual(expect.anything());
    expect(misses).toEqual([]);
  });
});
