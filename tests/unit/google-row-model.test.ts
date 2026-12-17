import { describe, expect, it } from "vitest";
import {
  checkedAgo,
  disconnectDescription,
  googleRowModel,
  sharedAccountNote,
  schedulingFootnote,
  sharedCalendarNote,
  SCHEDULING_FOOTNOTE,
} from "@/components/settings/scheduling/google-model";
import { othersOnSameAccount, sameGoogleAccount } from "@/modules/scheduling/google-account";

/** S6 B8: what each person's Google row says, from the facts. Words are the decision's words exactly (decision.md section 6). */

const now = new Date("2026-12-12T15:00:00.000Z");
const ago = (minutes: number) => new Date(now.getTime() - minutes * 60_000).toISOString();
const base = { configured: true, isOwner: true, personName: "Alice", missingVisits: 0, sharedWith: [] as string[], now };
const live = (over: Record<string, unknown> = {}) => ({ id: "c1", status: "connected" as const, accountEmail: "alice@example.com", lastCheckedAt: ago(2), providerCalendarId: "alice@example.com", ...over });

describe("checkedAgo", () => {
  it("counts minutes, then hours, then days, in plain words", () => {
    expect(checkedAgo(ago(0), now)).toBe("Checked just now.");
    expect(checkedAgo(ago(1), now)).toBe("Checked 1 minute ago.");
    expect(checkedAgo(ago(2), now)).toBe("Checked 2 minutes ago.");
    expect(checkedAgo(ago(59), now)).toBe("Checked 59 minutes ago.");
    expect(checkedAgo(ago(60), now)).toBe("Checked 1 hour ago.");
    expect(checkedAgo(ago(180), now)).toBe("Checked 3 hours ago.");
    expect(checkedAgo(ago(60 * 24), now)).toBe("Checked 1 day ago.");
    expect(checkedAgo(ago(60 * 24 * 3), now)).toBe("Checked 3 days ago.");
  });
  it("says nothing for a missing or unreadable time, and treats a time in the future as just now", () => {
    expect(checkedAgo(null, now)).toBeNull();
    expect(checkedAgo("not a date", now)).toBeNull();
    expect(checkedAgo(new Date(now.getTime() + 5 * 60_000).toISOString(), now)).toBe("Checked just now.");
  });
});

describe("googleRowModel", () => {
  it("connected: the account and when it was checked, Check now and Disconnect for an owner", () => {
    const v = googleRowModel({ ...base, connection: live() });
    expect(v.kind).toBe("connected");
    expect(v.text).toBe("Connected as alice@example.com. Checked 2 minutes ago.");
    expect(v).toMatchObject({ connect: null, check: true, disconnect: true, hint: null });
  });
  it("connected, seen by a manager (m1): the status line and no button at all, because Check now is for owners", () => {
    const v = googleRowModel({ ...base, isOwner: false, connection: live() });
    expect(v).toMatchObject({ kind: "connected", check: false, disconnect: false, connect: null });
    expect(v.text).toBe("Connected as alice@example.com. Checked 2 minutes ago.");
  });
  it("connected with no email or no checked time still reads as a sentence", () => {
    expect(googleRowModel({ ...base, connection: live({ accountEmail: null }) }).text).toBe("Connected to Google Calendar. Checked 2 minutes ago.");
    expect(googleRowModel({ ...base, connection: live({ lastCheckedAt: null }) }).text).toBe("Connected as alice@example.com.");
  });
  it("not connected: Connect for an owner, 'Ask an owner to connect.' for a manager", () => {
    const owner = googleRowModel({ ...base, connection: null });
    expect(owner).toMatchObject({ kind: "not_connected", text: "Not connected yet", connect: "Connect", check: false, disconnect: false, hint: null });
    const manager = googleRowModel({ ...base, isOwner: false, connection: null });
    expect(manager).toMatchObject({ kind: "not_connected", text: "Not connected yet", connect: null, hint: "Ask an owner to connect." });
  });
  it("withdrawn (the connection is in error): the count of upcoming visits not on the calendar, and Reconnect for an owner", () => {
    const one = googleRowModel({ ...base, connection: live({ status: "error" }), missingVisits: 1 });
    expect(one).toMatchObject({ kind: "withdrawn", text: "Access was withdrawn. 1 upcoming visit is not on Alice's Google Calendar.", connect: "Reconnect", check: false, disconnect: false });
    const many = googleRowModel({ ...base, connection: live({ status: "error" }), missingVisits: 4 });
    expect(many.text).toBe("Access was withdrawn. 4 upcoming visits are not on Alice's Google Calendar.");
    const none = googleRowModel({ ...base, connection: live({ status: "error" }), missingVisits: 0 });
    expect(none.text).toBe("Access was withdrawn. No upcoming visits are waiting to be put on Alice's Google Calendar.");
    const manager = googleRowModel({ ...base, isOwner: false, connection: live({ status: "error" }), missingVisits: 2 });
    expect(manager).toMatchObject({ kind: "withdrawn", connect: null, hint: "Ask an owner to reconnect." });
  });
  it("no Google sign-in set up: the sentence and no button at all", () => {
    const v = googleRowModel({ ...base, configured: false, connection: null });
    expect(v).toMatchObject({ kind: "not_set_up", text: "Google sign-in is not set up for this workspace.", connect: null, check: false, disconnect: false });
    // An earlier connection is still shown; but nothing can start a new one.
    expect(googleRowModel({ ...base, configured: false, connection: live({ status: "error" }), missingVisits: 1 }).connect).toBeNull();
  });
});

