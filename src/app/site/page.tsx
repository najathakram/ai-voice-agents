import { AppPicture } from "@/components/site/app-picture";
import { HeroPhone, PickupMark, RULE_MARKS, SCENES, SETUP_ART } from "@/components/site/pictures";
import { ContactBlock, btnNavy, btnPrimary } from "@/components/site/site-chrome";
import { SiteMotion } from "@/components/site/site-motion";
import styles from "@/components/site/site-motion.module.css";
import { CTA } from "@/lib/site";

const steps = [
  "The call goes to oiee.",
  "It answers in your business’s name.",
  "It answers from the information you approved.",
  "It takes the details.",
  "It saves a callback for your team.",
  "It puts the call in the oiee app and alerts you if it’s urgent.",
];
const setup = [
  ["Your business", "Add your business details, your opening hours and the services your customers ask about. Your receptionist uses them to answer calls."],
  ["What callers hear", "Add the questions your customers ask and the answers you want callers to hear. Only what you publish is spoken on calls."],
  ["Your calendar", "Connect your Google Calendar. Booking visits on calls is being tested now."],
  ["Your oiee number", "oiee gives your business its own phone number. Calls your team can’t answer forward to it, and your receptionist picks up. We connect your number after you go live, usually within a few business days of payment."],
  ["Go live", "When you’re ready, pay $898. That’s the $599 one-time setup and your first $299 month with 1,000 minutes."],
];
const rules = [
  "It quotes only prices you approved.",
  "It doesn’t pretend to be a person.",
  "It never connects a caller to a number you didn’t set.",
  "It doesn’t give repair, medical, legal, or financial advice. Gas, carbon monoxide, and danger calls get a fixed safety message.",
];
const faq = [
  ["What does it cost?", "No payment until you go live. Then $599 one-time setup and $299 a month with 1,000 minutes. There are no per-call fees."],
  ["Does it book visits in my calendar?", "Not yet. Booking visits into your Google Calendar is being tested now. Until it’s ready, oiee takes the details and your team calls back."],
  ["How do I pay?", "You pay through Stripe at the Go live step. There is nothing to pay before that."],
  ["What if it doesn’t know the answer?", "When it can’t find an approved answer, it says so and offers a callback."],
  ["What about emergencies?", "Gas, carbon monoxide, and danger calls get a fixed safety message first, and oiee alerts you."],
  ["Do I keep my number?", "Yes. You answer as usual. Your carrier forwards only the calls you miss or are busy for."],
  ["Can I get a refund or cancel?", "The setup fee is refunded in full if we do not answer a real customer call for you within 14 days of payment, and a person reviews each case. If we already answered a real customer call before you paid, the refund does not apply. How cancelling works is in the Terms."],
];
const href = CTA.href.startsWith("#") ? `/${CTA.href}` : CTA.href;
const h2 = "text-3xl font-bold tracking-tight sm:text-4xl";
const card = "rounded-3xl bg-card p-6 ring-1 ring-border";

