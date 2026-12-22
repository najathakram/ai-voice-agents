import { describe, expect, it } from "vitest";
import {
  AUTH_MIN_INTERVAL_SECONDS,
  INVITE_SAVED,
  PUBLIC_LINK_GAP_SECONDS,
  PUBLIC_LINK_MAX_SENDS,
  RESEND_GAP_SECONDS,
  ROLE_OPTIONS,
  hasLiveInvitation,
  inviteRedirectTo,
  normalizeEmail,
  parseAcceptAnswer,
  parseCreateAnswer,
  parseMyInvitations,
  parseRemoveAnswer,
  parseRoster,
  parseSendTarget,
  parseSetRoleAnswer,
  parseSimpleAnswer,
  roleLabel,
  roleWithArticle,
  sendStateText,
  soleOwnerId,
  teamMessage,
  type SendErrorCode,
  type SendState,
  type TeamFailCode,
  type TeamMember,
} from "@/modules/team/model";

const member = (over: Partial<TeamMember>): TeamMember => ({ userId: "u", name: "N", email: "n@synthetic.test", role: "staff", active: true, isMe: false, ...over });

describe("normalizeEmail", () => {
  it("trims and lowercases, as the database stores it", () => {
    expect(normalizeEmail("  Sam@Synthetic.Test ")).toBe("sam@synthetic.test");
  });
  it.each(["", "nope", "a@b", "a b@c.de", "@x.com", "x@@y.com", null, undefined])("refuses %s", (v) => {
    expect(normalizeEmail(v as string | null | undefined)).toBeNull();
  });
  it("refuses an address longer than 254 characters", () => {
    expect(normalizeEmail(`${"a".repeat(250)}@x.co`)).toBeNull();
  });
});

describe("inviteRedirectTo", () => {
  it("goes to the confirm route, then /join, and carries the invitation id", () => {
    const url = new URL(inviteRedirectTo("https://app.example.test/", "11111111-1111-4111-8111-111111111111"));
    expect(url.origin).toBe("https://app.example.test");
    expect(url.pathname).toBe("/auth/confirm");
    expect(url.searchParams.get("next")).toBe("/join");
    expect(url.searchParams.get("inv")).toBe("11111111-1111-4111-8111-111111111111");
  });
});

describe("roster answer", () => {
  const answer = {
    members: [{ user_id: "u1", name: "Pat", email: "pat@synthetic.test", role: "owner", active: true, is_me: true }],
    invitations: [
      { id: "i1", email: "sam@synthetic.test", role: "manager", created_at: "2026-12-11T10:00:00Z", expires_at: "2026-12-18T10:00:00Z", expired: false, last_sent_at: null, send_count: 0, send_state: "not_sent", send_error: null },
    ],
  };
  it("is read into the screen shape", () => {
    const r = parseRoster(answer);
    expect(r?.members[0]).toMatchObject({ userId: "u1", role: "owner", isMe: true });
    expect(r?.invitations[0]).toMatchObject({ id: "i1", sendState: "not_sent", sendError: null, expired: false });
  });
  it("is null for not_found and for anything unexpected", () => {
    expect(parseRoster({ error: "not_found" })).toBeNull();
    expect(parseRoster(null)).toBeNull();
    expect(parseRoster({ members: [{ user_id: "u1" }], invitations: [] })).toBeNull();
  });
});

describe("the last owner", () => {
  it("is named only when there is exactly one active owner", () => {
    expect(soleOwnerId([member({ userId: "a", role: "owner" }), member({ userId: "b" })])).toBe("a");
    expect(soleOwnerId([member({ userId: "a", role: "owner" }), member({ userId: "c", role: "owner" })])).toBeNull();
    expect(soleOwnerId([member({ userId: "a", role: "owner", active: false }), member({ userId: "c", role: "owner" })])).toBe("c");
  });
});

