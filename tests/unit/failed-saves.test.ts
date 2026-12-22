import type { ReactElement, ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi, type Mock } from "vitest";
import { customerChoices } from "@/app/(app)/appointments/actions";
import { CallActions } from "@/components/calls/call-actions";
import { CallFeedback } from "@/components/calls/call-feedback";
import { CallNoticeHost } from "@/components/calls/notice-host";
import { NotificationBell } from "@/components/notifications/notification-bell";
import { NotificationSettings } from "@/components/notifications/notification-settings";
import { NotificationsScreen } from "@/components/notifications/notifications-screen";
import { PushSwitch } from "@/components/notifications/push-switch";
import { ClosedDaysSection } from "@/components/settings/scheduling/closed-days-section";
import { GoogleRow } from "@/components/settings/scheduling/google-row";
import { useToastHost, type ShowOptions } from "@/components/settings/scheduling/toast-host";
import { NewLinkOffer } from "@/components/team/new-link-offer";
import { TeamScreen } from "@/components/team/team-screen";
import { useUnsavedGuard } from "@/hooks/use-unsaved-guard";

/**
 * Q160 (SYNTHETIC data): a save that throws is a failed save. No DOM in this repo, so React's hooks are replaced by a
 * slot store and each component is called as a function: its element tree is what the screen would draw.
 */
const h = vi.hoisted(() => ({
  slots: [] as unknown[],
  at: 0,
  act: {} as Record<string, Mock<(...args: unknown[]) => Promise<unknown>>>,
  notify: vi.fn(),
  order: [] as unknown[][],
}));
const act = (name: string) => (h.act[name] ??= vi.fn<(...args: unknown[]) => Promise<unknown>>(async () => ({ ok: true })));

vi.mock("react", async (original) => {
  const slot = (init: () => unknown) => {
    const k = h.at++;
    if (!(k in h.slots)) h.slots[k] = init();
    return k;
  };
  const useState = (init: unknown) => {
    const k = slot(() => (typeof init === "function" ? (init as () => unknown)() : init));
    return [h.slots[k], (v: unknown) => void (h.slots[k] = typeof v === "function" ? (v as (s: unknown) => unknown)(h.slots[k]) : v)];
  };
  return {
    ...(await original<typeof import("react")>()),
    useState,
    useRef: (init: unknown) => h.slots[slot(() => ({ current: init }))],
    useEffect: (fn: () => unknown) => void slot(() => (fn(), true)),
    useCallback: (fn: unknown) => fn,
    useMemo: (fn: () => unknown) => fn(),
    useId: () => "id",
    useContext: () => null,
    useTransition: () => [false, (fn: () => unknown) => void fn()],
  };
});

vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: () => {}, replace: () => {}, push: () => {} }) }));
vi.mock("@/components/app-shell/tenant-stamp", () => ({ useTenantStamp: () => "t1" }));
vi.mock("@/components/notifications/use-notice", () => ({ useNotice: () => ({ notify: h.notify, region: null }) }));
vi.mock("@/components/calls/notice-host", async (original) => ({ ...(await original<object>()), useNotify: () => h.notify }));
vi.mock("@/components/today/today-queue", () => ({ useTodayActions: () => null }));
vi.mock("@/lib/signals", () => ({ recordSignal: () => {} }));
vi.mock("@/lib/session", () => ({ sessionEnded: async () => false }));
vi.mock("@/modules/scheduling/actions", () => ({ addClosedDate: (i: unknown) => act("addClosedDate")(i), removeClosedDate: (i: unknown) => act("removeClosedDate")(i), countBookedVisits: (i: unknown) => act("countBookedVisits")(i) }));
vi.mock("@/modules/scheduling/connect-actions", () => ({ checkGoogleNow: vi.fn(), disconnectGoogle: vi.fn() }));
vi.mock("@/modules/team/actions", () => ({
  removeMember: (i: unknown) => act("removeMember")(i),
  restoreMember: (i: unknown) => act("restoreMember")(i),
  requestNewLink: (i: unknown) => act("requestNewLink")(i),
  changeMemberRole: vi.fn(),
  inviteMember: vi.fn(),
  resendInvitation: vi.fn(),
  cancelInvitation: vi.fn(),
}));
vi.mock("@/modules/notifications/actions", () => ({
  setEmailPref: (i: unknown) => act("setEmailPref")(i),
  setPushDetail: (i: unknown) => act("setPushDetail")(i),
  dismissNotification: (i: unknown) => act("dismissNotification")(i),
  restoreNotification: (i: unknown) => act("restoreNotification")(i),
  markRead: (i: unknown) => act("markRead")(i),
  markAllRead: (i: unknown) => act("markAllRead")(i),
  retryDelivery: vi.fn(),
  setTextAlerts: vi.fn(),
  startPhoneVerify: vi.fn(),
  confirmPhone: vi.fn(),
  setPushSubscription: vi.fn(),
}));
vi.mock("@/modules/calls/actions", () => ({ setFollowUp: (...i: unknown[]) => act("setFollowUp")(...i) }));
vi.mock("@/modules/calls/feedback-actions", () => ({ setCallFeedback: (i: unknown) => act("setCallFeedback")(i), withdrawCallFeedback: (i: unknown) => act("withdrawCallFeedback")(i) }));
vi.mock("@/components/notifications/push-browser", () => ({ browserApi: () => ({}), readPushEnv: () => ({}) }));
vi.mock("@/components/notifications/push-client", () => ({
  PUSH_COPY: {},
  disabledReason: () => null,
  syncOnLoad: async () => ({ on: true, showCaller: false }),
  currentEndpoint: async () => {
    throw new Error("offline");
  },
  turnOn: vi.fn(),
  turnOff: vi.fn(),
}));
const bell = vi.hoisted(() => ({ state: { loaded: true, unread: 1, items: [] as unknown[], timeZone: "UTC", tenantId: "t1" } }));
vi.mock("@/components/notifications/use-bell", () => ({
  announceAlertsChanged: () => {},
  useBell: () => ({ ...bell.state, refresh: async () => {}, patch: (fn: (s: typeof bell.state) => typeof bell.state) => void (bell.state = fn(bell.state)) }),
}));
vi.mock("@/modules/tenancy/context", () => ({ requireMembership: async () => ({ active: { tenantId: "t1", role: "owner" } }), requireRole: vi.fn() }));
vi.mock("@/lib/supabase/server", () => ({
  createClient: async () => {
    const q = {
      select: () => q,
      eq: () => q,
      is: () => q,
      order: (...a: unknown[]) => (h.order.push(a), q),
      limit: async () => ({ data: [], error: null }),
    };
    return { from: () => q };
  },
}));

beforeEach(() => {
  h.slots = [];
  h.act = {};
  h.order = [];
  h.notify.mockReset();
  vi.stubGlobal("document", { getElementById: () => null, querySelector: () => null, addEventListener: () => {}, removeEventListener: () => {}, visibilityState: "visible" });
});
afterEach(() => vi.unstubAllGlobals());

type El = ReactElement<Record<string, unknown> & { children?: ReactNode }>;
const draw = <T>(component: () => T): T => ((h.at = 0), component());
function all(node: unknown, pred: (el: El) => boolean): El[] {
  if (Array.isArray(node)) return node.flatMap((n) => all(n, pred));
  if (!node || typeof node !== "object" || !("props" in node)) return [];
  const el = node as El;
  return [...(pred(el) ? [el] : []), ...all(el.props.children, pred)];
}
const text = (node: unknown): string => {
  if (typeof node === "string" || typeof node === "number") return String(node);
  if (Array.isArray(node)) return node.map(text).join("");
  return node && typeof node === "object" && "props" in node ? text((node as El).props.children) : "";
};
const byProp = (tree: unknown, prop: string) => all(tree, (e) => typeof e.props[prop] === "function");
const button = (tree: unknown, label: string) => byProp(tree, "onClick").find((e) => text(e) === label || e.props["aria-label"] === label)!;
const toast = (tree: unknown) => all(tree, (e) => "toast" in e.props)[0]!;
const press = (el: El, prop = "onClick", ...args: unknown[]) => (el.props[prop] as (...a: unknown[]) => unknown)(...args);
const settle = () => new Promise((r) => setTimeout(r, 0));
const offline = (name: string) => act(name).mockRejectedValue(new Error("offline"));
const failureSaid = (words = "That change could not be saved. Try again.") => expect(h.notify).toHaveBeenCalledWith(words, { failure: true });

