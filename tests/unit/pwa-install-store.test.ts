import { describe, expect, it } from "vitest";
import { createInstallStore } from "@/components/pwa/install-store";

function fakeEvent(name = "beforeinstallprompt") {
  const e = new Event(name, { cancelable: true });
  return Object.assign(e, { prompt: async () => {}, userChoice: Promise.resolve({ outcome: "dismissed" as const }) });
}

describe("install store", () => {
  it("keeps the browser event from before any component mounted, and stops the default mini bar", () => {
    const target = new EventTarget();
    const store = createInstallStore();
    store.start(target);
    expect(store.getEvent()).toBeNull();
    const e = fakeEvent();
    target.dispatchEvent(e);
    expect(store.getEvent()).toBe(e);
    expect(e.defaultPrevented).toBe(true);
  });
  it("tells subscribers about every change", () => {
    const target = new EventTarget();
    const store = createInstallStore();
    store.start(target);
    let calls = 0;
    const off = store.subscribe(() => (calls += 1));
    target.dispatchEvent(fakeEvent());
    store.clear();
    expect(calls).toBe(2);
    off();
    target.dispatchEvent(fakeEvent());
    expect(calls).toBe(2);
  });
  it("clears on dismissal and returns only with a new browser event", () => {
    const target = new EventTarget();
    const store = createInstallStore();
    store.start(target);
    target.dispatchEvent(fakeEvent());
    store.clear();
    expect(store.getEvent()).toBeNull();
    const next = fakeEvent();
    target.dispatchEvent(next);
    expect(store.getEvent()).toBe(next);
  });
  it("clears and marks installed on appinstalled, and a later event does not bring the item back", () => {
    const target = new EventTarget();
    const store = createInstallStore();
    store.start(target);
    target.dispatchEvent(fakeEvent());
    target.dispatchEvent(new Event("appinstalled"));
    expect(store.getEvent()).toBeNull();
    expect(store.isInstalled()).toBe(true);
    target.dispatchEvent(fakeEvent());
    expect(store.getEvent()).toBeNull();
  });
  it("start is idempotent", () => {
    const target = new EventTarget();
    const store = createInstallStore();
    store.start(target);
    store.start(target);
    let calls = 0;
    store.subscribe(() => (calls += 1));
    target.dispatchEvent(fakeEvent());
    expect(calls).toBe(1);
  });
});