describe("answers of the team functions", () => {
  it("create: ok, each refusal, and not_found as forbidden", () => {
    expect(parseCreateAnswer({ ok: true, invitation_id: "i", expires_at: "x" })).toEqual({ ok: true, invitationId: "i" });
    expect(parseCreateAnswer({ error: "already_member" })).toEqual({ ok: false, code: "already_member" });
    expect(parseCreateAnswer({ error: "already_invited", invitation_id: "i" })).toEqual({ ok: false, code: "already_invited" });
    expect(parseCreateAnswer({ error: "not_found" })).toEqual({ ok: false, code: "forbidden" });
    expect(parseCreateAnswer("garbage")).toEqual({ ok: false, code: "failed" });
  });
  it("set role: carries the previous role for Undo; last_owner and stale are their own codes", () => {
    expect(parseSetRoleAnswer({ ok: true, changed: true, previous_role: "staff" })).toEqual({ ok: true, changed: true, previousRole: "staff" });
    expect(parseSetRoleAnswer({ error: "last_owner" })).toEqual({ ok: false, code: "last_owner" });
    expect(parseSetRoleAnswer({ error: "stale", role: "manager" })).toEqual({ ok: false, code: "stale" });
    expect(parseSetRoleAnswer({ error: "not_found" })).toEqual({ ok: false, code: "forbidden" });
  });
  it("remove: carries the role they had", () => {
    expect(parseRemoveAnswer({ ok: true, role: "manager" })).toEqual({ ok: true, role: "manager" });
    expect(parseRemoveAnswer({ error: "last_owner" })).toEqual({ ok: false, code: "last_owner" });
  });
  it("cancel and restore", () => {
    expect(parseSimpleAnswer({ ok: true })).toEqual({ ok: true });
    expect(parseSimpleAnswer({ error: "stale" })).toEqual({ ok: false, code: "stale" });
    expect(parseSimpleAnswer({ error: "not_found" })).toEqual({ ok: false, code: "forbidden" });
  });
  it("accept: the business to open, or why not", () => {
    expect(parseAcceptAnswer({ ok: true, tenant_id: "11111111-1111-4111-8111-111111111111", role: "staff" })).toEqual({
      ok: true,
      tenantId: "11111111-1111-4111-8111-111111111111",
      role: "staff",
    });
    expect(parseAcceptAnswer({ error: "expired" })).toEqual({ ok: false, code: "expired" });
    expect(parseAcceptAnswer({ error: "not_found" })).toEqual({ ok: false, code: "not_found" });
  });
  it("my invitations: a list, or an empty list for anything else", () => {
    expect(parseMyInvitations([{ id: "i", tenant_name: "T", timezone: "America/New_York", role: "staff", expires_at: "x", expired: false }])).toHaveLength(1);
    expect(parseMyInvitations({ error: "x" })).toEqual([]);
  });
  it("send target: the address and whether the account is confirmed", () => {
    expect(parseSendTarget({ ok: true, email: "a@b.co", account_confirmed: true })).toEqual({ ok: true, email: "a@b.co", accountConfirmed: true });
    expect(parseSendTarget({ error: "too_soon" })).toEqual({ ok: false, code: "too_soon" });
    expect(parseSendTarget(null)).toEqual({ ok: false, code: "failed" });
  });
  it("send target: an unpaid self-created business answers payment_required, whichever path asked", () => {
    expect(parseSendTarget({ error: "payment_required" })).toEqual({ ok: false, code: "payment_required" });
  });
});

describe("words", () => {
  const states: SendState[] = ["sent", "failed", "unknown", "sending", "not_sent"];
  const errors: (SendErrorCode | null)[] = [null, "send_failed", "rate_limited", "not_configured", "invalid_address", "payment_required"];
  const codes: TeamFailCode[] = ["forbidden", "invalid", "already_member", "already_invited", "too_many", "last_owner", "stale", "invite_closed", "expired", "too_soon", "failed", "payment_required"];

  it("the roster never calls an unrecorded send sent", () => {
    expect(sendStateText("unknown", null)).not.toMatch(/sent\./i);
    expect(sendStateText("sent", null)).toBe("Email sent.");
        // A provider limit reads exactly like any other failure, so the owner cannot tell which addresses have accounts.
    expect(sendStateText("failed", "rate_limited")).toBe(sendStateText("failed", "send_failed"));
    expect(sendStateText("failed", "send_failed")).toBe("The email did not send. Resend.");
    for (const e of errors) expect(sendStateText("failed", e)).not.toMatch(/limit|too many|minute|seconds/i);
  });

  it("an unpaid business is told when invites go out, by the same words wherever they show", () => {
    const line = "You can send invites once you've paid at Go live.";
    expect(teamMessage("payment_required")).toBe(line);
    expect(sendStateText("not_sent", "payment_required")).toBe(line);
  });

  it("the Resend gap is longer than the hosted Auth minimum interval, and the public link is slower still and capped", () => {
    expect(RESEND_GAP_SECONDS).toBeGreaterThan(AUTH_MIN_INTERVAL_SECONDS);
    expect(PUBLIC_LINK_GAP_SECONDS).toBeGreaterThanOrEqual(RESEND_GAP_SECONDS);
    expect(PUBLIC_LINK_MAX_SENDS).toBe(5);
  });

  it("no en or em dashes anywhere in shipped copy, and each line is short plain text", () => {
    const all = [
      INVITE_SAVED,
      ...ROLE_OPTIONS.map((o) => o.line),
      ...states.flatMap((s) => errors.map((e) => sendStateText(s, e))),
      ...codes.map(teamMessage),
    ];
    for (const text of all) {
      expect(text).not.toMatch(/[\u2013\u2014]/);
      expect(text.length).toBeLessThan(160);
    }
  });

  it("each role has a line and a label", () => {
    expect(ROLE_OPTIONS.map((o) => o.value)).toEqual(["owner", "manager", "staff"]);
    expect(roleLabel("manager")).toBe("Manager");
    for (const o of ROLE_OPTIONS) expect(o.line.startsWith(o.label)).toBe(true);
  });
});

describe("roleWithArticle (Q83 M12)", () => {
  it("names each role as a person would", () => {
    expect(roleWithArticle("owner")).toBe("an owner");
    expect(roleWithArticle("manager")).toBe("a manager");
    expect(roleWithArticle("staff")).toBe("a staff member");
  });
});

describe("hasLiveInvitation (Q61: who is sent to /join instead of the no-access page)", () => {
  const inv = (expired: boolean) => ({ id: "i", tenantName: "T", timezone: "UTC", role: "staff" as const, expiresAt: "2026-12-20T00:00:00Z", expired });
  it("is true only when an invitation is still open", () => {
    expect(hasLiveInvitation([])).toBe(false);
    expect(hasLiveInvitation([inv(true)])).toBe(false);
    expect(hasLiveInvitation([inv(true), inv(false)])).toBe(true);
  });
});
