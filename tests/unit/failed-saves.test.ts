import type { ReactElement, ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi, type Mock } from "vitest";
import { customerChoices } from "@/app/(app)/appointments/actions";
import { CallActions } from "@/components/calls/call-actions";
import { CallFeedback } from "@/components/calls/call-feedback";
import { CallNoticeHost } from "@/components/calls/notice-host";
import { History } from "@/components/customers/history";
import { JobCard } from "@/components/customers/job-card";
import { BusinessSettingsForm } from "@/components/settings/business-settings";
import { ReceptionistScreen, Wording } from "@/components/settings/receptionist/receptionist-screen";
import { HoursSection } from "@/components/settings/scheduling/hours-section";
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
  rows: [] as unknown[],
  guards: [] as boolean[],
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
    useTransition: () => {
      const k = slot(() => false);
      const start = (fn: () => unknown) => {
        const r = fn();
        if (!(r instanceof Promise)) return;
        h.slots[k] = true;
        const done = () => void (h.slots[k] = false);
        void r.then(done, done);
      };
      return [h.slots[k], start];
    },
    useOptimistic: (s: unknown) => [s, () => {}],
  };
});
vi.mock("@/hooks/use-unsaved-guard", async (original) => {
  const real = (await original<typeof import("@/hooks/use-unsaved-guard")>()).useUnsavedGuard;
  return { useUnsavedGuard: (dirty: boolean) => (h.guards.push(dirty), real(dirty)) };
});
vi.mock("@/components/customers/context", () => ({ useCustomerActions: () => ({ perform: () => act("perform")(), ownVersions: {}, openJob: () => {}, focusHeading: () => {} }) }));
vi.mock("@/modules/customers/actions", () => ({}));
vi.mock("@/modules/settings/actions", () => ({ saveBusinessSettings: (i: unknown) => act("saveBusinessSettings")(i) }));
vi.mock("@/modules/receptionist/agent-actions", () => ({ saveWording: (i: unknown) => act("saveWording")(i), saveFaq: (i: unknown) => act("saveFaq")(i), removeFaq: (i: unknown) => act("removeFaq")(i), publishKnowledge: () => act("publishKnowledge")(), saveTransfer: (i: unknown) => act("saveTransfer")(i) }));
vi.mock("@/components/settings/receptionist/publish-section", () => ({ PublishSection: () => null }));

vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: () => {}, replace: () => {}, push: () => {} }) }));
vi.mock("@/components/app-shell/tenant-stamp", () => ({ useTenantStamp: () => "t1" }));
vi.mock("@/components/notifications/use-notice", () => ({ useNotice: () => ({ notify: h.notify, region: null }) }));
vi.mock("@/components/calls/notice-host", async (original) => ({ ...(await original<object>()), useNotify: () => h.notify }));
vi.mock("@/components/today/today-queue", () => ({ useTodayActions: () => null }));
vi.mock("@/lib/signals", () => ({ recordSignal: () => {} }));
vi.mock("@/lib/session", () => ({ sessionEnded: async () => false }));
vi.mock("@/modules/scheduling/actions", () => ({ setBusinessHours: (i: unknown) => act("setBusinessHours")(i), addClosedDate: (i: unknown) => act("addClosedDate")(i), removeClosedDate: (i: unknown) => act("removeClosedDate")(i), countBookedVisits: (i: unknown) => act("countBookedVisits")(i) }));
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
      limit: async () => ({ data: h.rows, error: null }),
    };
    return { from: () => q };
  },
}));

