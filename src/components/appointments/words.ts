import { type MemberRole, STALE_TENANT_TEXT } from "@/modules/tenancy/model";
import type { VisitOk } from "@/modules/scheduling/book";
import type { CalendarLeftover, ScheduleError } from "@/modules/scheduling/types";
import { dayOf } from "./range";
import type { Presented } from "./present";

/**
 * Every shipped string of the calendar screen lives here: plain English, no en or em dash, dates in the app's
 * en-US style ("Tue, Dec 7, 11:00 AM"). Pure.
 */

const clean = (s: string): string => s.replace(/[\u202f\u00a0]/g, " ");

function dayPart(iso: string, timeZone: string): string {
  return clean(new Intl.DateTimeFormat("en-US", { timeZone, weekday: "short", month: "short", day: "numeric" }).format(new Date(iso)));
}
function timePart(iso: string, timeZone: string): string {
  return clean(new Intl.DateTimeFormat("en-US", { timeZone, hour: "numeric", minute: "2-digit" }).format(new Date(iso)));
}

/** "Tue, Dec 7, 11:00 AM" */
export function whenLabel(iso: string, timeZone: string): string {
  return `${dayPart(iso, timeZone)}, ${timePart(iso, timeZone)}`;
}

/** "Tue, Dec 7, 10:00 to 11:00 AM" (the AM or PM is said once when both times share it). */
export function spanLabel(startIso: string, endIso: string, timeZone: string): string {
  if (dayOf(startIso, timeZone) !== dayOf(endIso, timeZone)) return `${whenLabel(startIso, timeZone)} to ${whenLabel(endIso, timeZone)}`;
  const a = timePart(startIso, timeZone);
  const b = timePart(endIso, timeZone);
  const mA = a.slice(-2);
  const sameMeridiem = mA === b.slice(-2);
  return `${dayPart(startIso, timeZone)}, ${sameMeridiem ? a.slice(0, -3) : a} to ${b}`;
}

const REASONS: Record<ScheduleError, string> = {
  slot_taken: "That time was just taken.",
  outside_hours: "That time is outside opening hours.",
  closed_day: "The business is closed that day.",
  in_past: "That time has already passed.",
  too_soon: "That is too soon to book.",
  too_far: "That is too far ahead to book.",
  staff_unavailable: "That person is not available then.",
  invalid_state: "This visit can no longer be moved.",
  changed: "Someone changed this visit. The calendar now shows the latest.",
  busy: "The calendar is busy. Try again in a moment.",
  calendar_unavailable: "Google Calendar did not answer. Try again in a few minutes.",
  calendar_failed: "Google Calendar did not answer. Try again in a few minutes.",
  forbidden: "You do not have permission to move visits.",
  stale_tenant: STALE_TENANT_TEXT,
  not_found: "This visit no longer exists.",
  invalid: "Could not move the visit.",
  hold_expired: "Could not move the visit.",
  too_early: "Could not move the visit.",
  has_future_visits: "Could not move the visit.",
  user_in_use: "Could not move the visit.",
  failed: "Could not move the visit.",
};

/** The confirm step before a cancel. */
export const cancelAsk = (customer: string): string => `Cancel this visit for ${customer}? The time becomes free.`;

export function reasonFor(code: ScheduleError, staffName?: string): string {
  if (code === "staff_unavailable" && staffName) return `${staffName} is not available then.`;
  return REASONS[code];
}

const SAVED_SYNCING = "New time saved. Updating Google Calendar.";
const SAVED_NEEDS = "New time saved. Google Calendar needs you: open the visit.";

function toastFor(r: VisitOk, done: string): string {
  if (r.calendar === "needs_person" || r.stale) return SAVED_NEEDS;
  if (r.calendar === "syncing" || r.status === "pending_external" || r.pending) return SAVED_SYNCING;
  return done;
}

export function movedToast(r: VisitOk, timeZone: string): string {
  return toastFor(r, `Moved to ${whenLabel(r.startsAt, timeZone)}.`);
}

export function undoneToast(r: VisitOk, timeZone: string): string {
  return toastFor(r, `Moved back to ${whenLabel(r.startsAt, timeZone)}.`);
}

export function undoRefusedToast(code: ScheduleError, staffName?: string): string {
  if (code === "stale_tenant") return STALE_TENANT_TEXT;
  // Only the reasons that fit any undo; the rest of the move words would talk about moving.
  return SPECIFIC.includes(code) ? `Could not undo. ${reasonFor(code, staffName)}` : "Could not undo.";
}