export default function SiteHome() {
  return (
    <SiteMotion>
      <section aria-labelledby="h1" className="mx-auto grid max-w-6xl gap-10 px-5 pb-20 pt-8 md:grid-cols-[1.1fr_.9fr] md:items-center">
        <div className="flex flex-col gap-6">
          <span className="self-start rounded-full bg-card px-3 py-1 text-sm font-semibold text-[#1646B4] ring-1 ring-border">Virtual receptionist</span>
          <h1 id="h1" className="max-w-[15ch] text-5xl font-bold leading-[1.03] tracking-[-0.04em] sm:text-6xl">oiee answers the calls you can’t pick up</h1>
          <p className="max-w-prose text-lg text-[#26305A]">It takes the details, saves a callback for your team, and alerts you about urgent calls. Every call is in the oiee app. You approve what it says before it goes live.</p>
          <p className="max-w-prose text-base text-[#26305A]">oiee is for contractors, plumbers, roofers, builders, and any business whose customers call. That includes clinics, salons, law and accounting offices, property managers, and repair shops.</p>
          <div className="flex flex-col gap-3 sm:flex-row"><a href={href} className={btnPrimary}>{CTA.label}</a></div>
          <p className="text-sm text-[#26305A]">No payment until you go live. Then $599 one-time setup and $299 a month with 1,000 minutes.</p>
        </div>
        <div data-hero role="group" aria-label="A sample call: oiee answers and takes a message" className={`${styles.hero} flex min-w-0 flex-col`}>
          <div className={`${card} flex flex-col gap-3 pb-8 md:mr-6`}>
            <div className="flex items-center gap-3"><PickupMark className="size-10 flex-none" /><p className="text-sm font-semibold text-muted-foreground">Sample call, Demo Roofing Co. (a made-up business)</p></div>
            <p data-line className="max-w-[88%] self-start rounded-2xl rounded-bl bg-accent px-3 py-2">Thanks for calling Demo Roofing Co. How can I help you today?</p>
            <p data-line className="max-w-[88%] self-end rounded-2xl rounded-br bg-white px-3 py-2 ring-1 ring-border">My roof is leaking. Can someone call me back?</p>
            <p data-line className="max-w-[88%] self-start rounded-2xl rounded-bl bg-accent px-3 py-2">Sorry to hear that. What’s the address?</p>
          </div>
          <div className="relative -mt-4"><HeroPhone /></div>
        </div>
      </section>

      <section id="how" aria-labelledby="how-h" className="bg-secondary py-20">
        <div className="mx-auto max-w-6xl px-5">
          <div data-track className={styles.track}>
            <div data-pin>
              <h2 id="how-h" className={h2}>What oiee does on a call</h2>
              <ol className={`${styles.steps} mt-8 grid gap-4 sm:grid-cols-2 lg:grid-cols-3`}>
                {steps.map((s, i) => (
                  <li key={s} data-step data-reveal data-active={i === 0 ? "" : undefined} className={`${styles.step} flex flex-col gap-4 rounded-2xl bg-card p-4 ring-1 ring-border`}>
                    <span className="flex items-start gap-4"><span aria-hidden className="grid size-8 flex-none place-items-center rounded-full bg-accent text-sm font-bold text-[#1646B4]">{i + 1}</span><span className="text-lg">{s}</span></span>
                    <div data-scene aria-hidden className={`${styles.scene} mt-auto grid h-44 place-items-center rounded-xl bg-secondary px-4`}><div className="flex w-full max-w-[17rem] justify-center">{SCENES[i]}</div></div>
                  </li>
                ))}
              </ol>
            </div>
          </div>
          <p className="mt-6 max-w-prose text-muted-foreground">Every call is in the oiee app, on web and phone. The Today screen shows the callers who need you. Each call has its summary and transcript, and a recording where recording is on. If a caller asks us not to keep the recording, we don’t keep the summary or transcript either. oiee alerts you about urgent calls.</p>
          <AppPicture />
        </div>
      </section>

      <section id="setup" aria-labelledby="setup-h" className="mx-auto max-w-6xl px-5 py-20">
        <h2 id="setup-h" className={h2}>Set up oiee in five steps</h2>
        <p className="mt-3 text-lg text-muted-foreground">You pay nothing until you go live.</p>
        <ol data-reveal className={`${card} mt-8 divide-y divide-border`}>
          {setup.map(([t, d], i) => (
            <li key={t} className="flex items-start gap-4 py-5 first:pt-0 last:pb-0 sm:items-center sm:gap-6">
              <span aria-hidden className="relative grid h-14 w-16 flex-none place-items-center rounded-2xl bg-secondary p-2 sm:h-20 sm:w-28 sm:p-3"><span className="w-full max-w-20">{SETUP_ART[i]}</span><span className="absolute -left-2 -top-2 grid size-7 place-items-center rounded-full bg-accent text-sm font-bold text-[#1646B4] ring-2 ring-card">{i + 1}</span></span>
              <span><b className="block text-lg">{t}</b><span className="text-muted-foreground">{d}</span></span>
            </li>
          ))}
        </ol>
      </section>

      <section aria-labelledby="rules-h" className="bg-secondary py-20">
        <div className="mx-auto max-w-6xl px-5">
          <h2 id="rules-h" className={h2}>The rules oiee follows</h2>
          <ul data-reveal className="mt-8 grid gap-3 md:grid-cols-2">{rules.map((r, i) => <li key={r} className="flex items-center gap-4 rounded-2xl bg-card p-4 text-lg ring-1 ring-border">{RULE_MARKS[i]}<span>{r}</span></li>)}</ul>
          <p className="mt-6 max-w-prose text-muted-foreground">Nothing goes live until you approve it. A changed price stays a draft until you approve it.</p>
        </div>
      </section>

      <section id="price" aria-labelledby="price-h" className="mx-auto max-w-3xl px-5 py-20">
        <h2 id="price-h" className={`${h2} text-center`}>What oiee costs</h2>
        <div data-reveal className={`${card} mt-8 flex flex-col gap-5 p-8`}>
          <p className="flex flex-wrap items-baseline gap-x-6 gap-y-2"><span><span className="text-6xl font-extrabold tracking-tight">$299</span> <span className="text-xl text-muted-foreground">a month</span></span><span><span className="text-3xl font-bold">plus $599</span> <span className="text-xl text-muted-foreground">one-time setup</span></span></p>
          <ul className="grid gap-3 text-lg [&>li]:border-t [&>li]:border-border [&>li]:pt-3">
            <li>No payment until you go live. Each month includes 1,000 minutes.</li>
            <li>We don’t charge for extra minutes today.</li>
            <li>There are no per-call fees, and you keep your phone number.</li>
            <li>Setup fee refund: refunded in full if we do not answer a real customer call for you within 14 days of payment. A person reviews each case. If we already answered a real customer call before you paid, the refund does not apply.</li>
            <li>You pay by card through Stripe. We never see your card number.</li>
          </ul>
          <div className="flex flex-wrap gap-3"><a href={href} className={btnPrimary}>{CTA.label}</a></div>
        </div>
      </section>

      <section id="questions" aria-labelledby="q-h" className="mx-auto max-w-3xl px-5 pb-20">
        <h2 id="q-h" className={h2}>Questions owners ask</h2>
        <div data-reveal className={`${card} mt-8 divide-y divide-border py-2`}>
          {faq.map(([q, a]) => (
            <details key={q} className="py-3"><summary className="flex min-h-11 cursor-pointer items-center text-lg font-bold">{q}</summary><p className="mt-2 text-muted-foreground">{a}</p></details>
          ))}
        </div>
        {/* The contact box is right below, so only a sign-up button has somewhere to go. */}
        {CTA.href.startsWith("#") ? null : <div className="mt-6 flex flex-wrap gap-3"><a href={href} className={btnNavy}>{CTA.label}</a></div>}
      </section>
      <div data-reveal><ContactBlock /></div>
    </SiteMotion>
  );
}
