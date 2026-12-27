// The home page's drawn pictures. Markup and inline SVG only, example data only, and only what works today (no booking,
// transfer or texts). Numbers are from the 555-01xx range kept for fiction.
import { Bell, Ellipsis, House, PhoneIncoming, Users } from "lucide-react";
import { buttonVariants } from "@/components/ui/button";
import { NEED_REASON_LABEL } from "@/modules/calls/triage";

/** The Pickup mark (docs/27). `data-arc` is the lifted piece the hero animates. */
export function PickupMark({ className }: { className: string }) {
  return (
    <svg viewBox="8 6 50 50" aria-hidden="true" fill="none" strokeWidth="10" className={className}>
      <path d="M47 34A17 17 0 1 1 30 17" stroke="#0A1230" />
      <path data-arc d="M36 11A17 17 0 0 1 53 28" className="stroke-primary" />
    </svg>
  );
}

const panel = "rounded-2xl bg-card p-3 text-left shadow-card ring-1 ring-border";
const pill = "rounded-full px-2.5 py-0.5 text-xs font-bold whitespace-nowrap";
const fakeButton = (variant: "tinted" | "secondary") => buttonVariants({ variant, className: "min-h-9" });

function Dot({ tone, children }: { tone: string; children: React.ReactNode }) {
  return (
    <span className={`flex items-center gap-1.5 text-sm font-medium ${tone}`}>
      <span className="size-2 flex-none rounded-full bg-current" />
      {children}
    </span>
  );
}

/** The hero's phone: the Today screen with the sample call's callback on it. Only the callback card is read aloud. */
export function HeroPhone() {
  const tabs = [["Needs you 1", "bg-primary text-primary-foreground"], ["Handled", ""], ["All", ""]];
  const nav = [[House, "Today"], [PhoneIncoming, "Calls"], [Users, "Customers"], [Bell, "Alerts"], [Ellipsis, "More"]] as const;
  return (
    <div className="mx-auto w-[18.5rem] max-w-full overflow-hidden rounded-[2.5rem] border-8 border-[#0B1437] bg-background shadow-xl md:mr-0">
      <div aria-hidden className="flex flex-col gap-3 px-3 pt-2">
        <span className="mx-auto h-5 w-24 rounded-full bg-[#0B1437]" />
        <p className="border-b border-border pb-2 text-center text-sm font-semibold">Demo Roofing Co.</p>
        <p data-head className="text-xl font-bold tracking-tight">1 caller needs you</p>
        <p data-head className="flex gap-1 self-start rounded-xl bg-card p-1 text-xs font-semibold text-muted-foreground ring-1 ring-border">
          {tabs.map(([t, c]) => <span key={t} className={`rounded-lg px-2.5 py-1.5 ${c}`}>{t}</span>)}
        </p>
      </div>
      <div className="p-3">
        <div data-land className={`${panel} flex flex-col gap-2`}>
          <div className="flex items-center justify-between gap-2"><b className="tabular">(512) 555-0142</b><span className={`${pill} bg-accent text-[#1646B4]`}>Callback</span></div>
          <p className="text-sm text-muted-foreground"><b className="block text-foreground">Roof leak</b>123 Main Street, on your Today screen</p>
          <span aria-hidden className="flex justify-end gap-2"><span className={fakeButton("tinted")}>Call</span><span className={fakeButton("secondary")}>Done</span></span>
        </div>
      </div>
      <div aria-hidden className="grid grid-cols-5 border-t border-border bg-card py-2 text-[0.6875rem] font-medium text-muted-foreground">
        {nav.map(([Icon, t], i) => (
          <span key={t} className={`flex flex-col items-center gap-1 ${i === 0 ? "text-primary" : ""}`}><Icon className="size-5" />{t}</span>
        ))}
      </div>
    </div>
  );
}

const fields = [["Problem", "Roof leak"], ["Address", "123 Main Street"], ["Call back on", "(512) 555-0142"]];

/** One picture per step of "What oiee does on a call", in the same order. */
export const SCENES: React.ReactNode[] = [
  <div key="forward" className="flex w-full items-center justify-between gap-2 text-center text-sm">
    <span className={`${panel} flex flex-col items-center gap-1 text-center`}><PhoneIncoming className="size-7 text-[#0B1437]" /><b>Your number</b><span className="text-xs text-muted-foreground">Missed or busy</span></span>
    <svg viewBox="0 0 48 12" className="w-12 flex-1 text-primary" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round"><path d="M2 6H42" strokeDasharray="3 6" /><path d="M39 2l6 4-6 4" /></svg>
    <span className={`${panel} flex flex-col items-center gap-1 px-5 text-center`}><PickupMark className="size-7" /><b>oiee</b><span className="text-xs text-muted-foreground">Picks up</span></span>
  </div>,
  <div key="name" className="flex w-full items-end gap-2">
    <span className="grid size-11 flex-none place-items-center rounded-full bg-card ring-1 ring-border"><PickupMark className="size-6" /></span>
    <span className="rounded-2xl rounded-bl bg-accent px-3 py-2">Thanks for calling Demo Roofing Co.</span>
  </div>,
  <div key="approved" className={`${panel} flex w-full flex-col gap-2 text-sm`}>
    <b>What callers hear</b>
    <span className="flex justify-between gap-2 border-t border-border pt-2">Opening hours<Dot tone="text-success">Approved</Dot></span>
    <span className="flex justify-between gap-2 border-t border-border pt-2">Services<Dot tone="text-success">Approved</Dot></span>
    <span className="flex justify-between gap-2 border-t border-border pt-2">New price<Dot tone="text-warning">Draft, not spoken</Dot></span>
  </div>,
  <div key="details" className={`${panel} flex w-full flex-col gap-2 text-sm`}>
    {fields.map(([k, v]) => (
      <span key={k} className="flex justify-between gap-2 border-b border-border pb-2 last:border-0 last:pb-0"><span className="text-muted-foreground">{k}</span><b className="tabular">{v}</b></span>
    ))}
  </div>,
  <div key="callback" className={`${panel} flex w-full flex-col gap-2 text-sm`}>
    <span className="flex items-start justify-between gap-2"><span><b className="tabular block text-base">(512) 555-0142</b><span className="text-muted-foreground">Roof leak</span></span><span className={`${pill} bg-accent text-[#1646B4]`}>Callback</span></span>
    <span className="flex justify-end gap-2"><span className={fakeButton("tinted")}>Call</span><span className={fakeButton("secondary")}>Done</span></span>
  </div>,
  <div key="alert" className="flex w-full flex-col gap-2 text-sm">
    <span className="flex items-center gap-3 rounded-2xl bg-[#0B1437] p-3 text-white shadow-lg"><Bell className="size-5 flex-none" /><span><b className="block">oiee alert</b>{NEED_REASON_LABEL.urgent}</span></span>
    <span className={`${panel} flex flex-col gap-1`}><span className="flex justify-between gap-2"><b className="tabular">(512) 555-0147</b><span className="text-muted-foreground">9:14 AM</span></span><Dot tone="text-urgent">Urgent</Dot></span>
  </div>,
];

