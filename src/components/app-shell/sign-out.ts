/**
 * The one sign-out sequence (sidebar button, phone More sheet, "no access" page). The push subscription of this device is
 * dropped first, but it can never hold sign-out up: a rejection is ignored and a hang is cut at 2 seconds. A rejected
 * sign-out still leaves the page, so the person is never stranded on a screen that no longer works. No server delete:
 * the push service answers 404 or 410 for the dead endpoint and the worker removes the row (a 410 is documented by
 * Apple but not guaranteed, so a row can outlive the device for a while).
 */
export async function signOutAndLeave(d: { unsubscribe: () => Promise<unknown>; signOut: () => Promise<unknown>; leave: () => void }): Promise<void> {
  try {
    await Promise.race([d.unsubscribe(), new Promise((resolve) => setTimeout(resolve, 2000))]);
  } catch {
    // no worker, no subscription: nothing to drop
  }
  try {
    await d.signOut();
  } catch {
    // leave anyway
  }
  d.leave();
}

/** Drops this browser's push subscription, if any. Never throws for "none". */
export async function unsubscribeThisDevice(): Promise<void> {
  if (!("serviceWorker" in navigator)) return;
  const reg = await navigator.serviceWorker.getRegistration();
  await (await reg?.pushManager.getSubscription())?.unsubscribe();
}
