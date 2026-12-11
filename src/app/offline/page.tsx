import type { Metadata } from "next";
import Link from "next/link";

export const metadata: Metadata = { title: "Offline" };

/** Static and session-free: the service worker serves this page when the network is gone. */
export default function OfflinePage() {
  return (
    <main style={{ maxWidth: "28rem", margin: "0 auto", padding: "3rem 1.5rem", fontFamily: "system-ui, sans-serif", lineHeight: 1.5 }}>
      <h1 style={{ fontSize: "1.5rem", margin: "0 0 0.75rem" }}>You are offline</h1>
      <p style={{ margin: "0 0 1.5rem" }}>
        Calls, visits and customers need an internet connection. Nothing from your account is saved on this device.
      </p>
      {/* Renders a plain anchor: it works without script. */}
      <Link
        href="/"
        style={{ display: "inline-block", minHeight: "2.75rem", lineHeight: "2.75rem", padding: "0 1.25rem", background: "#3155c8", color: "#fff", borderRadius: "0.5rem", textDecoration: "none", fontWeight: 600 }}
      >
        Try again
      </Link>
    </main>
  );
}
