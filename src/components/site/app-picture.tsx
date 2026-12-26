// A drawing of the app: the Today screen beside one call's page, built from the app's own badges, button styles and words
// so it stays true to them. Example data. Read as one image (role="img"); nothing in it can be focused or pressed.
import { Bell, CreditCard, House, PhoneIncoming, Play, Settings, Users } from "lucide-react";
import { FollowUpBadge, DispositionBadge, UrgentBadge } from "@/components/calls/status-badges";
import { buttonVariants } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { NEED_REASON_LABEL } from "@/modules/calls/triage";
import { FIXED_LINES } from "@/modules/receptionist/fixed-lines";

const NAV = [[House, "Today"], [PhoneIncoming, "Calls"], [Users, "Customers"], [Settings, "Settings"], [CreditCard, "Billing"], [Bell, "Alerts"]] as const;
const CARDS = [
  { number: "(512) 555-0147", time: "Dec 22, 9:14 AM", reason: "urgent", summary: "Water is coming through the kitchen ceiling. Wants a call back right away." },
  { number: "(512) 555-0142", time: "Dec 22, 8:02 AM", reason: "callback", summary: "Roof leak at 123 Main Street. Wants a call back." },
] as const;
// What a real call says here: the greeting with the recording notice, and the fixed line for an urgent call. A server
// component, so fixed-lines (node:crypto) stays out of the browser.
const TURNS = [
  ["Receptionist", `Thanks for calling Demo Roofing Co. How can I help you today? ${FIXED_LINES.recording_notice.en}`],
  ["Caller", "Water is coming through my kitchen ceiling."],
  ["Receptionist", FIXED_LINES.safety_other.en],
];
const button = (variant: "default" | "outline" | "secondary" | "tinted") => buttonVariants({ variant, className: "min-h-9" });
const box = "flex flex-col gap-2 rounded-xl border border-border bg-card p-4 shadow-card";
const reasonLine = (urgent: boolean) => cn("flex items-center gap-1.5 text-sm font-medium", urgent ? "text-urgent" : "text-warning");
const dot = <span className="size-2 flex-none rounded-full bg-current" />;

export function AppPicture() {
  return (
    <figure data-reveal className="mt-10">
      <div
        role="img"
        aria-label="The oiee app with example data: the Today screen listing two callers who need you, beside one urgent call’s page with its summary, recording and transcript."
        className="overflow-hidden rounded-3xl bg-background shadow-xl ring-1 ring-border"
      >
        <div className="flex gap-1.5 border-b border-border bg-card px-4 py-3">
          {[0, 1, 2].map((i) => <span key={i} className="size-2.5 rounded-full bg-border" />)}
        </div>
        <div className="grid md:grid-cols-[18rem_minmax(0,1fr)] lg:grid-cols-[13rem_19rem_minmax(0,1fr)]">
          <div className="hidden flex-col gap-1 border-r border-border bg-secondary p-3 text-sm font-medium lg:flex">
            {/* eslint-disable-next-line @next/next/no-img-element -- static SVG, nothing to optimise */}
            <img src="/brand/oiee-logo.svg" alt="" width={84} height={28} className="mx-2 mt-1" />
            <span className="mx-2 mb-3 text-meta font-normal text-muted-foreground">Demo Roofing Co.</span>
            {NAV.map(([Icon, t], i) => (
              <span key={t} className={cn("flex items-center gap-2 rounded-lg px-2 py-2", i === 0 && "bg-card font-semibold")}><Icon className="size-4" />{t}</span>
            ))}
          </div>

          <div className="flex min-w-0 flex-col gap-3 p-4">
            <div>
              <p className="text-display">2 callers need you</p>
              <p className="text-meta text-muted-foreground">Updated 9:16 AM</p>
            </div>
            <p className="flex gap-1 self-start rounded-xl bg-card p-1 text-sm font-semibold text-muted-foreground ring-1 ring-border">
              <span className="rounded-lg bg-primary px-3 py-1.5 text-primary-foreground">Needs you 2</span><span className="px-3 py-1.5">Handled</span><span className="px-3 py-1.5">All</span>
            </p>
            {CARDS.map((c, i) => (
              <div key={c.number} className={cn(box, i === 0 && "border-primary bg-accent")}>
                <p className="flex flex-wrap items-baseline justify-between gap-x-2"><span className="tabular text-headline">{c.number}</span><span className="tabular text-meta text-muted-foreground">{c.time}</span></p>
                <p className={reasonLine(c.reason === "urgent")}>{dot}{NEED_REASON_LABEL[c.reason]}</p>
                <p className="line-clamp-2 text-sm text-muted-foreground">{c.summary}</p>
                <p className="flex justify-end gap-2"><span className={button("tinted")}>Call</span><span className={button("secondary")}>Done</span></p>
              </div>
            ))}
          </div>

          <div className="flex min-w-0 flex-col gap-4 border-t border-border p-4 md:border-l md:border-t-0">
            <div className="flex flex-col gap-2">
              <p className="tabular text-2xl font-semibold tracking-tight">(512) 555-0147</p>
              <p className="tabular -mt-2 text-sm text-muted-foreground">Dec 22, 9:14 AM · 1m 35s</p>
              <div className="flex flex-wrap gap-1.5"><UrgentBadge /><FollowUpBadge value="needs_action" /><DispositionBadge value="callback_requested" /></div>
              <p className={reasonLine(true)}>{dot}Why it is here: {NEED_REASON_LABEL.urgent}</p>
              <p className="flex flex-wrap gap-2"><span className={button("default")}>Call back</span><span className={button("outline")}>Mark done</span><span className={button("outline")}>Report a problem with this call</span></p>
            </div>
            <div className={box}>
              <b>Summary</b>
              <p className="text-sm">{CARDS[0].summary}</p>
            </div>
            <div className={box}>
              <b>Recording</b>
              <p className="flex items-center gap-3 rounded-full bg-secondary px-3 py-2 text-xs text-muted-foreground">
                <Play className="size-4 fill-current text-foreground" />
                <span className="h-1 flex-1 rounded-full bg-border"><span className="block h-full w-1/4 rounded-full bg-primary" /></span>
                <span className="tabular">0:24 / 1:35</span>
              </p>
            </div>
            <div className={box}>
              <b>Transcript</b>
              {TURNS.map(([who, what]) => (
                <p key={what} className="grid grid-cols-[5.75rem_minmax(0,1fr)] gap-2 text-sm"><span className={cn("font-semibold", who === "Receptionist" && "text-primary")}>{who}</span><span>{what}</span></p>
              ))}
            </div>
          </div>
        </div>
      </div>
      <figcaption className="mt-3 text-center text-sm text-muted-foreground">Example data</figcaption>
    </figure>
  );
}
