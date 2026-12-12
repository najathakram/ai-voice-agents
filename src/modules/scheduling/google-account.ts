/**
 * Which people are on the same Google account (S6 B8, M1). Pure and client-safe: the Disconnect dialog names them, and the
 * Disconnect action uses the same rule to decide whether giving up oiee's access at Google would cut one of them off.
 *
 * Revoking at Google removes oiee's grant for a whole Google account, not for one person's row. So when another live
 * connection of the business is on the same account, Disconnect only ends this connection here and leaves the grant alone.
 *
 * "Same account" follows how P26 tells calendars apart: the account email (compared without regard to case) together with
 * the calendar id. Two known emails that differ are two accounts. When either email is not known, the same calendar id
 * counts as the same account: wrongly skipping a revoke leaves a grant the owner can remove in their Google account, while a
 * wrong revoke would silently cut a colleague off.
 */

export interface AccountRef {
  accountEmail: string | null;
  providerCalendarId: string;
}

const norm = (email: string | null): string | null => {
  const t = email?.trim().toLowerCase();
  return t ? t : null;
};

export function sameGoogleAccount(a: AccountRef, b: AccountRef): boolean {
  const ea = norm(a.accountEmail);
  const eb = norm(b.accountEmail);
  if (ea && eb) return ea === eb;
  return a.providerCalendarId === b.providerCalendarId;
}

/** The ids of the other people whose live (connected) connection is on this person's Google account. */
export function othersOnSameAccount(
  connections: readonly (AccountRef & { staffId: string; status: string })[],
  staffId: string,
): string[] {
  const mine = connections.find((c) => c.staffId === staffId && (c.status === "connected" || c.status === "error"));
  if (!mine) return [];
  const others = connections.filter((c) => c.staffId !== staffId && c.status === "connected" && sameGoogleAccount(mine, c)).map((c) => c.staffId);
  return [...new Set(others)];
}
