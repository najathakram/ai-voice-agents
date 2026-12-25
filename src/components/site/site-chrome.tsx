import Image from "next/image";
import Link from "next/link";
import { CONTACT_EMAIL, CTA, SIGN_IN_URL } from "@/lib/site";

const btn = "inline-flex min-h-11 items-center justify-center rounded-xl px-5 text-base font-bold no-underline";
export const btnPrimary = `${btn} bg-primary text-primary-foreground hover:bg-[#174BBB]`;
export const btnNavy = `${btn} bg-[#0B1437] text-white hover:bg-[#18245A]`;

export function Logo() {
  return (
    <Link href="/" aria-label="oiee, home" className="inline-flex min-h-11 items-center">
      <Image src="/brand/oiee-logo.svg" alt="oiee" width={112} height={32} priority />
    </Link>
  );
}

export function SiteHeader() {
  return (
    <header className="mx-auto flex min-h-20 max-w-6xl items-center gap-6 px-5">
      <Logo />
      <nav aria-label="Main" className="ml-auto hidden items-center gap-6 md:flex">
        {[["#how", "How it works"], ["#setup", "Setup"], ["#price", "Price"], ["#questions", "Questions"]].map(([h, t]) => (
          <a key={h} href={`/${h}`} className="py-2 text-base font-medium text-muted-foreground hover:text-foreground">{t}</a>
        ))}
      </nav>
      <div className="ml-auto flex items-center gap-4 md:ml-0">
        <a href={SIGN_IN_URL} className="inline-flex min-h-11 items-center text-base font-medium text-muted-foreground hover:text-foreground">Sign in</a>
        <a href={CTA.href.startsWith("#") ? `/${CTA.href}` : CTA.href} className={btnNavy}>{CTA.label}</a>
      </div>
    </header>
  );
}

export function ContactBlock() {
  return (
    <section id="contact" aria-labelledby="contact-h" className="mx-auto max-w-6xl px-5 py-16">
      <div className="rounded-3xl bg-card p-8 ring-1 ring-border">
        <h2 id="contact-h" className="text-3xl font-bold tracking-tight">Talk to us</h2>
        <p className="mt-3 max-w-prose text-muted-foreground">Questions about oiee, your price, a refund or cancelling? Write to us. A person replies within one business day, Monday to Friday, except public holidays.</p>
        <p className="mt-4 text-lg font-semibold">
          {CONTACT_EMAIL ? <a href={`mailto:${CONTACT_EMAIL}`}>{CONTACT_EMAIL}</a> : <span className="rounded bg-[#FBF0D9] px-2 py-1 text-[#8A5300]">[CONTACT EMAIL: owner to confirm before this page goes live]</span>}
        </p>
      </div>
    </section>
  );
}

export function SiteFooter() {
  return (
    <footer className="border-t border-border">
      <div className="mx-auto flex max-w-6xl flex-wrap items-center gap-x-6 gap-y-2 px-5 py-6 text-base text-muted-foreground">
        <Logo />
        <span>The screens on this page show sample data.</span>
        <span className="ml-auto flex flex-wrap gap-x-6">
          <a href={SIGN_IN_URL} className="inline-flex min-h-11 items-center">Sign in</a>
          <Link href="/privacy" className="inline-flex min-h-11 items-center">Privacy Policy</Link>
          <Link href="/terms" className="inline-flex min-h-11 items-center">Terms</Link>
          <Link href="/#contact" className="inline-flex min-h-11 items-center">Contact</Link>
        </span>
      </div>
    </footer>
  );
}