beforeEach(() => {
  h.slots = [];
  h.act = {};
  h.order = [];
  h.rows = [];
  h.guards = [];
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

/** Requests that stay open until the test ends them. */
function held(name: string) {
  const calls: { resolve: (v: unknown) => void; reject: (e: Error) => void }[] = [];
  act(name).mockImplementation(() => new Promise((resolve, reject) => void calls.push({ resolve, reject })));
  return calls;
}
const switches = (tree: unknown) => all(tree, (e) => typeof e.props.onCheckedChange === "function");

describe("one save at a time per switch", () => {
  const prefs = [{ kind: "urgent_call", email: false, sms: false }, { kind: "new_job", email: false, sms: false }];
  const screen = () => draw(() => NotificationSettings({ prefs: prefs as never, email: { address: null, connected: true }, isLead: true, senderState: "none", phone: null, pushKey: null }));
  const sw = (i = 0) => switches(screen())[i]!;

  it("email: two quick taps offline end as the server has it; the other switch still works", async () => {
    const calls = held("setEmailPref");
    press(sw(), "onCheckedChange", true);
    const whileSaving = sw().props;
    press(sw(), "onCheckedChange", false);
    press(sw(1), "onCheckedChange", true);
    const sent = calls.length;
    calls.forEach((c) => c.reject(new Error("offline")));
    await settle();
    expect(sw().props.checked).toBe(false);
    expect(sent).toBe(2);
    // Not `disabled`: the keyboard focus stays on the switch.
    expect(whileSaving.busy).toBe(true);
    expect(whileSaving.disabled).toBeFalsy();
    expect(sw().props.busy).toBeFalsy();
  });

  it("email: Undo while that switch saves does not send a second change", async () => {
    press(sw(), "onCheckedChange", true);
    await settle();
    const { undo } = h.notify.mock.calls[0]![1] as { undo: () => Promise<boolean> };
    const calls = held("setEmailPref");
    press(sw(), "onCheckedChange", false);
    const back = undo();
    const sent = calls.length;
    calls.forEach((c) => c.resolve({ ok: true }));
    expect(await back).toBe(false);
    expect(sent).toBe(1);
  });

  it("lock screen: two quick taps offline end off", async () => {
    const push = () => draw(() => PushSwitch({ pushKey: "key", notify: h.notify }));
    push();
    await settle();
    const caller = () => switches(push()).find((e) => e.props["aria-labelledby"] === "push-caller-label")!;
    press(caller(), "onCheckedChange", true);
    const whileSaving = caller().props;
    press(caller(), "onCheckedChange", false);
    await settle();
    expect(caller().props.checked).toBe(false);
    expect(whileSaving.busy).toBe(true);
    expect(caller().props.busy).toBeFalsy();
  });
});

describe("Q150: the greeting form", () => {
  const stored = { greeting: "Hi", hasDraft: false };
  beforeEach(() => void Object.assign(stored, { greeting: "Hi", hasDraft: false }));
  const form = () => () =>
    draw(() => Wording({ isOwner: false, baseId: "row", hasDraft: stored.hasDraft, wording: { greeting: stored.greeting, recordingNotice: "This call may be recorded.", problems: [] }, revision: 1 }));
  const field = (tree: unknown) => byProp(tree, "onChange")[0]!.props.value;
  const saveButton = (tree: unknown) => all(tree, (e) => e.props.type === "submit")[0];

  it("sends no notice with a greeting, and keeps what is typed while the save runs", async () => {
    const screen = form();
    typeIn(screen(), () => true, "Hello");
    const calls = held("saveWording");
    submit(screen());
    expect(saveButton(screen())).toBeDefined();
    typeIn(screen(), () => true, "Hello there");
    calls[0]!.resolve({ ok: true });
    await settle();
    expect((h.act.saveWording!.mock.calls[0]![0] as { recordingNotice?: string }).recordingNotice).toBeUndefined();
    expect(field(screen())).toBe("Hello there");
  });

  it("has no Save button and sends nothing until something changes", () => {
    const screen = form();
    expect(saveButton(screen())).toBeUndefined();
    submit(screen());
    expect(h.act.saveWording).toBeUndefined();
  });
});

describe("Q180: the greeting card", () => {
  const stored = { greeting: "Hi", hasDraft: false };
  beforeEach(() => void Object.assign(stored, { greeting: "Hi", hasDraft: false }));
  const screen = () => draw(() => Wording({ isOwner: true, baseId: "row", hasDraft: stored.hasDraft, wording: { greeting: stored.greeting, recordingNotice: "", problems: [] }, revision: 1 }));
  const status = (tree: unknown) => all(tree, (e) => "statusRef" in e.props)[0]!.props as { status: { text: string } | null; statusRef: { current: unknown } };
  const save = async () => {
    typeIn(screen(), () => true, "Hello");
    submit(screen());
    await settle();
  };

  it("drops Saved as a draft once the draft is approved", async () => {
    await save();
    stored.hasDraft = true;
    expect(status(screen()).status!.text).toContain("Saved as a draft.");
    stored.hasDraft = false;
    screen();
    expect(status(screen()).status).toBeNull();
  });

  it("sends the row on screen, and none when the greeting changed under the typed one", async () => {
    await save();
    typeIn(screen(), () => true, "Hello again");
    stored.greeting = "Somebody else's words";
    submit(screen());
    await settle();
    expect(h.act.saveWording!.mock.calls.map((c) => (c[0] as { baseId: string | null }).baseId)).toEqual(["row", null]);
  });

  it("saves a notice typed first and then the greeting", async () => {
    const refused = () =>
      draw(() => Wording({ isOwner: true, baseId: "row", hasDraft: false, wording: { greeting: "Hi", recordingNotice: "Off.", problems: [{ field: "recordingNotice", code: "recording_notice", message: "m" }] }, revision: 1 }));
    typeIn(refused(), (e) => e.props.value === "Off.", "This call is recorded.");
    typeIn(refused(), (e) => e.props.value === "Hi", "Hello");
    submit(refused());
    await settle();
    expect(h.act.saveWording).toHaveBeenCalledWith(expect.objectContaining({ greeting: "Hello", recordingNotice: "This call is recorded.", baseId: "row" }));
  });

  it("still names no row after another key, once the greeting changed under the typed one", async () => {
    typeIn(screen(), () => true, "Hello");
    stored.greeting = "Somebody else's words";
    typeIn(screen(), () => true, "Hello!");
    submit(screen());
    await settle();
    expect(h.act.saveWording).toHaveBeenCalledWith(expect.objectContaining({ greeting: "Hello!", baseId: null }));
  });

  it("Use the standard notice sends the row on screen", async () => {
    const { PublishSection } = await vi.importActual<typeof import("@/components/settings/receptionist/publish-section")>("@/components/settings/receptionist/publish-section");
    const opening = { text: "Hi. Ours.", state: "approved" as const, greeting: "Hi.", ownNotice: true };
    const view = { missing: "agent" as const, unfinished: null, live: null, hasChanges: false, hasKnowledge: true, canRollBack: false, transfer: null };
    press(button(draw(() => PublishSection({ isOwner: true, view, timezone: "UTC", opening, revision: 1, baseId: "row" })), "Use the standard notice"));
    await settle();
    expect(h.act.saveWording).toHaveBeenCalledWith(expect.objectContaining({ greeting: "Hi.", recordingNotice: "", baseId: "row" }));
  });

  it.each([
    ["was lost to the page", "body", 1],
    ["sits on the disabled button", "disabled", 1],
    ["was moved on with Tab", "link", 0],
  ])("moves focus to the status line only when focus %s", async (_, at, times) => {
    const body = { matches: () => false };
    vi.stubGlobal("document", { body, activeElement: at === "body" ? body : { matches: () => at === "disabled" } });
    const focus = vi.fn();
    status(screen()).statusRef.current = { focus };
    await save();
    expect(focus).toHaveBeenCalledTimes(times);
  });
});

describe("Q180: a question typed while the stored facts change", () => {
  type Props = { faqs: { id: string; question: string; answer: string }[] };
  const faq = { id: "a", question: "Open Sundays?", answer: "No." };
  let props: Props;
  let body: El;
  const screen = () => inner({ ...body, props: { ...body.props, ...props } } as El, 200);
  const click = (name: string) => press(byProp(screen(), "onClick").find((e) => text(e) === name || e.props["aria-label"] === name)!);
  const answer = () => byProp(screen(), "onChange").find((e) => e.props.maxLength === 600);
  const sent = () => (h.act.saveFaq!.mock.calls[0]![0] as { baseId: string | null }).baseId;
  beforeEach(() => {
    props = { faqs: [faq] };
    body = part(inner(part(receptionist(), "Faqs")), "FaqBody");
  });

  it("is not remounted by a new revision", () => expect(body.key).toBeNull());

  it("keeps a new question and saves it on the row now shown", async () => {
    click("Add a question");
    typeIn(screen(), (e) => e.props.maxLength === 600, "Typed");
    props = { faqs: [] };
    expect(answer()!.props.value).toBe("Typed");
    submit(screen());
    await settle();
    expect(sent()).toBe("row");
  });

  it("keeps typed text over a changed question, and names no row when saving it", async () => {
    click("Edit: Open Sundays?");
    typeIn(screen(), (e) => e.props.maxLength === 600, "Typed");
    props = { faqs: [{ ...faq, answer: "Yes." }] };
    expect(answer()!.props.value).toBe("Typed");
    submit(screen());
    await settle();
    expect(sent()).toBeNull();
  });

  it("closes an untouched form whose question changed", () => {
    click("Edit: Open Sundays?");
    props = { faqs: [{ ...faq, answer: "Yes." }] };
    screen();
    expect(answer()).toBeUndefined();
  });

  it("sends the row on screen with a Remove", async () => {
    click("Remove: Open Sundays?");
    await settle();
    expect(h.act.removeFaq).toHaveBeenCalledWith(expect.objectContaining({ id: "a", baseId: "row" }));
  });

  it("closes the form when the typed text is dropped to remove a question", async () => {
    click("Add a question");
    typeIn(screen(), (e) => e.props.maxLength === 600, "Typed");
    click("Remove: Open Sundays?");
    press(all(screen(), (e) => "discard" in e.props)[0]!, "discard");
    await settle();
    expect(answer()).toBeUndefined();
  });
});

const part = (tree: unknown, name: string) => all(tree, (e) => typeof e.type === "function" && (e.type as { name: string }).name === name)[0]!;
/** Draws a child component found in a parent's tree, in its own range of state slots. */
const inner = (el: El, at = 100) => ((h.at = at), (el.type as (p: unknown) => unknown)(el.props));
const typeIn = (tree: unknown, pick: (e: El) => boolean, value: string) => press(byProp(tree, "onChange").find(pick)!, "onChange", { target: { value, checked: true } });
const submit = (tree: unknown) => press(byProp(tree, "onSubmit")[0]!, "onSubmit", { preventDefault: () => {} });

type Form = { screen: () => unknown; edit: () => void; save: string; ok: unknown; saved?: () => void };
const receptionist = () =>
  draw(() => ReceptionistScreen({ isOwner: true, faqs: [], hasDraft: false, isLive: false, knowledgeReadable: true, wording: null, opening: null, prices: [], transfer: null, today: "2027-01-04", publish: null, timezone: "UTC", revision: 1, draftId: null, baseId: "row" } as never));
const jobCard = (job: object) => draw(() => JobCard({ contactId: "c1", contactTitle: "x", job: job as never, openJobs: [], today: "2027-01-04", members: [] }));
const synthetic = { id: "l1", version: 1, stage: "new", nextStep: null as string | null, nextStepDue: null, scope: null, siteAddress: null, timeline: null, budgetNote: null, assignedUserId: null, source: null, started: "today" };
const note = () => draw(() => History({ contactId: "c1", leadId: null, history: [{ id: "h1", kind: "note", body: "old", when: "today", canChange: true }] as never }));

const forms: [string, () => Form][] = [
  [
    "opening hours",
    () => {
      const screen = () => draw(() => HoursSection({ hours: [], timezoneLabel: "UTC", show: () => {} }));
      return { screen, edit: () => typeIn(screen(), (e) => e.props.type === "checkbox", "on"), save: "setBusinessHours", ok: { ok: true, data: { previous: [] } } };
    },
  ],
  [
    "greeting",
    () => {
      const screen = () => draw(() => Wording({ isOwner: true, baseId: "row", hasDraft: false, wording: { greeting: "Hi", recordingNotice: "", problems: [{ field: "greeting", message: "m" }] } as never, revision: 1 }));
      return { screen, edit: () => typeIn(screen(), () => true, "Hello"), save: "saveWording", ok: { ok: true } };
    },
  ],
  [
    "question and answer",
    () => {
      const screen = () => inner(part(inner(part(receptionist(), "Faqs")), "FaqBody"), 200);
      const edit = () => {
        press(byProp(screen(), "onClick").find((e) => text(e) === "Add a question")!);
        typeIn(screen(), (e) => e.props.maxLength === 200, "Do you take walk-ins?");
      };
      return { screen, edit, save: "saveFaq", ok: { ok: true } };
    },
  ],
  [
    "transfer number",
    () => {
      const screen = () => inner(part(receptionist(), "Transfer"));
      return { screen, edit: () => typeIn(screen(), (e) => e.props.inputMode === "tel", "+15125550190"), save: "saveTransfer", ok: { ok: true } };
    },
  ],
  [
    "business",
    () => {
      const settings = { name: "Acme", timezone: "UTC", voicemailDisplay: "", voicemailNumber: null, updatedAt: "1", timezoneLabel: "UTC" };
      const screen = () => inner(part(draw(() => BusinessSettingsForm({ canEdit: true, settings: settings as never })), "Editor"));
      return { screen, edit: () => typeIn(screen(), (e) => e.props.name === "name", "Acme Two"), save: "saveBusinessSettings", ok: { ok: true, updatedAt: "2", changed: ["name"], previous: null } };
    },
  ],
  [
    "job details",
    () => {
      const body = () => inner(part(jobCard(synthetic), "JobBody"));
      const screen = () => {
        const form = part(body(), "DetailsForm");
        return form ? inner(form, 200) : null;
      };
      const edit = () => {
        press(all(body(), (e) => e.props.id === "edit-job-details")[0]!);
        typeIn(screen(), (e) => e.props.id === "job-scope", "New roof");
      };
      return { screen, edit, save: "perform", ok: { ok: true, version: 2 } };
    },
  ],
  [
    "next step",
    () => {
      let job = synthetic;
      const screen = () => inner(part(inner(part(jobCard(job), "JobBody")), "NextStepForm"), 200);
      return { screen, edit: () => typeIn(screen(), (e) => e.props.id === "next-step-text", "Call back"), save: "perform", ok: { ok: true, version: 2 }, saved: () => void (job = { ...job, version: 2, nextStep: "Call back" }) };
    },
  ],
  [
    "new note",
    () => {
      const screen = () => inner(part(note(), "AddNote"));
      return { screen, edit: () => typeIn(screen(), () => true, "Typed note"), save: "perform", ok: { ok: true } };
    },
  ],
  [
    "edited note",
    () => {
      const screen = () => inner(part(note(), "NoteItem"));
      const edit = () => {
        press(byProp(screen(), "onClick").find((e) => text(e).startsWith("Edit"))!);
        typeIn(screen(), () => true, "new words");
      };
      return { screen, edit, save: "perform", ok: { ok: true } };
    },
  ],
];

describe("typed text is guarded until the save has succeeded", () => {
  it.each(forms)("%s", async (_, make) => {
    const form = make();
    form.screen();
    form.edit();
    const calls = held(form.save);
    submit(form.screen());
    form.screen();
    expect(calls).toHaveLength(1);
    expect(h.guards.at(-1)).toBe(true);
    h.guards = [];
    calls[0]!.resolve(form.ok);
    await settle();
    form.saved?.();
    form.screen();
    form.screen();
    // A closed form draws no guard at all.
    expect(h.guards.at(-1) ?? false).toBe(false);
  });
});

describe("Mark all as read", () => {
  it("offline: an alert opened and saved before stays read", async () => {
    const two = [1, 2].map((n) => ({ id: `n${n}`, kind: "urgent_call", reason: null, occurrences: 1, callReason: null, read: false, urgent: true, createdAt: "2027-01-04T15:00:00.000Z", subjectType: "call", subjectId: "c1", contactId: null, visitAt: null, phoneE164: null }));
    const screen = () => draw(() => NotificationsScreen({ items: two as never, truncated: false, trouble: null, filter: "all", timeZone: "UTC", nowIso: "2027-01-04T16:00:00.000Z" }));
    press(byProp(screen(), "onClick").find((e) => e.props.href)!);
    await settle();
    offline("markAllRead");
    press(button(screen(), "Mark all as read"));
    await settle();
    expect(all(screen(), (e) => e.props.className === "sr-only" && text(e) === "Unread: ")).toHaveLength(1);
  });
});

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
  it("takes the most recently active customers and shows them A to Z", async () => {
    h.rows = [{ id: "2", name: "Zed", phone_e164: null }, { id: "1", name: "Amy", phone_e164: null }];
    const r = await customerChoices();
    expect(h.order).toEqual([["last_activity_at", { ascending: false }]]);
    expect(r.ok && r.customers.map((c) => c.label)).toEqual(["Amy", "Zed"]);
  });
});