describe("a thrown request after the screen already changed", () => {
  it("closed day, Remove then Undo offline: the day stays off the list and it says so", async () => {
    let undo: (() => Promise<void>) | undefined;
    const show = vi.fn((_: string, o?: ShowOptions) => void (undo ??= o?.undo));
    const screen = () => draw(() => ClosedDaysSection({ closedDates: [{ id: "d1", day: "2027-01-18", reason: null }] as never, today: "2027-01-04", show }));
    act("removeClosedDate").mockResolvedValue({ ok: true, data: {} });
    press(button(screen(), "Remove Monday, January 18, 2027") ?? byProp(screen(), "onClick").at(-1)!);
    await settle();
    offline("addClosedDate");
    await undo!();
    expect(all(screen(), (e) => e.props["data-testid"] === "closed-2027-01-18")).toHaveLength(1); // still listed by the stale server list
    expect(show).toHaveBeenLastCalledWith("That did not save. Try again.", { failure: true });
  });

  it("closed day, add then Undo offline: it says so", async () => {
    let undo: (() => Promise<void>) | undefined;
    const show = vi.fn((_: string, o?: ShowOptions) => void (undo ??= o?.undo));
    const screen = () => draw(() => ClosedDaysSection({ closedDates: [], today: "2027-01-04", show }));
    act("countBookedVisits").mockResolvedValue({ ok: false });
    press(all(screen(), (e) => e.props.name === "day")[0]!, "onChange", { target: { value: "2027-01-18" } });
    await press(byProp(screen(), "onSubmit")[0]!, "onSubmit", { preventDefault: () => {} });
    offline("removeClosedDate");
    await undo!();
    expect(show).toHaveBeenLastCalledWith("That did not save. Try again.", { failure: true });
  });

  it("scheduling toast: a thrown Undo ends in a failure toast", async () => {
    const host = () => draw(() => useToastHost(() => {}));
    vi.stubGlobal("document", { activeElement: null });
    host().show("Saved.", { undo: async () => Promise.reject(new Error("offline")) });
    await press(toast(host().node), "onUndo");
    expect(toast(host().node).props.toast).toMatchObject({ kind: "failure", message: "That did not save. Try again." });
  });

  it("team: Undo of a removal offline ends in a failure toast", async () => {
    const members = [
      { userId: "u1", name: "Sam Owner", email: "sam@synthetic.test", role: "owner", active: true, isMe: true },
      { userId: "u2", name: "Ria Staff", email: "ria@synthetic.test", role: "staff", active: true, isMe: false },
    ];
    const screen = () => draw(() => TeamScreen({ canEdit: true, members: members as never, invitations: [] }));
    act("removeMember").mockResolvedValue({ ok: true, role: "staff" });
    press(button(screen(), "Remove Ria Staff"));
    press(button(screen(), "Remove"));
    await settle();
    offline("restoreMember");
    await press(toast(screen()), "onUndo");
    expect(toast(screen()).props.toast).toMatchObject({ kind: "failure", message: "That did not work. Try again." });
  });

  it("email switch: goes back and says it was not saved", async () => {
    const screen = () =>
      draw(() => NotificationSettings({ prefs: [{ kind: "urgent_call", email: false, sms: false }] as never, email: { address: null, connected: true }, isLead: true, senderState: "none", phone: null, pushKey: null }));
    offline("setEmailPref");
    const sw = () => all(screen(), (e) => typeof e.props.onCheckedChange === "function")[0]!;
    press(sw(), "onCheckedChange", true);
    await settle();
    expect(sw().props.checked).toBe(false);
    failureSaid();
  });

  const alert = { id: "n1", kind: "urgent_call", reason: null, occurrences: 1, callReason: null, read: false, urgent: true, createdAt: "2027-01-04T15:00:00.000Z", subjectType: "call", subjectId: "c1", contactId: null, visitAt: null, phoneE164: null };
  const alerts = () => draw(() => NotificationsScreen({ items: [alert] as never, truncated: false, trouble: null, filter: "all", timeZone: "UTC", nowIso: "2027-01-04T16:00:00.000Z" }));
  const rows = (tree: unknown) => all(tree, (e) => e.props["data-testid"] === "alert-row");
  const unreadRows = (tree: unknown) => all(tree, (e) => e.props.className === "sr-only" && text(e) === "Unread: ");

  it("Dismiss: the alert comes back", async () => {
    offline("dismissNotification");
    press(byProp(alerts(), "onClick").find((e) => String(e.props["aria-label"]).startsWith("Dismiss: "))!);
    await settle();
    expect(rows(alerts())).toHaveLength(1);
    failureSaid();
  });

  it("Mark all as read: the alert is unread again", async () => {
    offline("markAllRead");
    press(button(alerts(), "Mark all as read"));
    await settle();
    expect(unreadRows(alerts())).toHaveLength(1);
    failureSaid();
  });

  it("opening an alert: it is unread again", async () => {
    offline("markRead");
    press(byProp(alerts(), "onClick").find((e) => e.props.href)!);
    await settle();
    expect(unreadRows(alerts())).toHaveLength(1);
    failureSaid();
  });

  it("lock screen switch: goes back and says it was not saved", async () => {
    const screen = () => draw(() => PushSwitch({ pushKey: "key", notify: h.notify }));
    screen();
    await settle();
    const caller = () => all(screen(), (e) => e.props["aria-labelledby"] === "push-caller-label" && "checked" in e.props)[0]!;
    press(caller(), "onCheckedChange", true);
    await settle();
    expect(caller().props.checked).toBe(false);
    failureSaid();
  });

  it.each([
    ["markAllRead", "Mark all as read"],
    ["markRead", "open"],
  ])("bell, %s offline: the count comes back and the popover says so", async (name, how) => {
    bell.state = { ...bell.state, unread: 1, items: [alert] };
    const screen = () => draw(NotificationBell);
    offline(name);
    press(how === "open" ? byProp(screen(), "onClick").find((e) => e.props.href)! : button(screen(), how));
    await settle();
    expect(bell.state.unread).toBe(1);
    expect(all(screen(), (e) => e.props.role === "alert").map(text)).toEqual(["That change could not be saved. Try again."]);
  });
});

