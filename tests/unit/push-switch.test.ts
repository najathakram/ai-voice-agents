import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { NotificationSettings } from "@/components/notifications/notification-settings";
import { PUSH_COPY, disabledReason, syncOnLoad, turnOff, turnOn, type PushApi, type PushEnv, type SubLike } from "@/components/notifications/push-client";

vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: () => {}, replace: () => {} }) }));

// The switch's rules, driven through a fake browser (no jsdom in this repo: the logic lives in push-client.ts).
const KEY = "BNcRdreALRFXTkOOUHK1EtK2wtaz5Ry4YfYCA_0QTpQtUbVlUls0VJXg7A8u-Ts1XbjhazAkj7I99e8QcYP7DkM";
const keyBuffer = (k: string) => Uint8Array.from(Buffer.from(k, "base64url")).buffer as ArrayBuffer;
const OTHER = "BIjyxIWPUsW2yIbYZ6GwtR0ZHZ3dbKsDm5TDGQ5u2Dr_yrdQJJQ8Dx1m-6QdKX5Jmk8o9V8s6Rb8c_lhhy3wAIk";

const env = (o: Partial<PushEnv> = {}): PushEnv => ({ keySet: true, ios: false, standalone: false, hasPushManager: true, hasServiceWorker: true, permission: "default", ...o });

function fakeApi(o: { sub?: { key?: string | null; noOptions?: boolean } | null; permission?: NotificationPermission; request?: NotificationPermission; set?: { ok: false } | { ok: true; showCaller: boolean } } = {}) {
  const log: string[] = [];
  let current: SubLike | null =
    o.sub === undefined || o.sub === null
      ? null
      : ({
          endpoint: "https://fcm.googleapis.com/fcm/send/synthetic-1",
          options: o.sub.noOptions ? undefined : { applicationServerKey: keyBuffer(o.sub.key ?? KEY) },
          toJSON: () => ({ keys: { p256dh: "AAAA", auth: "BBBB" } }),
          unsubscribe: async () => (log.push("unsubscribe"), (current = null), true),
        } as SubLike);
  const api: PushApi = {
    permission: () => o.permission ?? "granted",
    requestPermission: async () => (log.push("requestPermission"), o.request ?? "granted"),
    registration: async () => (
      log.push("registration"),
      {
        pushManager: {
          getSubscription: async () => current,
          subscribe: async () => {
            log.push("subscribe");
            current = { endpoint: "https://fcm.googleapis.com/fcm/send/synthetic-2", toJSON: () => ({ keys: { p256dh: "AAAA", auth: "BBBB" } }), unsubscribe: async () => (log.push("unsubscribe"), (current = null), true) };
            return current;
          },
        },
      }
    ),
    set: async () => (log.push("set"), o.set ?? { ok: true, showCaller: false }),
    remove: async () => void log.push("remove"),
  };
  return { api, log };
}

describe("why the switch is disabled", () => {
  it("says the exact words for not set up, iPhone not installed, no PushManager and denied", () => {
    expect(disabledReason(env({ keySet: false }))).toBe("Push alerts are not set up yet.");
    expect(disabledReason(env({ ios: true, hasPushManager: false }))).toBe("On iPhone, add oiee to your Home Screen first (Share, then Add to Home Screen). Needs iOS 16.4 or later.");
    expect(disabledReason(env({ hasPushManager: false }))).toBe("This browser cannot show alerts. Email and text alerts still work.");
    expect(disabledReason(env({ hasServiceWorker: false }))).toBe(PUSH_COPY.noBrowser);
    expect(disabledReason(env({ permission: "denied" }))).toBe("Notifications are blocked for oiee on this device. Allow them in your device or browser settings, then come back here.");
  });
  it("is usable on desktop and Android in a tab, and on an installed iPhone", () => {
    expect(disabledReason(env())).toBeNull();
    expect(disabledReason(env({ ios: true, standalone: true }))).toBeNull();
  });
});

describe("turning on", () => {
  it("asks for permission as the very first step of the click, before the worker is touched", async () => {
    const { api, log } = fakeApi();
    expect(await turnOn(api, KEY)).toEqual({ on: true, showCaller: false });
    expect(log).toEqual(["requestPermission", "registration", "subscribe", "set"]);
  });
  it("a dismissed or denied prompt turns nothing on and registers nothing", async () => {
    for (const request of ["default", "denied"] as const) {
      const { api, log } = fakeApi({ request });
      expect(await turnOn(api, KEY)).toBe("not_granted");
      expect(log).toEqual(["requestPermission"]);
    }
  });
  it("a refused registration undoes the browser subscription", async () => {
    const { api, log } = fakeApi({ set: { ok: false } });
    expect(await turnOn(api, KEY)).toBe("failed");
    expect(log.at(-1)).toBe("unsubscribe");
  });
  it("the device's lock-screen switch comes back from the server", async () => {
    expect(await turnOn(fakeApi({ set: { ok: true, showCaller: true } }).api, KEY)).toEqual({ on: true, showCaller: true });
  });
});

describe("on page load", () => {
  it("a subscription made with another public key is unsubscribed, shown Off with the notice, and not registered", async () => {
    const { api, log } = fakeApi({ sub: { key: OTHER } });
    expect(await syncOnLoad(api, KEY)).toEqual({ on: false, showCaller: false, notice: "Push alerts stopped on this device. Turn them on again." });
    expect(log.filter((l) => l === "unsubscribe")).toHaveLength(1);
    expect(log).not.toContain("set");
  });
  it("a matching subscription is registered again, quietly", async () => {
    const { api, log } = fakeApi({ sub: {} });
    expect(await syncOnLoad(api, KEY)).toEqual({ on: true, showCaller: false });
    expect(log).toContain("set");
    expect(log).not.toContain("unsubscribe");
  });
  it("when the browser gives no options the compare is skipped", async () => {
    expect(await syncOnLoad(fakeApi({ sub: { noOptions: true } }).api, KEY)).toEqual({ on: true, showCaller: false });
  });
  it("no permission, or no subscription, is Off and touches nothing", async () => {
    const a = fakeApi({ permission: "default", sub: {} });
    expect(await syncOnLoad(a.api, KEY)).toEqual({ on: false, showCaller: false });
    expect(a.log).toEqual([]);
    expect(await syncOnLoad(fakeApi({ sub: null }).api, KEY)).toEqual({ on: false, showCaller: false });
  });
});

describe("turning off", () => {
  it("unsubscribes the browser and then removes the server rows", async () => {
    const { api, log } = fakeApi({ sub: {} });
    await turnOff(api);
    expect(log.filter((l) => l !== "registration")).toEqual(["unsubscribe", "remove"]);
  });
});

describe("the section", () => {
  const props = { prefs: [], email: { address: null, connected: false }, senderState: "ready", phone: null, pushKey: KEY };
  it("is hidden for staff and shown for an owner or manager, with the switch labelled", () => {
    const staff = renderToStaticMarkup(createElement(NotificationSettings, { ...props, isLead: false }));
    const lead = renderToStaticMarkup(createElement(NotificationSettings, { ...props, isLead: true }));
    expect(staff).not.toContain("Push alerts");
    expect(lead).toContain("Push alerts");
    expect(lead).toContain("Alerts on this device");
    expect(lead).not.toContain("Show who called on the lock screen"); // only once the switch is on
  });
});
