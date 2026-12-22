import { ContactBlock, btnNavy, btnPrimary } from "@/components/site/site-chrome";
import { CTA } from "@/lib/site";

const steps = [
  "The call goes to oiee.",
  "It answers in your business’s name.",
  "It answers from the information you approved.",
  "It takes the details.",
  "It books the visit into your Google Calendar.",
  "It puts the call in the oiee app and alerts you if it’s urgent.",
];
const setup = [
  ["Your business", "Add your business details, your opening hours and the services your customers ask about. Your receptionist uses them to answer calls."],
  ["What callers hear", "Add the questions your customers ask and the answers you want callers to hear. Only what you publish is spoken on calls."],
  ["Your calendar", "Connect your Google Calendar. Visits your receptionist books go into it."],
  ["Your oiee number", "oiee gives your business its own phone number. Calls your team can’t answer forward to it, and your receptionist picks up. We connect your number after you go live, usually within a few business days of payment."],
  ["Go live", "When you’re ready, pay $898. That’s the $599 one-time setup and your first $299 month with 1,000 minutes."],
];
const rules = [
  "It quotes only prices you approved.",
  "It doesn’t pretend to be a person.",
  "It transfers urgent calls only to the number you set.",
  "It doesn’t give repair, medical, legal, or financial advice. Gas, carbon monoxide, and danger calls get a fixed safety message.",
];
const faq = [
  ["What does it cost?", "No payment until you go live. Then $599 one-time setup and $299 a month with 1,000 minutes. There are no per-call fees."],
  ["Does it book visits in my calendar?", "Yes, into your Google Calendar. A visit counts as booked only after the calendar saves it."],
  ["How do I pay?", "You pay through Stripe at the Go live step. There is nothing to pay before that."],
  ["What if it doesn’t know the answer?", "When it can’t find an approved answer, it says so and offers a callback."],
  ["What about emergencies?", "It transfers urgent calls only to the number you set."],
  ["Do I keep my number?", "Yes. You answer as usual. Your carrier forwards only the calls you miss or are busy for."],
  ["Can I get a refund or cancel?", "The setup fee is refunded in full if we do not answer a real customer call for you within 14 days of payment, and a person reviews each case. If we already answered a real customer call before you paid, the refund does not apply. How cancelling works is in the Terms."],
];
const href = CTA.href.startsWith("#") ? `/${CTA.href}` : CTA.href;
const h2 = "text-3xl font-bold tracking-tight sm:text-4xl";
const card = "rounded-3xl bg-card p-6 ring-1 ring-border";

