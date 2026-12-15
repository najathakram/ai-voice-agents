import { formatPhone } from "@/lib/format";

/** The oiee number the owner forwards busy and unanswered calls to: the first phone-number row that has one mapped. */
export function forwardingNumber(rows: readonly { forwarding_did: string | null }[]): { e164: string; display: string; dial: string } | null {
  const e164 = rows.find((r) => r.forwarding_did)?.forwarding_did;
  if (!e164) return null;
  return { e164, display: formatPhone(e164), dial: e164.replace(/^\+1(?=\d{10}$)/, "") };
}

/** Typical GSM-style conditional forwarding codes (AT&T, T-Mobile and most others). Shown as typical, never as a promise: carriers differ. */
export function forwardingCodes(dial: string) {
  return { busy: `**67*${dial}#`, noAnswer: `**61*${dial}#`, cancelBusy: "##67#", cancelNoAnswer: "##61#" };
}