export function refusedToast(code: ScheduleError, backAtIso: string, timeZone: string, staffName?: string): string {
  if (code === "stale_tenant") return STALE_TENANT_TEXT;
  // "The visit is back" is only true when our move was refused. A changed, missing or closed visit is somewhere else.
  if (code === "changed" || code === "not_found" || code === "invalid_state") return reasonFor(code, staffName);
  return `${reasonFor(code, staffName)} The visit is back at ${whenLabel(backAtIso, timeZone)}.`;
}

const SPECIFIC: readonly ScheduleError[] = ["slot_taken", "outside_hours", "closed_day", "in_past", "too_soon", "too_far", "staff_unavailable", "busy", "calendar_unavailable", "calendar_failed", "not_found", "changed"];
const COULD_NOT = { cancel: "Could not cancel the visit.", finish: "Could not mark the visit done.", noShow: "Could not mark the visit no show.", book: "Could not book the visit." };

/** Why a cancel, mark-done, no show or new visit was refused (the move words in REASONS talk about moving). */
export function failedToast(what: keyof typeof COULD_NOT, code: ScheduleError, staffName?: string): string {
  if (code === "stale_tenant") return STALE_TENANT_TEXT;
  if (SPECIFIC.includes(code)) return reasonFor(code, staffName);
  if (code === "too_early") return "This visit has not started yet.";
  if (code === "forbidden") return "You do not have permission to do that.";
  return COULD_NOT[what];
}

export const NOT_BOOKED_YET = "Visit saved. It is not booked until Google Calendar has it.";

/** "Booked" only when the visit is confirmed and the outside calendar has it or is not used; anything else is saved, not booked. */
export function bookedToast(r: VisitOk, timeZone: string): string {
  if (r.calendar === "needs_person" || r.stale) return "Visit saved. Google Calendar needs you: open the visit.";
  if (r.status !== "confirmed" || r.calendar === "syncing" || r.pending) return NOT_BOOKED_YET;
  return `Booked for ${whenLabel(r.startsAt, timeZone)}.`;
}

export type CardAction = { kind: "use_seen"; label: string; startsAt: string } | { kind: "put_back" | "keep" | "cancel"; label: string };
export interface CardWords {
  text: string;
  note: string | null;
  actions: CardAction[];
}

const KEEP: CardAction = { kind: "keep", label: "Keep, not on Google" };
const CANCEL: CardAction = { kind: "cancel", label: "Cancel the visit" };

/** The needs-a-person card. `no_calendar` and `off` have no card (the banner and the drawer line cover them). */
export function cardWords(l: CalendarLeftover, timeZone: string): CardWords {
  const who = l.staffName;
  switch (l.problem) {
    case "edited_in_google": {
      const seen = l.seenStartsAt;
      const sameDay = seen !== null && dayOf(seen, timeZone) === dayOf(l.startsAt, timeZone);
      const to = seen === null ? null : sameDay ? timePart(seen, timeZone) : whenLabel(seen, timeZone);
      const actions: CardAction[] = [];
      if (seen !== null && to !== null) actions.push({ kind: "use_seen", label: `Use ${to}`, startsAt: seen });
      actions.push({ kind: "put_back", label: "Put it back" });
      return {
        text: to === null ? `${who} changed this visit in Google Calendar.` : `${who} moved this visit from ${whenLabel(l.startsAt, timeZone)} to ${to} in Google Calendar.`,
        note: "If nobody answers, we put it back 60 minutes before the visit.",
        actions,
      };
    }
    case "removed_in_google":
      return {
        text: `${who} removed this visit from Google Calendar.`,
        note: null,
        actions: [{ kind: "put_back", label: "Put it back" }, CANCEL, KEEP],
      };
    case "stale":
      return {
        text: "Google Calendar has not caught up with this visit for 30 minutes.",
        note: null,
        actions: [{ kind: "put_back", label: "Try again" }, KEEP],
      };
    case "refused":
      return { text: "Google Calendar would not take more changes to this visit.", note: null, actions: [KEEP, CANCEL] };
    case "duplicate":
      return { text: `This visit shows twice on ${who}'s Google Calendar. Delete one copy there.`, note: null, actions: [KEEP] };
    case "no_calendar":
    case "off":
      return { text: "", note: null, actions: [] };
  }
}

export function revokedBannerText(count: number, staffName: string): string {
  const head = count === 1 ? "1 upcoming visit is" : `${count} upcoming visits are`;
  return `${head} not on ${staffName}'s Google Calendar. Google Calendar access was withdrawn.`;
}

export function eventAccessibleName(
  a: { startsAt: string; endsAt: string; typeName: string; customerName: string | null; staffName: string },
  p: Presented,
  timeZone: string,
): string {
  const parts = [spanLabel(a.startsAt, a.endsAt, timeZone), a.typeName, a.customerName ?? "Customer not named", `with ${a.staffName}`, p.label];
  if (p.line) parts.push(p.line);
  return parts.join(", ");
}

