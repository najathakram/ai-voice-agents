/**
 * P49: pure rules for the Receptionist settings screen (FAQ facts, price rules, transfer number). No I/O.
 * The database functions stay the authority (validation, roles); these only shape input and say errors in plain words.
 */
import { formatCents } from "@/modules/billing/money";
import { GREETING_REFUSED, RECORDING_NOTICE_REFUSED } from "./notice";
import { normalizePhone } from "@/lib/format";
import { STALE_TENANT_TEXT } from "@/modules/tenancy/model";
import type { PublishView } from "./publish-server";
import { E164_RE } from "./transfer";
import { PRICE_UNITS, type KnowledgeContent, type PriceUnit } from "./types";

export type AgentCode =
  | "forbidden"
  | "stale_tenant"
  | "invalid"
  | "stale"
  | "changed"
  | "no_draft"
  | "not_found"
  | "number_unavailable"
  | "failed"
  | "not_connected"
  | "no_knowledge"
  | "publish_busy"
  | "not_in_service"
  | "publish_failed"
  | "rollback_failed"
  | "fixed_lines_changed"
  | "cannot_restore"
  | "transfer_changed"
  | "tool_conflict"
  | "tool_missing"
  | "braces"
  | "price_changed"
  | "recording_notice"
  | "greeting_recording";

/** A refusal may name the field and say, in one sentence, what to fix there. */
export type AgentResult<T = object> = ({ ok: true } & T) | { ok: false; code: AgentCode; field?: string; message?: string };

const MESSAGES: Record<AgentCode, string> = {
  forbidden: "Only an owner can do that. Ask an owner.",
  stale_tenant: STALE_TENANT_TEXT,
  invalid: "Check the highlighted details and try again.",
  stale: "Someone else changed this while you were editing. Your text is still here: copy it, then reload the page to see the newer version.",
  changed: "This changed after the page loaded. Check the new version, then try again.",
  recording_notice: RECORDING_NOTICE_REFUSED,
  greeting_recording: GREETING_REFUSED,
  price_changed: "Someone approved that price just now. It is now live, so callers can hear it. Withdraw it if you want it gone.",
  no_draft: "There is nothing to approve. Save a change first.",
  not_found: "That item is gone. Reload the page.",
  number_unavailable: "That number cannot be used. Choose a different number.",
  failed: "That did not save. Try again.",
  not_connected: "Your receptionist is not connected to the phone service yet. The platform admin does that.",
  no_knowledge: "Approve your questions and answers first. Only approved facts go to callers.",
  publish_busy: "Someone else is updating the receptionist right now. Try again in a minute.",
  not_in_service: "Your service is not active, so your receptionist was not updated. Check Billing, or write to hello@oiee.io.",
  publish_failed: "The update did not finish. Publish again to complete it. Until then calls may hear the old or the new version.",
  rollback_failed: "The roll back did not finish. Callers may hear either version. Roll back again to finish it, or publish to send your latest version.",
  cannot_restore: "This version cannot be restored. Publish the current one instead. Nothing was sent.",
  transfer_changed: "Your transfer number is not the one in that version, so it cannot be restored. Publish the current version instead. Nothing was sent.",
  tool_conflict: "Your receptionist was not changed. Try again; if it repeats, the platform admin needs to look.",
  tool_missing: "The connection to the phone service is missing a tool. Nothing was changed. A platform admin must repair the connection.",
  braces: "Remove the double curly brackets {{ and }} from the text; they are not allowed. Check the business name, the greeting and your answers.",
  fixed_lines_changed: "The safety wording has changed since that version, so it cannot be restored. Publish the current version instead. Nothing was sent.",
};
export const agentMessage = (code: AgentCode): string => MESSAGES[code];

/** Maps a Postgres error from the receptionist functions to one code. Never echoes the database's own text. */
export function codeFromDbError(e: { code?: string; message?: string } | null | undefined): AgentCode {
  if (e?.code === "42501") return "forbidden";
  if (e?.code === "55006") return "stale";
  if (e?.message === "not_draft") return "not_found"; // approving a draft that was deleted meanwhile
  if (e?.code === "P0002") return e.message === "no_draft" ? "no_draft" : "not_found";
  if (e?.message === "number_unavailable") return "number_unavailable";
  if (e?.code === "22023" || e?.code === "23505" || e?.code === "55000") return "invalid";
  return "failed";
}

