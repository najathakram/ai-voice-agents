import Papa from "papaparse";
import { parsePhoneNumberFromString } from "libphonenumber-js/min";
import { formatPhone } from "@/lib/format";
import { outcomeLabel } from "@/modules/calls/outcome-filter";
import type { CallListItem } from "@/modules/calls/queries";
import { STAGE_LABEL, type CustomerListItem } from "@/modules/customers/types";

/**
 * The calls CSV (UC20, UC21). Pure: rows in, text out. Three rules live here and nowhere else:
 *  1. papaparse `unparse` with the `FORMULA_START` pattern below, so a cell that starts with = + - @ tab or return cannot run
 *     as a formula in a spreadsheet (it gets a leading quote). Nothing is written by hand.
 *  2. Phones and times are formatted before they get here, on the server, so no cell of ours starts with a plus.
 *  3. Only what a spreadsheet needs to sort and count calls: no transcript, no recording, no summary text.
 */

/**
 * Papaparse's own `escapeFormulae: true` pattern is /^[=+\-@\t\r].*$/ (5.7.1): `.` stops at a line break and there is
 * no m flag, so "=cmd" + newline + text slips through. Same characters, tested at the start only.
 */
const FORMULA_START = /^[=+\-@\t\r]/;

/** Phones the screen shows as (555) 010-0100 stay that way. Others are written as "(+44) 20 7946 0958", never a leading plus. */
export function csvPhone(e164: string | null, withheld: boolean): string {
  const shown = formatPhone(e164, withheld);
  if (!e164 || withheld || !shown.startsWith("+")) return shown;
  const parsed = parsePhoneNumberFromString(e164);
  // Unparseable: plain digits, so no cell starts with a plus, minus, bracket or equals sign.
  if (!parsed) return e164.replace(/\D/g, "") || "Unknown number";
  return parsed.formatInternational().replace(/^\+(\d+)/, "(+$1)");
}

/** "2026-12-09 20:18" in the business's own zone. Empty when the call has no time. */
export function csvTime(iso: string | null, timeZone: string): string {
  if (!iso) return "";
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  }).formatToParts(new Date(iso));
  const get = (type: string) => parts.find((p) => p.type === type)?.value ?? "";
  return `${get("year")}-${get("month")}-${get("day")} ${get("hour")}:${get("minute")}`;
}

const STATUS_LABEL: Record<CallListItem["status"], string> = {
  completed: "Finished",
  failed: "Failed",
  in_progress: "In progress",
};
const FOLLOW_UP_LABEL: Record<CallListItem["followUpStatus"], string> = {
  none: "",
  needs_action: "Needs follow-up",
  done: "Followed up",
};

export function callsCsvHeader(timeZone: string): string[] {
  return [`Call time (${timeZone})`, "Caller", "Outcome", "Status", "Follow-up", "Duration (seconds)"];
}

/** One row per call, newest first as given. The summary on each item is deliberately never read. */
export function callsToCsv(items: readonly CallListItem[], timeZone: string): string {
  const data = items.map((c) => [
    csvTime(c.startedAt ?? c.sortAt, timeZone),
    csvPhone(c.callerE164, c.callerWithheld),
    outcomeLabel(c.disposition),
    STATUS_LABEL[c.status],
    FOLLOW_UP_LABEL[c.followUpStatus],
    c.durationSeconds ?? "",
  ]);
  return Papa.unparse({ fields: callsCsvHeader(timeZone), data }, { escapeFormulae: FORMULA_START, newline: "\r\n" });
}

/** "calls-2026-12-11.csv": the day in the business's zone. */
export function callsCsvFileName(now: number, timeZone: string): string {
  return `calls-${csvTime(new Date(now).toISOString(), timeZone).slice(0, 10)}.csv`;
}

/**
 * The customers CSV: only what the Customers screen shows (name, number, email, address, last activity, the current
 * job's stage, next step and due day). Same escaping and formatting rules as the calls CSV.
 */
export function customersToCsv(items: readonly CustomerListItem[], timeZone: string): string {
  const data = items.map((c) => [
    c.name ?? "",
    csvPhone(c.phoneE164, false),
    c.email ?? "",
    c.address ?? "",
    csvTime(c.lastActivityAt, timeZone),
    c.current ? STAGE_LABEL[c.current.stage] : "",
    c.current?.nextStep ?? "",
    c.current?.nextStepDue ?? "",
  ]);
  const fields = ["Name", "Phone", "Email", "Address", `Last activity (${timeZone})`, "Job stage", "Next step", "Next step due"];
  return Papa.unparse({ fields, data }, { escapeFormulae: FORMULA_START, newline: "\r\n" });
}

export function customersCsvFileName(now: number, timeZone: string): string {
  return `customers-${csvTime(new Date(now).toISOString(), timeZone).slice(0, 10)}.csv`;
}
