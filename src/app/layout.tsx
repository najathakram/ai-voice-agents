import type { Metadata, Viewport } from "next";
import { PwaClient } from "@/components/pwa/pwa-client";
import "./globals.css";

export const metadata: Metadata = {
  title: { default: "oiee", template: "%s | oiee" },
  description: "On it, every inquiry.",
  icons: {
    icon: { url: "/icons/favicon.svg", type: "image/svg+xml" },
    apple: "/icons/apple-touch-icon.png",
  },
  appleWebApp: { capable: true, title: "oiee", statusBarStyle: "default" },
  robots: { index: false, follow: false },
};

export const viewport: Viewport = {
  themeColor: "#f6f5f1",
  width: "device-width",
  initialScale: 1,
  viewportFit: "cover",
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en">
      <body className="min-h-svh font-sans">
        <PwaClient register={process.env.NODE_ENV === "production"} />
        {children}
      </body>
    </html>
  );
}
