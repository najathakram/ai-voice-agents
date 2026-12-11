export type InstallPromptEvent = Event & {
  prompt: () => Promise<void>;
  userChoice: Promise<{ outcome: "accepted" | "dismissed" }>;
};

type Target = Pick<EventTarget, "addEventListener">;

/**
 * Holds the browser's install event outside any component. Chrome fires it once, early, often before the
 * sidebar sheet has ever been opened, so the listener lives in the root layout (PwaClient) and the menu item reads from here.
 * An event can prompt only once: after any answer it is cleared, and the item returns only with a new event.
 */
export function createInstallStore() {
  let event: InstallPromptEvent | null = null;
  let installed = false;
  let started = false;
  const listeners = new Set<() => void>();
  const emit = () => listeners.forEach((l) => l());

  return {
    start(target: Target) {
      if (started) return;
      started = true;
      target.addEventListener("beforeinstallprompt", (e) => {
        e.preventDefault();
        if (installed) return;
        event = e as InstallPromptEvent;
        emit();
      });
      target.addEventListener("appinstalled", () => {
        installed = true;
        event = null;
        emit();
      });
    },
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
    getEvent: () => event,
    isInstalled: () => installed,
    clear() {
      if (event === null) return;
      event = null;
      emit();
    },
  };
}

export const installStore = createInstallStore();
if (typeof window !== "undefined") installStore.start(window);