/** One family: 64×48, the same 2.5 stroke, navy lines, brand blue for the point of the picture. */
function Art({ children }: { children: React.ReactNode }) {
  return (
    <svg viewBox="0 0 64 48" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round" className="h-auto w-full text-[#0B1437]">{children}</svg>
  );
}

export const SETUP_ART: React.ReactNode[] = [
  <Art key="business">
    <path d="M8 22V42H38V22" className="fill-card" /><path d="M5 22L10 9H36L41 22Z" className="fill-accent" /><path d="M18 42V31H28V42M2 42H62" />
    <circle cx="51" cy="17" r="10" className="fill-card stroke-primary" /><path d="M51 11v6l4 3" className="stroke-primary" />
  </Art>,
  <Art key="hear">
    <path d="M6 5H42a4 4 0 0 1 4 4V27a4 4 0 0 1-4 4H22L12 40V31H6a4 4 0 0 1-4-4V9a4 4 0 0 1 4-4Z" className="fill-accent" /><path d="M11 14H36M11 22H28" />
    <circle cx="49" cy="33" r="11" className="fill-primary stroke-card" /><path d="M44 33l4 4 7-7" className="stroke-card" />
  </Art>,
  <Art key="calendar">
    <rect x="6" y="9" width="38" height="34" rx="4" className="fill-card" /><path d="M6 19H44M16 4v9M34 4v9" />
    <path d="M14 27h4M23 27h4M32 27h4M14 35h4M23 35h4" className="stroke-primary" strokeWidth="4" />
    <path d="M44 31h8" className="stroke-primary" /><circle cx="56" cy="31" r="4" className="fill-accent stroke-primary" />
  </Art>,
  <Art key="number">
    <rect x="3" y="8" width="18" height="34" rx="4" className="fill-card" /><path d="M9 36h6" />
    <path d="M26 26H36M33 21l5 5-5 5" className="stroke-primary" />
    <path d="M59 29a10 10 0 1 1-10-10" /><path d="M52.5 15.5a10 10 0 0 1 10 10" className="stroke-primary" />
  </Art>,
  <Art key="live">
    <rect x="4" y="14" width="38" height="20" rx="10" className="fill-primary stroke-primary" /><circle cx="32" cy="24" r="7" className="fill-card stroke-card" />
    <path d="M48 17a10 10 0 0 1 0 14M54 12a18 18 0 0 1 0 24" className="stroke-primary" />
  </Art>,
];

function Mark({ children }: { children: React.ReactNode }) {
  return (
    <svg viewBox="0 0 48 48" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="3" strokeLinecap="round" strokeLinejoin="round" className="size-12 flex-none text-[#0B1437]">{children}</svg>
  );
}

/** One mark per rule, in the order of the rules. */
export const RULE_MARKS: React.ReactNode[] = [
  <Mark key="price"><path d="M5 8v14l21 21 17-17L22 5H8a3 3 0 0 0-3 3Z" className="fill-accent" /><circle cx="13" cy="13" r="2" /><path d="M19 25l5 5 9-9" className="stroke-primary" /></Mark>,
  <Mark key="software"><path d="M8 6H40a4 4 0 0 1 4 4V30a4 4 0 0 1-4 4H22L12 43V34H8a4 4 0 0 1-4-4V10a4 4 0 0 1 4-4Z" className="fill-accent" /><path d="M31 21a8 8 0 1 1-8-8" /><path d="M26 10a8 8 0 0 1 8 8" className="stroke-primary" /></Mark>,
  <Mark key="number"><path d="M10 8h6l4 10-5 3a24 24 0 0 0 12 12l3-5 10 4v6a4 4 0 0 1-4 4C20 41 7 28 6 12a4 4 0 0 1 4-4Z" className="fill-accent" /><rect x="28" y="12" width="16" height="12" rx="3" className="fill-primary stroke-primary" /><path d="M32 12V9a4 4 0 0 1 8 0v3" className="stroke-primary" /></Mark>,
  <Mark key="safety"><path d="M24 6L45 41H3Z" className="fill-accent" /><path d="M24 19v9M24 35v.5" className="stroke-primary" strokeWidth="4" /></Mark>,
];
