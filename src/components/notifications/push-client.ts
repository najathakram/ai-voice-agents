/**
 * Browser side of push alerts (P61). Pure logic with the browser and the server actions passed in, so it is tested in node.
 * Rules that must hold (decision 2026-12-16): the permission prompt is the FIRST await of the click (iOS needs the user
 * gesture); a subscription made with another public key is unsubscribed on page load; nothing here is logged.
 */
export const PUSH_COPY = {
  notSetUp: "Push alerts are not set up yet.",
  iphone: "On iPhone, add oiee to your Home Screen first (Share, then Add to Home Screen). Needs iOS 16.4 or later.",
  noBrowser: "This browser cannot show alerts. Email and text alerts still work.",
  blocked: "Notifications are blocked for oiee on this device. Allow them in your device or browser settings, then come back here.",
  keyChanged: "Push alerts stopped on this device. Turn them on again.",
  on: "Alerts on this device: on.",
  off: "Alerts on this device: off.",
  notTurnedOn: "Alerts were not turned on.",
} as const;

export interface PushEnv {
  keySet: boolean;
  ios: boolean;
  standalone: boolean;
  hasPushManager: boolean;
  hasServiceWorker: boolean;
  permission: NotificationPermission | "unsupported";
}

/** Why the switch is disabled, or null when it can be used. The order matters: a Safari tab has no PushManager, but the real fix is the Home Screen. */
export function disabledReason(e: PushEnv): string | null {
  if (!e.keySet) return PUSH_COPY.notSetUp;
  if (e.ios && !e.standalone) return PUSH_COPY.iphone;
  if (!e.hasPushManager || !e.hasServiceWorker || e.permission === "unsupported") return PUSH_COPY.noBrowser;
  if (e.permission === "denied") return PUSH_COPY.blocked;
  return null;
}

export interface SubLike {
  endpoint: string;
  options?: { applicationServerKey?: ArrayBuffer | null };
  toJSON(): { keys?: { p256dh?: string; auth?: string } };
  unsubscribe(): Promise<boolean>;
}
export interface RegLike {
  pushManager: {
    getSubscription(): Promise<SubLike | null>;
    subscribe(o: { userVisibleOnly: true; applicationServerKey: Uint8Array<ArrayBuffer> }): Promise<SubLike>;
  };
}
export interface PushApi {
  permission(): NotificationPermission;
  requestPermission(): Promise<NotificationPermission>;
  /** The worker's registration, or null when there is none (it never waits for ever). */
  registration(): Promise<RegLike | null>;
  set(s: { endpoint: string; p256dh: string; auth: string }): Promise<{ ok: true; showCaller: boolean } | { ok: false }>;
  remove(endpoint: string): Promise<unknown>;
}

const b64u = (b: ArrayBuffer) => btoa(String.fromCharCode(...new Uint8Array(b))).replaceAll("+", "-").replaceAll("/", "_").replaceAll("=", "");
export const keyBytes = (key: string): Uint8Array<ArrayBuffer> => Uint8Array.from(atob(key.replaceAll("-", "+").replaceAll("_", "/")), (c) => c.charCodeAt(0));

/** `options` is missing on some browsers: then there is nothing to compare and the key is taken as matching. */
const sameKey = (s: SubLike, key: string) => !s.options?.applicationServerKey || b64u(s.options.applicationServerKey) === key;

async function register(api: PushApi, s: SubLike) {
  const keys = s.toJSON().keys;
  if (!keys?.p256dh || !keys.auth) return { ok: false } as const;
  return api.set({ endpoint: s.endpoint, p256dh: keys.p256dh, auth: keys.auth });
}

export type PushState = { on: boolean; showCaller: boolean; notice?: string };

/** The click on the switch (off to on). `requestPermission` is the first await. */
export async function turnOn(api: PushApi, key: string): Promise<PushState | "not_granted" | "failed"> {
  const permission = await api.requestPermission();
  if (permission !== "granted") return "not_granted";
  try {
    const reg = await api.registration();
    if (!reg) return "failed";
    let sub = await reg.pushManager.getSubscription();
    if (sub && !sameKey(sub, key)) {
      await sub.unsubscribe();
      sub = null;
    }
    sub ??= await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: keyBytes(key) });
    const r = await register(api, sub);
    if (!r.ok) {
      await sub.unsubscribe();
      return "failed";
    }
    return { on: true, showCaller: r.showCaller };
  } catch {
    return "failed";
  }
}

/** Page load: show the real state of this device, and drop a subscription made with another key. */
export async function syncOnLoad(api: PushApi, key: string): Promise<PushState> {
  const off: PushState = { on: false, showCaller: false };
  try {
    if (api.permission() !== "granted") return off;
    const sub = await (await api.registration())?.pushManager.getSubscription();
    if (!sub) return off;
    if (!sameKey(sub, key)) {
      await sub.unsubscribe();
      return { ...off, notice: PUSH_COPY.keyChanged };
    }
    // Quietly again: a business joined since is picked up, and the device's "show who called" switch comes back.
    const r = await register(api, sub);
    return r.ok ? { on: true, showCaller: r.showCaller } : off;
  } catch {
    return off;
  }
}

/** The click on the switch (on to off). */
export async function turnOff(api: PushApi): Promise<void> {
  const sub = await (await api.registration())?.pushManager.getSubscription();
  if (!sub) return;
  const endpoint = sub.endpoint;
  await sub.unsubscribe();
  await api.remove(endpoint);
}

/** This device's endpoint, for the "show who called" switch. */
export async function currentEndpoint(api: PushApi): Promise<string | null> {
  return (await (await api.registration())?.pushManager.getSubscription())?.endpoint ?? null;
}