export const EMPTY = {
  day: "No visits on this day.",
  week: "No visits this week.",
  month: "No visits this month.",
  list: "No visits this week.",
  noSetupManager: "No one is set up to do visits yet.",
  openItems: "Nothing needs a look.",
};

/** What an unfinished setup lacks, in true words; `link` is whether this role may open Scheduling to fix it. */
export function setupMissing(role: MemberRole, hasPeople: boolean, hasTypes: boolean): { text: string; link: boolean } {
  const link = role === "owner" || role === "manager";
  const what = hasPeople ? "No visit type is set up yet." : hasTypes ? EMPTY.noSetupManager : "No one is set up to do visits yet, and there is no visit type.";
  const ask = hasPeople ? "add one" : hasTypes ? "add someone" : "finish setup";
  return { text: link ? what : `${what} Ask an owner or manager to ${ask}.`, link };
}

/** The question before a visit goes to a customer already saved under this number. */
export function numberSavedAs(name: string | null): string {
  return name ? `That number is saved as ${name}. Book for ${name}?` : "That number is already saved for a customer with no name. Book for that customer?";
}

export function needsALookLabel(n: number): string {
  return SCREEN.needsALook!.replace("{n}", String(n));
}

/** "No visits", "1 visit", "3 visits" (the week strip's hidden text). */
export function visitCountLabel(n: number): string {
  return n === 0 ? "No visits" : n === 1 ? "1 visit" : `${n} visits`;
}

export const SCREEN: Record<string, string> = {
  title: "Appointments",
  loading: "Loading visits",
  loadError: "Could not load visits.",
  tryAgain: "Try again",
  truncated: "Showing the first 500 visits. Pick a shorter range to see the rest.",
  today: "Today",
  previousWeek: "Previous week",
  nextWeek: "Next week",
  previousDay: "Previous day",
  nextDay: "Next day",
  previousMonth: "Previous month",
  nextMonth: "Next month",
  viewDay: "Day",
  viewWeek: "Week",
  viewMonth: "Month",
  viewList: "List",
  views: "View",
  people: "People",
  moveButton: "Move to another time",
  cancelThis: "Cancel this visit",
  yesCancel: "Yes, cancel the visit",
  keepIt: "Keep it",
  customersLoading: "Loading customers",
  customersCapped: "Only the 200 customers with the most recent activity are listed.",
  cancelledToast: "Visit cancelled.",
  markDone: "Mark done",
  doneToast: "Marked done.",
  noShow: "No show",
  noShowToast: "Marked no show.",
  backToBooked: "Back to booked.",
  scheduling: "Open Scheduling",
  drawerAddress: "Address",
  drawerNotes: "Notes",
  drawerPhone: "Phone",
  addressLabel: "Address",
  notesLabel: "Notes",
  someoneNew: "Someone new",
  nameLabel: "Name",
  phoneLabel: "Phone",
  invalidPhone: "That does not look like a phone number. Use ten digits, like 555 010 1234.",
  couldNotSaveCustomer: "Could not save the customer. Try again.",
  newVisit: "New visit",
  newVisitTitle: "New visit",
  newVisitHelp: "Held, then booked once the calendar has it.",
  bookVisit: "Book visit",
  customerLabel: "Customer",
  typeLabel: "Visit type",
  withLabel: "With",
  chooseOne: "Choose one",
  pickEverything: "Pick a customer, a type, a person and a time first",
  customersError: "Could not load customers. Close this and try again.",
  noCustomers: "There are no customers yet.",
  moveHere: "Move here",
  cancel: "Cancel",
  moveDialogTitle: "Move to another time",
  pickDate: "Pick a date",
  freeTimes: "Free times",
  loadingTimes: "Loading free times",
  noFreeTimes: "No free times that day.",
  freeTimesError: "Could not load free times. Try again.",
  googleDidNotAnswerSlots: "Google Calendar did not answer, so busy times there are not shown.",
  moving: "Moving",
  undo: "Undo",
  needsALook: "Needs a look ({n})",
  openItemsTitle: "Needs a look",
  staffAsk: "Ask an owner or manager to answer this.",
  keepVisit: "Keep the visit",
  cancelVisit: "Cancel the visit",
  close: "Close",
  notOnGoogle: "Not on Google Calendar",
  onGoogle: "On Google Calendar",
  drawerWhen: "When",
  drawerWho: "With",
  drawerCustomer: "Customer",
  drawerType: "Type",
  drawerStatus: "Status",
  drawerCalendar: "Calendar",
  customerNotNamed: "Customer not named",
  noOpenItems: "Nothing needs a look.",
  weekStrip: "Days of the week",
  agenda: "Visits",
};