describe("shared calendar note", () => {
  it("names the other person, in the decision's words", () => {
    expect(sharedCalendarNote(["Bob"])).toBe("Bob uses this calendar too. A visit for either of you blocks the time for both.");
  });
  it("says it for two or more others, and nothing for none", () => {
    expect(sharedCalendarNote(["Bob", "Carol"])).toBe("Bob and Carol use this calendar too. A visit for any of you blocks the time for all.");
    expect(sharedCalendarNote(["Bob", "Carol", "Dee"])).toBe("Bob, Carol and Dee use this calendar too. A visit for any of you blocks the time for all.");
    expect(sharedCalendarNote([])).toBeNull();
  });
  it("is carried on the row", () => {
    expect(googleRowModel({ ...base, connection: live(), sharedWith: ["Bob"] }).note).toBe("Bob uses this calendar too. A visit for either of you blocks the time for both.");
  });
});

describe("the footnote (Q83 M2)", () => {
  it("is said only while a calendar is connected, so it is never untrue", () => {
    expect(schedulingFootnote([])).toBeNull();
    expect(schedulingFootnote([{ status: "error" }, { status: "revoked" }])).toBeNull();
    expect(schedulingFootnote([{ status: "error" }, { status: "connected" }])).toBe(SCHEDULING_FOOTNOTE);
  });
});

describe("words", () => {
  it("the footnote is the decision's sentence", () => {
    expect(SCHEDULING_FOOTNOTE).toBe("Bookings sync to Google Calendar and are checked and repaired every few minutes.");
  });
  it("no row sentence uses an en or em dash", () => {
    const texts = [
      googleRowModel({ ...base, connection: live() }).text,
      googleRowModel({ ...base, connection: null }).text,
      googleRowModel({ ...base, connection: live({ status: "error" }), missingVisits: 3 }).text,
      googleRowModel({ ...base, configured: false, connection: null }).text,
      SCHEDULING_FOOTNOTE,
    ];
    for (const t of texts) expect(t).not.toMatch(/[–—]/);
  });
});

describe("one Google account on two people (M1)", () => {
  const c = (id: string, staffId: string, accountEmail: string | null, providerCalendarId: string, status: "connected" | "error" | "revoked" = "connected") => ({
    id,
    staffId,
    accountEmail,
    providerCalendarId,
    status,
  });

  it("two connections are one account when the account email is the same, whatever the case", () => {
    expect(sameGoogleAccount({ accountEmail: "alice@example.com", providerCalendarId: "alice@example.com" }, { accountEmail: "Alice@Example.com", providerCalendarId: "alice@example.com" })).toBe(true);
    expect(sameGoogleAccount({ accountEmail: "alice@example.com", providerCalendarId: "x" }, { accountEmail: "alice@example.com", providerCalendarId: "y" })).toBe(true);
  });
  it("two known emails that differ are two accounts, even on one calendar id (two logins can share one team calendar)", () => {
    expect(sameGoogleAccount({ accountEmail: "alice@example.com", providerCalendarId: "team@group.calendar.google.com" }, { accountEmail: "bob@example.com", providerCalendarId: "team@group.calendar.google.com" })).toBe(false);
  });
  it("when an email is not known, the same calendar id counts as the same account (the careful reading: never revoke what may be shared)", () => {
    expect(sameGoogleAccount({ accountEmail: null, providerCalendarId: "a@example.com" }, { accountEmail: "a@example.com", providerCalendarId: "a@example.com" })).toBe(true);
    expect(sameGoogleAccount({ accountEmail: null, providerCalendarId: "a@example.com" }, { accountEmail: null, providerCalendarId: "b@example.com" })).toBe(false);
  });
  it("lists the other people with a live connection on this person's account, and nobody else", () => {
    const rows = [
      c("c1", "alice", "shared@example.com", "shared@example.com"),
      c("c2", "bob", "shared@example.com", "shared@example.com"),
      c("c3", "carol", "other@example.com", "other@example.com"),
      c("c4", "dee", "shared@example.com", "shared@example.com", "error"),
      c("c5", "eve", "shared@example.com", "shared@example.com", "revoked"),
    ];
    expect(othersOnSameAccount(rows, "alice")).toEqual(["bob"]);
    expect(othersOnSameAccount(rows, "carol")).toEqual([]);
    expect(othersOnSameAccount(rows, "nobody")).toEqual([]);
  });

  it("the Disconnect dialog says whose access oiee keeps, in one true text", () => {
    expect(sharedAccountNote(["Bob"])).toBe("Bob also uses this Google account here, so oiee keeps its access for Bob.");
    expect(sharedAccountNote(["Bob", "Carol"])).toBe("Bob and Carol also use this Google account here, so oiee keeps its access for them.");
    expect(sharedAccountNote(["Bob", "Carol", "Dee"])).toBe("Bob, Carol and Dee also use this Google account here, so oiee keeps its access for them.");
    expect(sharedAccountNote([])).toBeNull();
  });
  it("the dialog never says oiee gives up its access; it adds the shared sentence only when the account is shared", () => {
    const alone = disconnectDescription("Alice", []);
    const shared = disconnectDescription("Alice", ["Bob"]);
    expect(alone.startsWith("Alice's calendar will stop syncing with oiee.")).toBe(true);
    expect(alone).toContain("Visits already on the calendar stay there.");
    expect(alone).not.toContain("also uses this Google account");
    expect(alone + shared).not.toMatch(/gives up/);
    expect(shared.startsWith(alone)).toBe(true);
    expect(shared.endsWith("Bob also uses this Google account here, so oiee keeps its access for Bob.")).toBe(true);
    expect(shared + alone).not.toMatch(/[\u2013\u2014]/);
  });
});
