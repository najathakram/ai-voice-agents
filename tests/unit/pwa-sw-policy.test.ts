import { readFileSync } from "node:fs";
import { join } from "node:path";
import vm from "node:vm";
import { describe, expect, it } from "vitest";

type Policy = "static" | "navigate" | "pass";
type Req = { url: string; method: string; mode: string; headers: { get(n: string): string | null } };

const source = readFileSync(join(process.cwd(), "public/sw.js"), "utf8");
const ORIGIN = "https://app.example.test";

type FakeResponse = { ok: boolean; status: number; redirected: boolean; type: string; clone(): FakeResponse; tag?: string };
const res = (o: Partial<FakeResponse> = {}): FakeResponse => {
  const r: FakeResponse = { ok: true, status: 200, redirected: false, type: "basic", clone: () => r, ...o };
  return r;
};

function load(net: (r: Req) => Promise<FakeResponse> = async () => res()) {
  const listeners: Record<string, (e: unknown) => void> = {};
  const store = new Map<string, FakeResponse>();
  const puts: string[] = [];
  const state = { failPut: false };
  const urlOf = (r: string | Req) => (typeof r === "string" ? ORIGIN + r : r.url);
  const cache = {
    match: async (r: string | Req) => store.get(urlOf(r)),
    put: async (r: Req, v: FakeResponse) => {
      if (state.failPut) throw new Error("quota");
      puts.push(r.url);
      store.set(r.url, v);
    },
    addAll: async (paths: string[]) => paths.forEach((p) => store.set(ORIGIN + p, res())),
    keys: async () => [...store.keys()].map((url) => ({ url })),
    delete: async (r: { url: string }) => store.delete(r.url),
  };
  const caches = {
    open: async () => cache,
    match: async (r: string | Req) => store.get(urlOf(r)),
    keys: async () => ["static-v1"],
    delete: async () => true,
  };
  const shown: { title: string; options: Record<string, unknown> }[] = [];
  const opened: string[] = [];
  const self = {
    registration: { showNotification: async (title: string, options: Record<string, unknown>) => void shown.push({ title, options }) },
    location: { origin: ORIGIN },
    addEventListener: (n: string, f: (e: unknown) => void) => void (listeners[n] = f),
    skipWaiting: () => Promise.resolve(),
    clients: { claim: () => Promise.resolve(), openWindow: async (u: string) => void opened.push(u) },
  };
  const ctx = vm.createContext({ self, URL, Response, Promise, console, caches, fetch: net });
  vm.runInContext(source + "\n;this.__policyFor = policyFor; this.__PRECACHE = PRECACHE; this.__MAX = MAX_ENTRIES;", ctx);
  const c = ctx as unknown as { __policyFor: (r: Req) => Policy; __PRECACHE: string[]; __MAX: number };
  /** Drives the real fetch listener; resolves to what it answered, or "pass" when it did not respond. */
  const fetchEvent = async (request: Req): Promise<FakeResponse | Response | "pass"> => {
    let answer: Promise<FakeResponse | Response> | undefined;
    listeners.fetch!({ request, respondWith: (p: Promise<FakeResponse | Response>) => void (answer = p) });
    return answer ? answer : "pass";
  };
  /** Fires a listener with extra event fields and resolves when its waitUntil settles. */
  const emit = async (n: string, extra: Record<string, unknown>) => {
    let p: Promise<unknown> | undefined;
    listeners[n]!({ ...extra, waitUntil: (x: Promise<unknown>) => void (p = x) });
    await p;
  };
  return { shown, opened, emit, store2: store, policyFor: c.__policyFor, precache: c.__PRECACHE, max: c.__MAX, store, puts, state, fetchEvent, run: async (n: string) => {
      let p: Promise<unknown> | undefined;
      listeners[n]!({ waitUntil: (x: Promise<unknown>) => void (p = x) });
      await p;
    },
  };
}

function req(path: string, init: { method?: string; mode?: string; rsc?: boolean } = {}): Req {
  const url = path.startsWith("http") ? path : ORIGIN + path;
  return {
    url,
    method: init.method ?? "GET",
    mode: init.mode ?? "cors",
    headers: { get: (n) => (init.rsc && n.toLowerCase() === "rsc" ? "1" : null) },
  };
}

describe("service worker policy", () => {
  const { policyFor, precache } = load();
  it.each(["/_next/static/chunks/a.js", "/icons/icon-192.png", "/manifest.webmanifest"])("%s is static", (p) =>
    expect(policyFor(req(p))).toBe("static"),
  );
  it("treats a navigation as navigate", () => expect(policyFor(req("/customers/1", { mode: "navigate" }))).toBe("navigate"));
  it.each([
    ["/api/x", {}],
    ["/auth/login", {}],
    ["/_next/image?url=a", {}],
    ["/calls?_rsc=1", {}],
    ["/calls", { rsc: true }],
    ["/calls", {}],
    ["/_next/static/chunks/a.js", { method: "POST" }],
    ["/customers", { method: "POST" }],
    ["https://abc.supabase.co/storage/v1/x", {}],
    ["https://abc.supabase.co/_next/static/a.js", {}],
  ] as const)("%s passes through", (p, init) => expect(policyFor(req(p, init))).toBe("pass"));
  it("precaches exactly three paths", () =>
    expect([...precache]).toEqual(["/offline", "/manifest.webmanifest", "/icons/icon-192.png"]));
});