export default function SiteHome() {
  return (
    <>
      <section aria-labelledby="h1" className="mx-auto grid max-w-6xl gap-10 px-5 pb-20 pt-8 md:grid-cols-[1.1fr_.9fr] md:items-center">
        <div className="flex flex-col gap-6">
          <span className="self-start rounded-full bg-card px-3 py-1 text-sm font-semibold text-[#1646B4] ring-1 ring-border">Virtual receptionist</span>
          <h1 id="h1" className="max-w-[15ch] text-5xl font-bold leading-[1.03] tracking-[-0.04em] sm:text-6xl">oiee answers the calls you can’t pick up</h1>
          <p className="max-w-prose text-lg text-[#26305A]">It takes the details, books the visit into your Google Calendar, and alerts you about urgent calls. Every call is in the oiee app. You approve what it says before it goes live.</p>
          <p className="max-w-prose text-base text-[#26305A]">oiee is for contractors, plumbers, roofers, builders, and any business whose customers call. That includes clinics, salons, law and accounting offices, property managers, and repair shops.</p>
          <div className="flex flex-col gap-3 sm:flex-row"><a href={href} className={btnPrimary}>{CTA.label}</a></div>
          <p className="text-sm text-[#26305A]">No payment until you go live. Then $599 one-time setup and $299 a month with 1,000 minutes.</p>
        </div>
        <div className={`${card} flex flex-col gap-3`} role="group" aria-label="A sample call: oiee answers and books the visit">
          <p className="text-sm font-semibold text-muted-foreground">Sample call, Demo Roofing Co. (a made-up business)</p>
          <p className="max-w-[88%] self-start rounded-2xl rounded-bl bg-accent px-3 py-2">Thanks for calling Demo Roofing Co. How can I help you today?</p>
          <p className="max-w-[88%] self-end rounded-2xl rounded-br bg-white px-3 py-2 ring-1 ring-border">My roof is leaking. Can someone come this week?</p>
          <p className="max-w-[88%] self-start rounded-2xl rounded-bl bg-accent px-3 py-2">Thursday at 9:00 am is open. What’s the address?</p>
          <div className="mt-2 flex items-center justify-between rounded-2xl bg-secondary p-3"><span><b className="block">9:00 am, roof leak</b><span className="text-sm text-muted-foreground">123 Main Street, on your Google Calendar</span></span><span className="rounded-full bg-accent px-3 py-1 text-sm font-bold text-[#1646B4]">Booked</span></div>
        </div>
      </section>

      <section id="how" aria-labelledby="how-h" className="bg-secondary py-20">
        <div className="mx-auto max-w-6xl px-5">
          <h2 id="how-h" className={h2}>What oiee does on a call</h2>
          <ol className="mt-8 grid gap-3 md:grid-cols-2">
            {steps.map((s, i) => (
              <li key={s} className="flex items-start gap-4 rounded-2xl bg-card p-4 ring-1 ring-border"><span aria-hidden className="grid size-8 flex-none place-items-center rounded-full bg-accent text-sm font-bold text-[#1646B4]">{i + 1}</span><span className="text-lg">{s}</span></li>
            ))}
          </ol>
          <p className="mt-6 max-w-prose text-muted-foreground">Every call is in the oiee app, on web and phone. The Today screen shows the callers who need you. Each call has its summary and transcript, and a recording where recording is on. If a caller asks us not to keep the recording, we don’t keep the summary or transcript either. oiee alerts you about urgent calls. A visit counts as booked only after your calendar saves it.</p>
        </div>
      </section>

      <section id="setup" aria-labelledby="setup-h" className="mx-auto max-w-6xl px-5 py-20">
        <h2 id="setup-h" className={h2}>Set up oiee in five steps</h2>
        <p className="mt-3 text-lg text-muted-foreground">You pay nothing until you go live.</p>
        <ol className={`${card} mt-8 divide-y divide-border`}>
          {setup.map(([t, d], i) => (
            <li key={t} className="flex items-start gap-4 py-4 first:pt-0 last:pb-0"><span aria-hidden className="grid size-8 flex-none place-items-center rounded-full bg-accent text-sm font-bold text-[#1646B4]">{i + 1}</span><span><b className="block text-lg">{t}</b><span className="text-muted-foreground">{d}</span></span></li>
          ))}
        </ol>
      </section>

      <section aria-labelledby="rules-h" className="bg-secondary py-20">
        <div className="mx-auto max-w-6xl px-5">
          <h2 id="rules-h" className={h2}>The rules oiee follows</h2>
          <ul className="mt-8 grid gap-3 md:grid-cols-2">{rules.map((r) => <li key={r} className="rounded-2xl bg-card p-4 text-lg ring-1 ring-border">{r}</li>)}</ul>
          <p className="mt-6 max-w-prose text-muted-foreground">Nothing goes live until you approve it. A changed price stays a draft until you approve it.</p>
        </div>
      </section>

      <section id="price" aria-labelledby="price-h" className="mx-auto max-w-3xl px-5 py-20">
        <h2 id="price-h" className={`${h2} text-center`}>What oiee costs</h2>
        <div className={`${card} mt-8 flex flex-col gap-5 p-8`}>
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
        <div className={`${card} mt-8 divide-y divide-border py-2`}>
          {faq.map(([q, a]) => (
            <details key={q} className="py-3"><summary className="flex min-h-11 cursor-pointer items-center text-lg font-bold">{q}</summary><p className="mt-2 text-muted-foreground">{a}</p></details>
          ))}
        </div>
        <div className="mt-6 flex flex-wrap gap-3"><a href={href} className={btnNavy}>{CTA.label}</a></div>
      </section>
      <ContactBlock />
    </>
  );
}
