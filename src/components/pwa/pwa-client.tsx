"use client";

import { useEffect } from "react";
import { installStore } from "./install-store";

/** `register` comes from the server layout (production builds only); a client module never reads process.env. */
export function PwaClient({ register: shouldRegister }: { register: boolean }) {
  // The install event can fire before any menu is open; the store keeps it for the menu item.
  useEffect(() => {
    installStore.start(window);
  }, []);

  useEffect(() => {
    if (!shouldRegister || !("serviceWorker" in navigator)) return;
    const register = () => {
      navigator.serviceWorker.register("/sw.js", { scope: "/", updateViaCache: "none" }).catch(() => {});
    };
    if (document.readyState === "complete") register();
    else window.addEventListener("load", register, { once: true });
    return () => window.removeEventListener("load", register);
  }, [shouldRegister]);

  return null;
}