describe("a failure message is marked as a failure", () => {
  it("Mark done on the call page", async () => {
    offline("setFollowUp");
    const screen = draw(() => CallActions({ callId: "c1", followUpStatus: "needs_action", needsYou: true, callerE164: null, withheld: true, label: "x" }));
    press(button(screen, "Mark done"));
    await settle();
    failureSaid();
  });

  it("call feedback", async () => {
    offline("withdrawCallFeedback");
    press(button(draw(() => CallFeedback({ callId: "c1", mine: "other" as never })), "Remove"));
    await settle();
    failureSaid("That did not save. Try again.");
  });

  it("the call page's toast stays and is announced", () => {
    const host = () => draw(() => CallNoticeHost({ children: null }));
    press({ props: host().props } as El, "value", "That change could not be saved. Try again.", { failure: true });
    expect(toast(host()).props.toast).toMatchObject({ kind: "failure" });
  });
});

describe("Google leftover link", () => {
  it("opens the day in the business's time zone, not the UTC day", () => {
    const tree = draw(() =>
      GoogleRow({
        person: { id: "s1", name: "Alice" } as never,
        connection: null,
        configured: true,
        isOwner: true,
        missingVisits: 0,
        sharedWith: [],
        accountSharedWith: [],
        leftovers: [{ appointmentId: "a1", startsAt: "2027-01-10T02:00:00.000Z", staffId: "s1", staffName: "Alice", accountEmail: null, problem: "removed_in_google", seenStartsAt: null, seenEndsAt: null }],
        nowIso: "2027-01-04T16:00:00.000Z",
        timeZone: "America/Chicago",
        show: () => {},
      }),
    );
    expect(all(tree, (e) => typeof e.props.href === "string")[0]!.props.href).toContain("date=2027-01-09");
  });
});

