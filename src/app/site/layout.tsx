import type { Metadata } from "next";
import { SiteFooter, SiteHeader } from "@/components/site/site-chrome";

export const metadata: Metadata = {
  title: { absolute: "oiee: a virtual receptionist for the calls you can't pick up" },
  description: "oiee answers your business phone when you can't, takes the details, books the visit into your Google Calendar and tells you about urgent calls. $299 a month.",
  robots: { index: true, follow: true },
};

export default function SiteLayout({ children }: { children: React.ReactNode }) {
  return (
    <div className="bg-[linear-gradient(180deg,#CADDF9,#F7FAFF_520px)]">
      <SiteHeader />
      <main>{children}</main>
      <SiteFooter />
    </div>
  );
}
