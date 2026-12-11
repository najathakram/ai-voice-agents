/**
 * Strips email addresses (local part masked, domain kept) and IP address literals from provider error text
 * before it is stored or shown. Phone and calendar provider error bodies can carry both.
 * Copied from RouteFlow apps/api/src/email/redact-addresses.ts (redactAddresses only); see factory/reuse-register.csv.
 */

/** Upper bound on the text returned (applied after masking, so a boundary address cannot leak a part). */
const REDACT_MAX_INPUT = 4096;
/** Hard pre cap applied before the regexes run (the ReDoS bound). */
const REDACT_PRE_CAP = 65536;

/**
 * Every quantifier is bounded so hostile text cannot make this slow: unquoted local part {1,64}, quoted
 * local part {1,62}, domain labels {1,63} x {1,8}, IPv6 groups {0,4} and {2,8}. The IPv6 pattern is not
 * word anchored so "::" compressed forms are caught; over redaction of address shaped tokens is accepted.
 * The email pattern needs a dotted domain, so a bare `user@localhost` is deliberately not masked.
 */
export function redactAddresses(msg: string): string {
  return msg
    .slice(0, REDACT_PRE_CAP)
    .replace(
      /(?:[A-Za-z0-9._%+'-]{1,64}|"(?:[^"\\\r\n]|\\.){1,62}")@([A-Za-z0-9-]{1,63}(?:\.[A-Za-z0-9-]{1,63}){1,8})/g,
      "***@$1",
    )
    .replace(/\b\d{1,3}(?:\.\d{1,3}){3}\b/g, "[address]")
    .replace(/(?:[0-9a-f]{0,4}:){2,8}[0-9a-f]{0,4}/gi, "[address]")
    .slice(0, REDACT_MAX_INPUT);
}
