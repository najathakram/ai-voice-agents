import { ios, standalone } from "@/components/pwa/install-app";
import { removePushSubscription, setPushSubscription } from "@/modules/notifications/actions";
import type { PushApi, PushEnv, RegLike } from "./push-client";

/** The real browser and the real actions, for push-client.ts. Client only. */
export function readPushEnv(keySet: boolean): PushEnv {
  return {
    keySet,
    ios: ios(),
    standalone: standalone(),
    hasPushManager: "PushManager" in window,
    hasServiceWorker: "serviceWorker" in navigator,
    permission: "Notification" in window ? Notification.permission : "unsupported",
  };
}

/** The worker is registered by the app shell; wait for it a few seconds, never for ever. */
export async function registration(): Promise<RegLike | null> {
  if (!("serviceWorker" in navigator)) return null;
  const timeout = new Promise<null>((resolve) => setTimeout(() => resolve(null), 3000));
  return (await Promise.race([navigator.serviceWorker.ready, timeout])) as RegLike | null;
}

/** `tenantId` is the page's business stamp; every write sends it (Q76). */
export const browserApi = (tenantId: string): PushApi => ({
  permission: () => Notification.permission,
  requestPermission: () => Notification.requestPermission(),
  registration,
  set: async (s) => {
    const r = await setPushSubscription({ ...s, tenantId });
    return r.ok ? { ok: true, showCaller: r.showCaller } : { ok: false };
  },
  remove: (endpoint) => removePushSubscription({ tenantId, endpoint }),
});
