import { STALE_TENANT_TEXT } from "@/modules/tenancy/model";
import { googleOutcomeSentence } from "@/modules/scheduling/google-words";
import type { ConnectionRow } from "@/modules/scheduling/types";

/**
 * What each person's Google Calendar row says (S6 B8). Pure: the facts go in, the words and the allowed buttons come out.
 * The words are the panel's (decision.md section 6): plain, sentence case, no dashes.
 */

export const SCHEDULING_FOOTNOTE = "Bookings sync to Google Calendar and are checked and repaired every few minutes.";

/** The footnote, only while some calendar is connected: with none, nothing syncs and the sentence would be untrue. */
export function schedulingFootnote(connections: readonly Pick<ConnectionRow, "status">[]): string | null {
  return connections.some((c) => c.status === "connected") ? SCHEDULING_FOOTNOTE : null;
}

export interface GoogleRowInput {
  /** Google sign-in is set up for this workspace (client id, secret, encryption key and APP_BASE_URL). */
  configured: boolean;
  isOwner: boolean;
  personName: string;
  connection: (Pick<ConnectionRow, "status" | "accountEmail" | "lastCheckedAt"> & Partial<Pick<ConnectionRow, "lastErrorCode">>) | null;
  /** Upcoming visits of this person that are not on the calendar (the P26 `no_calendar` leftovers still ahead). */
  missingVisits: number;
  /** Names of the other people who use the same calendar. */
  sharedWith: readonly string[];
  now: Date;
}

export interface GoogleRowView {
  kind: "connected" | "not_connected" | "withdrawn" | "not_set_up";
  text: string;
  /** A second line for someone who cannot act ("Ask an owner to connect."). */
  hint: string | null;
  /** The shared calendar note, when other people use this calendar. */
  note: string | null;
  connect: "Connect" | "Reconnect" | null;
  check: boolean;
  disconnect: boolean;
}

/** "Checked 2 minutes ago." Null when the time is missing or unreadable. A time ahead of now counts as just now. */
export function checkedAgo(iso: string | null, now: Date): string | null {
  if (!iso) return null;
  const at = Date.parse(iso);
  if (Number.isNaN(at)) return null;
  const minutes = Math.floor((now.getTime() - at) / 60_000);
  if (minutes < 1) return "Checked just now.";
  if (minutes < 60) return `Checked ${minutes} ${minutes === 1 ? "minute" : "minutes"} ago.`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `Checked ${hours} ${hours === 1 ? "hour" : "hours"} ago.`;
  const days = Math.floor(hours / 24);
  return `Checked ${days} ${days === 1 ? "day" : "days"} ago.`;
}

export function sharedCalendarNote(names: readonly string[]): string | null {
  if (names.length === 0) return null;
  if (names.length === 1) return `${names[0]} uses this calendar too. A visit for either of you blocks the time for both.`;
  const list = `${names.slice(0, -1).join(", ")} and ${names[names.length - 1]}`;
  return `${list} use this calendar too. A visit for any of you blocks the time for all.`;
}

/**
 * Said in the Disconnect dialog when other people of this business use the same Google account: oiee keeps its access at
 * Google for them. (A connection in another business never reaches the page; the action skips the revoke for it silently.)
 */
export function sharedAccountNote(others: readonly string[]): string | null {
  if (others.length === 0) return null;
  if (others.length === 1) return `${others[0]} also uses this Google account here, so oiee keeps its access for ${others[0]}.`;
  const list = `${others.slice(0, -1).join(", ")} and ${others[others.length - 1]}`;
  return `${list} also use this Google account here, so oiee keeps its access for them.`;
}

const DISCONNECT_REST = "Visits already on the calendar stay there. Upcoming visits are listed as not on Google until you connect again.";

export function disconnectDescription(personName: string, accountSharedWith: readonly string[]): string {
  const base = `${personName}'s calendar will stop syncing with oiee. ${DISCONNECT_REST}`;
  const shared = sharedAccountNote(accountSharedWith);
  return shared ? `${base} ${shared}` : base;
}

function missingWords(count: number, personName: string): string {
  if (count === 0) return `No upcoming visits are waiting to be put on ${personName}'s Google Calendar.`;
  const head = count === 1 ? "1 upcoming visit is" : `${count} upcoming visits are`;
  return `${head} not on ${personName}'s Google Calendar.`;
}

export function googleRowModel(i: GoogleRowInput): GoogleRowView {
  const note = sharedCalendarNote(i.sharedWith);
  const c = i.connection;
  if (!c) {
    if (!i.configured) {
      return { kind: "not_set_up", text: "Google sign-in is not set up for this workspace.", hint: null, note: null, connect: null, check: false, disconnect: false };
    }
    return {
      kind: "not_connected",
      text: "Not connected yet",
      hint: i.isOwner ? null : "Ask an owner to connect.",
      note: null,
      connect: i.isOwner ? "Connect" : null,
      check: false,
      disconnect: false,
    };
  }
  if (c.status === "connected") {
    const who = c.accountEmail ? `Connected as ${c.accountEmail}.` : "Connected to Google Calendar.";
    const checked = checkedAgo(c.lastCheckedAt, i.now);
    // Check now and Disconnect are for owners (brief section 3). Anyone else sees the status line and no button.
    return { kind: "connected", text: checked ? `${who} ${checked}` : who, hint: null, note, connect: null, check: i.isOwner, disconnect: i.isOwner };
  }
  // Anything else on a live row is Google's side withdrawing access.
  return {
    kind: "withdrawn",
    text: c.lastErrorCode === "missing_scope" ? googleOutcomeSentence("missing_scope") : `Access was withdrawn. ${missingWords(i.missingVisits, i.personName)}`,
    hint: i.isOwner || !i.configured ? null : "Ask an owner to reconnect.",
    note,
    connect: i.isOwner && i.configured ? "Reconnect" : null,
    check: false,
    disconnect: false,
  };
}

export type GoogleActionResult = { ok: true; waiting?: boolean } | { ok: false; code: "invalid" | "forbidden" | "stale_tenant" | "not_found" | "failed" };

export const GOOGLE_TOASTS = {
  checkAsked: (name: string) => `Checking ${name}'s calendar. This usually takes about a minute.`,
  checkWaiting: (name: string) => `Google did not answer a moment ago for ${name}. oiee will try again soon.`,
  disconnected: (name: string) => `${name}'s Google Calendar is disconnected.`,
  failed: "That did not work. Try again in a moment.",
  forbidden: "You do not have permission to do that.",
  notFound: "That calendar is no longer connected.",
} as const;

export function googleActionFailure(code: "invalid" | "forbidden" | "stale_tenant" | "not_found" | "failed"): string {
  if (code === "stale_tenant") return STALE_TENANT_TEXT;
  return code === "forbidden" ? GOOGLE_TOASTS.forbidden : code === "not_found" ? GOOGLE_TOASTS.notFound : GOOGLE_TOASTS.failed;
}
