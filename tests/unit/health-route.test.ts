import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const connection = vi.fn(async () => {});
vi.mock("next/server", async (original) => ({ ...(await original<typeof import("next/server")>()), connection: () => connection() }));
vi.mock("@/lib/env.public", () => ({
  publicEnv: () => ({ NEXT_PUBLIC_SUPABASE_URL: "http://db.example.test", NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY: "sb_publishable_synthetic" }),
}));

/** The real Supabase client over a fake network, so the query, the error shape and the abort are the library's own. */
const fetchMock = vi.fn<typeof fetch>();
const answer = (status: number, body: unknown) => async () => Response.json(body, { status });
const reachable = answer(200, []);
const down = answer(503, { code: "PGRST001", message: "no connection to the database, detail-not-to-leak" });

let GET: () => Promise<Response>;
const log = vi.spyOn(console, "error").mockImplementation(() => {});

beforeEach(async () => {
  vi.resetModules();
  vi.stubGlobal("fetch", fetchMock);
  fetchMock.mockReset();
  connection.mockClear();
  log.mockClear();
  ({ GET } = await import("@/app/api/health/route"));
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

async function expectAnswer(status: number, text: "ok" | "error") {
  const res = await GET();
  expect(res.status).toBe(status);
  expect(res.headers.get("cache-control")).toBe("no-store");
  expect(await res.json()).toEqual({ status: text });
}

describe("/api/health", () => {
  it("is not prerendered: it awaits connection() on every call", async () => {
    fetchMock.mockImplementation(reachable);
    await GET();
    await GET();
    expect(connection).toHaveBeenCalledTimes(2);
  });

  it("asks the database for no rows, with the publishable key", async () => {
    fetchMock.mockImplementation(reachable);
    await expectAnswer(200, "ok");
    const [url, init] = fetchMock.mock.calls[0]!;
    expect(String(url)).toBe("http://db.example.test/rest/v1/tenants?select=id&limit=0");
    expect(new Headers(init?.headers).get("apikey")).toBe("sb_publishable_synthetic");
  });

  it("counts 'permission denied' as reachable: only the database can say it", async () => {
    fetchMock.mockImplementation(answer(401, { code: "42501", message: "permission denied for table tenants" }));
    await expectAnswer(200, "ok");
  });

  it.each([
    ["the database is not reachable", down],
    ["the key is refused", answer(401, { message: "Invalid API key" })],
    ["the gateway fails", answer(502, "bad gateway")],
    ["the network fails", async () => Promise.reject(new TypeError("fetch failed"))],
  ])("answers 503 with no detail and one fixed log line when %s", async (_n, impl) => {
    fetchMock.mockImplementation(impl);
    await expectAnswer(503, "error");
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(log.mock.calls).toEqual([["health_db_unreachable"]]);
  });

  it("answers 503 when the database takes longer than 3 seconds", async () => {
    const timeout = vi.spyOn(AbortSignal, "timeout").mockImplementation((ms) => {
      expect(ms).toBe(3_000);
      return AbortSignal.abort(new DOMException("timed out", "TimeoutError"));
    });
    fetchMock.mockImplementation(async (_url, init) => {
      init?.signal?.throwIfAborted();
      return Response.json([]);
    });
    await expectAnswer(503, "error");
    expect(timeout).toHaveBeenCalled();
    timeout.mockRestore();
  });

  it("reuses an ok answer for 5 seconds, then asks again", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    fetchMock.mockImplementation(reachable);
    await expectAnswer(200, "ok");
    fetchMock.mockImplementation(down);
    vi.advanceTimersByTime(4_999);
    await expectAnswer(200, "ok");
    expect(fetchMock).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(1);
    await expectAnswer(503, "error");
  });

  it("never reuses an error, and calls that arrive together share one query", async () => {
    fetchMock.mockImplementation(down);
    expect((await Promise.all([GET(), GET(), GET()])).map((r) => r.status)).toEqual([503, 503, 503]);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    fetchMock.mockImplementation(reachable);
    await expectAnswer(200, "ok");
  });
});