/** One code for a refused publish. Anything not listed here is a failed push; the reason never reaches the screen. */
export function codeFromPublishReason(reason: string): AgentCode {
  if (reason === "not_found" || reason === "not_publishable") return "not_found";
  if (reason === "fixed_lines_changed") return "fixed_lines_changed";
  if (reason === "invalid_config" || reason === "transfer_not_allowed") return "cannot_restore";
  if (reason === "transfer_changed") return "transfer_changed";
  if (reason === "tool_conflict") return "tool_conflict";
  if (reason === "tool_missing") return "tool_missing";
  if (reason === "not_connected") return "not_connected";
  if (reason === "publish_in_progress") return "publish_busy";
  if (reason === "not_in_service") return "not_in_service";
  return "publish_failed";
}

/** Q143: the opening the settings screen shows: the approved words, or a draft that changes them. */
export interface Opening {
  text: string;
  state: "draft" | "approved";
  greeting: string;
  /** The business wrote its own notice (else the standard one is spoken). */
  ownNotice: boolean;
}

/** "Live" only when the published release callers are answered from carries exactly these words. */
export function openingLabel(o: Pick<Opening, "text" | "state">, liveOpening: string | undefined): string {
  if (o.state === "draft") return "Opening (draft, not approved yet):";
  return o.text === liveOpening ? "Opening (live):" : "Opening (approved):";
}

/** A new business has no knowledge yet: the first save starts from the business name. */
export function emptyContent(companyName: string): KnowledgeContent {
  return {
    companyName,
    greeting: `Thanks for calling ${companyName}.`,
    recordingNotice: null,
    about: "",
    services: [],
    serviceArea: { summary: "", zips: [] },
    faqs: [],
    policies: [],
    emergency: { script: "", escalateTo: "callback" },
    neverSay: [],
  };
}

/** `^[a-z0-9-]{1,40}$` id from free text, made unique against `taken`. */
export function slugId(text: string, taken: readonly string[]): string {
  const base = text.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 34).replace(/-+$/, "") || "item";
  let id = base;
  for (let n = 2; taken.includes(id); n += 1) id = `${base}-${n}`;
  return id;
}

/** "125", "$1,200" or "125.50" to integer cents. A comma is only a thousands separator ("1,200"); "1.200", "1,20", negatives and text are null. */
export function dollarsToCents(text: string): number | null {
  const m = /^\s*\$?\s*(\d{1,7}|[1-9]\d{0,2}(?:,\d{3})+)(?:\.(\d{1,2}))?\s*$/.exec(text);
  const whole = Number((m?.[1] ?? "").replace(/,/g, ""));
  return m && whole <= 9_999_999 ? whole * 100 + Number((m[2] ?? "").padEnd(2, "0")) : null;
}

/** The shape of a price as typed, whatever its size: a refused price of this shape is too large, not misspelled. */
const WELL_FORMED = /^\s*\$?\s*([1-9]\d*|0|[1-9]\d{0,2}(?:,\d{3})+)(?:\.\d{1,2})?\s*$/;
const TOO_LARGE = "The most you can enter is $9,999,999.";

export function centsToDollars(cents: number): string {
  return `${Math.floor(cents / 100)}.${String(cents % 100).padStart(2, "0")}`;
}

/** A price as the owner's screen shows it: one amount when both bounds are the same. */
export function priceRange(minCents: number, maxCents: number): string {
  return minCents === maxCents ? formatCents(minCents) : `${formatCents(minCents)} to ${formatCents(maxCents)}`;
}

export const UNIT_LABEL: Record<PriceUnit, string> = { job: "per job", visit: "per visit", hour: "per hour", sq_ft: "per sq ft", linear_ft: "per linear ft" };

export interface PriceForm {
  id?: string;
  label: string;
  unit: string;
  minDollars: string;
  maxDollars: string;
  assumptions: string;
  validFrom: string;
}

const PRICE_FIELD_MESSAGE = {
  label: "Enter the service name, up to 120 characters.",
  unit: "Choose how the price is charged.",
  min: "Enter the lowest price in dollars, such as 125 or 1,200.50.",
  max: "Enter the highest price in dollars, such as 250 or 1,200.50.",
  maxBelowMin: "The highest price cannot be lower than the lowest price.",
  assumptions: "Keep this to 400 characters or fewer.",
  validFrom: "Choose a start date.",
} as const;

