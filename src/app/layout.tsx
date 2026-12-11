import type { Metadata, Viewport } from "next";
import { Inter } from "next/font/google";
import { PwaClient } from "@/components/pwa/pwa-client";
import "./globals.css";

const inter = Inter({ subsets: ["latin"], variable: "--font-inter", display: "swap" });

export const metadata: Metadata = {
  title: { default: "oiee", template: "%s | oiee" },
  description: "On it, every inquiry.",
  icons: { apple: "/icons/apple-touch-icon.png" },
  appleWebApp: { capable: true, title: "oiee", statusBarStyle: "default" },
  robots: { index: false, follow: false },
};

export const viewport: Viewport = {
  themeColor: "#f7f8fa",
  width: "device-width",
  initialScale: 1,
  viewportFit: "cover",
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en" className={inter.variable}>
      <body className="min-h-svh font-sans">
        <PwaClient register={process.env.NODE_ENV === "production"} />
        {children}
      </body>
    </html>
  );
}