describe("Send me a new link", () => {
  it("offline: says it could not be sent and can be pressed again", async () => {
    const screen = () => draw(() => NewLinkOffer({ invitationId: "i1" }));
    offline("requestNewLink");
    await Promise.resolve(press(byProp(screen(), "onClick")[0]!)).catch(() => {});
    expect(byProp(screen(), "onClick")[0]!.props.disabled).toBe(false);
    expect(text(screen())).toContain("Your request could not be sent. Try again.");
    expect(text(screen())).not.toContain("on its way");
  });
});

describe("unsaved text and links inside the app", () => {
  type Link = { href: string; target?: string; download?: boolean };
  const here = "https://app.test/customers?c=1";
  /** One page with `guards` dirty forms; returns a click on a link and whether it was stopped. */
  function page(answer: boolean, guards = 1) {
    const listeners: ((e: unknown) => void)[] = [];
    const confirm = vi.fn(() => answer);
    vi.stubGlobal("window", {
      confirm,
      location: new URL(here),
      addEventListener: (type: string, fn: (e: unknown) => void) => void (type === "click" && listeners.push(fn)),
      removeEventListener: () => {},
    });
    for (let i = 0; i < guards; i++) draw(() => ((h.at = 10 + i), useUnsavedGuard(true)));
    const click = (link: Link, keys: object = {}) => {
      let stopped = false;
      const a = { href: new URL(link.href, here).href, target: link.target ?? "", hasAttribute: () => Boolean(link.download) };
      const e = { button: 0, target: { closest: () => a }, preventDefault: () => (stopped = true), stopPropagation: () => {}, ...keys };
      listeners.forEach((fn) => fn(e));
      return stopped;
    };
    return { click, confirm };
  }

  it("asks, and No keeps the person on the page", () => {
    const { click, confirm } = page(false);
    expect(click({ href: "/calls" })).toBe(true);
    expect(confirm).toHaveBeenCalledWith("Leave this page? What you typed is not saved.");
  });

  it("asks once with two forms, whatever the answer", () => {
    for (const answer of [false, true]) {
      h.slots = [];
      const { click, confirm } = page(answer, 2);
      expect(click({ href: "/calls" })).toBe(!answer);
      expect(confirm).toHaveBeenCalledTimes(1);
    }
  });

  it("does not ask for a new tab, a download, the same page, a phone link or another site", () => {
    const { click, confirm } = page(false);
    click({ href: "/calls", target: "_blank" });
    click({ href: "/calls" }, { ctrlKey: true });
    click({ href: "/calls" }, { button: 1 });
    click({ href: "/api/exports/calls", download: true });
    click({ href: "#main-content" });
    click({ href: "tel:+15550100100" });
    click({ href: "https://elsewhere.test/x" });
    expect(confirm).not.toHaveBeenCalled();
  });
});

describe("New visit customer list", () => {
  it("takes the most recently active customers first", async () => {
    await customerChoices();
    expect(h.order).toEqual([["last_activity_at", { ascending: false }]]);
  });
});