type PriceField = "label" | "unit" | "min" | "max" | "assumptions" | "validFrom";
const refuse = (field: PriceField, message: string = PRICE_FIELD_MESSAGE[field]) => ({ ok: false as const, field, message });

/** The checked form, or the first field with a problem and one sentence to show next to it. */
export function parsePriceForm(f: PriceForm): { ok: true; label: string; unit: PriceUnit; minCents: number; maxCents: number; assumptions: string | null; validFrom: string } | ReturnType<typeof refuse> {
  const label = f.label.trim();
  if (label.length < 1 || label.length > 120) return refuse("label");
  if (!(PRICE_UNITS as readonly string[]).includes(f.unit)) return refuse("unit");
  const minCents = dollarsToCents(f.minDollars);
  if (minCents === null) return refuse("min", WELL_FORMED.test(f.minDollars) ? TOO_LARGE : PRICE_FIELD_MESSAGE.min);
  const maxCents = dollarsToCents(f.maxDollars);
  if (maxCents === null) return refuse("max", WELL_FORMED.test(f.maxDollars) ? TOO_LARGE : PRICE_FIELD_MESSAGE.max);
  if (maxCents < minCents) return refuse("max", PRICE_FIELD_MESSAGE.maxBelowMin);
  const assumptions = f.assumptions.trim();
  if (assumptions.length > 400) return refuse("assumptions");
  if (!/^\d{4}-\d{2}-\d{2}$/.test(f.validFrom) || Number.isNaN(Date.parse(f.validFrom))) return refuse("validFrom");
  return { ok: true, label, unit: f.unit as PriceUnit, minCents, maxCents, assumptions: assumptions || null, validFrom: f.validFrom };
}

/** Same rule as the database function; the other refusals (our own numbers) come back from it. */
export const isTransferNumber = (v: string): boolean => E164_RE.test(v.trim());

/** +1 area codes that are not the US or Canada (Caribbean and Atlantic countries) or not a place at all (900 premium, 5xx and 6xx/7xx personal and government): a transfer there is international or goes nowhere. US territories (787 939 340 671 670 684) stay allowed. */
const NOT_US_CANADA = new Set(
  "242 246 264 268 284 345 441 473 649 658 664 721 758 767 784 809 829 849 868 869 876 456 500 521 522 523 524 525 526 527 528 529 532 533 544 566 577 588 600 622 700 710 900".split(" "),
);

/** US or Canada (+1, ten digits), not a premium-rate line (area 900, exchange 976), not a service code (area N11) and not a code in NOT_US_CANADA. */
export function isUsCanadaPlainNumber(e164: string): boolean {
  const m = /^\+1(\d{3})(\d{3})\d{4}$/.exec(e164);
  return !!m && !NOT_US_CANADA.has(m[1]!) && m[2] !== "976" && !/^[2-9]11$/.test(m[1] ?? "");
}

/** The transfer form: the same phone reading as Business settings ("(512) 555-0190" becomes +15125550190). */
export function parseTransferForm(f: { label: string; phone: string }): { ok: true; label: string; phone: string } | { ok: false; field: "label" | "phone"; message: string } {
  const label = f.label.trim();
  if (label.length < 1 || label.length > 80) return { ok: false, field: "label", message: "Enter a name, up to 80 characters." };
  const phone = normalizePhone(f.phone);
  if (!phone || !isTransferNumber(phone) || !isUsCanadaPlainNumber(phone)) {
    return { ok: false, field: "phone", message: "Enter a US or Canada phone number, such as (512) 555-0190. Premium-rate numbers (900 and 976) cannot be used." };
  }
  return { ok: true, label, phone };
}

const TRANSFER_WHY = { no_number: "you have not set a transfer number", number_unavailable: "that number cannot be used", callback: "emergencies are set to callback" } as const;

/** One plain line on live transfer for the publish section: what callers get now, and what a publish would change. */
export function transferNote(t: NonNullable<PublishView["transfer"]>): string {
  if (t.live !== null && t.changed) return `Calls still transfer to ${t.live} until you publish.`;
  if (t.live !== null) return `Live transfer is on, to ${t.live}.`;
  if (t.next !== null) return `Live transfer to ${t.next} starts when you publish.`;
  return `Live transfer is off: ${TRANSFER_WHY[t.why ?? "no_number"]}.`;
}
