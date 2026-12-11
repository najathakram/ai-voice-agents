import { readFileSync } from "node:fs";
import { beforeEach, describe, expect, it, vi } from "vitest";

const load = vi.fn();
vi.mock("@/modules/notifications/bell", () => ({ loadBellData: (...a: unknown[]) => load(...a) }));

const { GET } = await import("@/app/api/notifications/bell/route");

describe("/api/notifications/bell", () => {
  beforeEach(() => load.mockReset());

  it("answers the member's bell, never cached", async () => {
    load.mockResolvedValue({ ok: true, unread: 2, items: [], timeZone: "America/Chicago" });
    const res = await GET();
    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toBe("no-store");
    expect(await res.json()).toEqual({ ok: true, unread: 2, items: [], timeZone: "America/Chicago" });
  });

  it("a member it cannot read gets 403 and no data", async () => {
    load.mockResolvedValue({ ok: false });
    const res = await GET();
    expect(res.status).toBe(403);
    expect(await res.json()).toEqual({ ok: false });
  });
});

describe("the bell's poll stays outside the router", () => {
  // A server action runs in the router's queue; a poll cut off by a lost connection could then replace the page with
  // the offline page (pwa.spec.ts "shows the offline bar"). The poll is a plain fetch of the GET route instead.
  const src = readFileSync("src/components/notifications/use-bell.ts", "utf8");
  it("uses fetch of the GET route, not a server action", () => {
    expect(src).toContain('fetch("/api/notifications/bell"');
    expect(src).not.toMatch(/from "@\/modules\/notifications\/actions"/);
  });
  it("does not ask while the browser is offline, and asks again when it is back", () => {
    expect(src).toContain("navigator.onLine === false");
    expect(src).toContain('addEventListener("online"');
  });
});