describe("service worker caching behaviour", () => {
  it("answers a navigation from the network and never stores it", async () => {
    const t = load(async () => res({ tag: "page" }));
    const out = await t.fetchEvent(req("/customers/1", { mode: "navigate" }));
    expect((out as FakeResponse).tag).toBe("page");
    expect(t.puts).toEqual([]);
  });
  it("answers the offline page when a navigation fails, still storing nothing", async () => {
    const t = load(async () => Promise.reject(new Error("offline")));
    t.store.set(ORIGIN + "/offline", res({ tag: "offline" }));
    const out = await t.fetchEvent(req("/customers", { mode: "navigate" }));
    expect((out as FakeResponse).tag).toBe("offline");
    expect(t.puts).toEqual([]);
  });
  it("does not respond to a passed-through request", async () => {
    const t = load();
    expect(await t.fetchEvent(req("/api/x"))).toBe("pass");
    expect(t.puts).toEqual([]);
  });
  it.each([
    ["redirected", { redirected: true }],
    ["not 200", { status: 206 }],
    ["an error", { ok: false, status: 500 }],
    ["opaque", { type: "opaque" }],
  ] as const)("returns but never stores a %s static response", async (_n, over) => {
    const t = load(async () => res(over));
    const out = await t.fetchEvent(req("/_next/static/chunks/a.js"));
    expect(out).not.toBe("pass");
    expect(t.puts).toEqual([]);
  });
  it("stores a 200 basic static response and then serves it from the cache", async () => {
    let hits = 0;
    const t = load(async () => (hits += 1, res({ tag: "js" })));
    await t.fetchEvent(req("/_next/static/chunks/a.js"));
    expect(t.puts).toEqual([ORIGIN + "/_next/static/chunks/a.js"]);
    const again = await t.fetchEvent(req("/_next/static/chunks/a.js"));
    expect((again as FakeResponse).tag).toBe("js");
    expect(hits).toBe(1);
  });
  it("still answers when the cache write fails", async () => {
    const t = load(async () => res({ tag: "js" }));
    t.state.failPut = true;
    const out = await t.fetchEvent(req("/_next/static/chunks/a.js"));
    expect((out as FakeResponse).tag).toBe("js");
  });
  it("trims to the limit but never evicts the precached files", async () => {
    const t = load();
    await t.run("install");
    for (const p of t.precache) expect(t.store.has(ORIGIN + p)).toBe(true);
    for (let i = 0; i < t.max + 25; i += 1) await t.fetchEvent(req(`/_next/static/chunks/c${i}.js`));
    for (const p of t.precache) expect(t.store.has(ORIGIN + p), p).toBe(true);
    expect(t.store.size).toBe(t.max + t.precache.length);
    // The oldest chunks went first.
    expect(t.store.has(ORIGIN + "/_next/static/chunks/c0.js")).toBe(false);
    expect(t.store.has(ORIGIN + `/_next/static/chunks/c${t.max + 24}.js`)).toBe(true);
  });
});

describe("push", () => {
  const data = (o: unknown) => ({ json: () => o });
  it("shows a notification from the payload and caches nothing", async () => {
    const t = load();
    await t.emit("push", { data: data({ title: "Urgent call", body: "Northside Roofing", tag: "n1", url: "https://app.example.test/calls/c1" }) });
    expect(t.shown).toEqual([{ title: "Urgent call", options: { body: "Northside Roofing", tag: "n1", icon: "/icons/icon-192.png", data: { url: "https://app.example.test/calls/c1" } } }]);
    expect(t.puts).toEqual([]);
    expect(t.store2.size).toBe(0);
  });
  it("a payload that is not JSON, or has no title, still shows the app name and never throws", async () => {
    const t = load();
    await t.emit("push", { data: { json: () => { throw new Error("not json"); } } });
    await t.emit("push", { data: undefined });
    await t.emit("push", { data: data({ body: 5 }) });
    expect(t.shown.map((s) => s.title)).toEqual(["oiee", "oiee", "oiee"]);
    expect(t.shown.every((s) => s.options.body === "" || s.options.body === undefined)).toBe(true);
  });
  it("a tap closes the notification and opens a same-origin address, and the app root for any other origin", async () => {
    for (const [url, opened] of [
      ["https://app.example.test/calls/c1", ORIGIN + "/calls/c1"],
      ["/calls/c2", ORIGIN + "/calls/c2"],
      ["https://evil.example/phish", ORIGIN + "/"],
      ["javascript:alert(1)", ORIGIN + "/"],
      [undefined, ORIGIN + "/"],
    ] as const) {
      const t = load();
      let closed = 0;
      await t.emit("notificationclick", { notification: { close: () => void (closed += 1), data: { url } } });
      expect(closed).toBe(1);
      expect(t.opened, String(url)).toEqual([opened]);
    }
  });
});
