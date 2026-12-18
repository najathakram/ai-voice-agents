import { randomUUID } from "node:crypto";
import { expect, test, type Browser, type BrowserContext, type Page } from "@playwright/test";
import { expectNoSeriousA11yViolations, memberClient, signInWithForm } from "./helpers";
import { createMemberSessionCreds, loadWorld, serviceClient } from "./world";

/**
 * S4 B3 screens: the bell, the Alerts page, alert settings and the owner phone proof.
 * Written for CI (a browser and a local database); it was not run on the build machine.
 *
 * Isolation (L-006, L-026): each project makes its own owner and staff member (two form sign-ins per project, L-021,
 * reused through saved cookies) and seeds its own rows, so other specs and the other project never change what is
 * checked. Counts are relative to what the test itself seeded: triggers can add alerts for any owner at any time.
 * The platform text sender is global to a database. In CI each project has its own runner and database; on one
 * machine both projects share it, so the sender is touched by ONE test, in the desktop project only, which puts it back.
 */
const world = loadWorld();
const PHONE = "(512) 555-0143";

type Creds = { email: string; password: string; userId: string };
const cookiesByUser = new Map<string, Awaited<ReturnType<BrowserContext["cookies"]>>>();

/** Signs in through the form once per member, then reuses the cookies. */
async function signInAs(browser: Browser, page: Page, creds: Creds) {
  let cookies = cookiesByUser.get(creds.userId);
  if (!cookies) {
    const ctx = await browser.newContext();
    const p = await ctx.newPage();
    await signInWithForm(p, creds);
    cookies = await ctx.cookies();
    cookiesByUser.set(creds.userId, cookies);
    await ctx.close();
  }
  await page.context().addCookies(cookies);
}

type Kind = "usage_80" | "usage_100" | "payment_failed" | "call_needs_you" | "new_job";

async function seedAlert(userId: string, kind: Kind, subject: { type: "system" | "call" | "lead"; id?: string } = { type: "system" }) {
  const db = serviceClient();
  const event = await db
    .from("notification_events")
    .insert({ tenant_id: world.alpha.tenantId, kind, subject_type: subject.type, subject_id: subject.id ?? null, dedupe_key: `e2e:${randomUUID()}` })
    .select("id")
    .single();
  if (event.error) throw event.error;
  const note = await db.from("notifications").insert({ tenant_id: world.alpha.tenantId, event_id: event.data.id, user_id: userId });
  if (note.error) throw note.error;
  return event.data.id as string;
}

const LINE = {
  usage_80: "You have used most of this month's plan",
  usage_100: "You have used all of this month's plan",
  payment_failed: "A payment did not go through",
  call_needs_you: "A call needs you",
  new_job: "A new job came in",
} as const;

async function setPlatformSender(state: "ready" | "not_set_up") {
  const patch = state === "ready" ? { state, messaging_service_sid: "MGe2e0000000000000000", spanish_keywords_set: true } : { state, messaging_service_sid: null, spanish_keywords_set: false };
  const { error } = await serviceClient().from("text_senders").update(patch).eq("scope", "platform");
  if (error) throw error;
}

test.describe("alerts", () => {
  test.describe.configure({ mode: "serial" });
  let owner: Creds;
  let staff: Creds;

  test.beforeAll(async ({}, info) => {
    const db = serviceClient();
    owner = await createMemberSessionCreds(db, world.alpha.tenantId, "owner", `Olive Alerts ${info.project.name}`);
    staff = await createMemberSessionCreds(db, world.alpha.tenantId, "staff", `Sam Alerts ${info.project.name}`);
    await seedAlert(owner.userId, "usage_100");
    await seedAlert(owner.userId, "payment_failed");
    await seedAlert(staff.userId, "usage_80");
  });

  test("bell shows a count and the latest alerts, and Mark all as read clears it", async ({ browser, page }, info) => {
    await signInAs(browser, page, owner);
    await page.goto("/");
    if (info.project.name === "mobile") {
      // On a phone the bell is a tab in the bottom bar that opens the Alerts page.
      const tab = page.getByTestId("bell-mobile").filter({ visible: true });
      await expect(tab).toHaveAttribute("aria-label", /^Alerts \d+\+? unread$/);
      await tab.click();
      await expect(page).toHaveURL(/\/notifications$/);
      await expect(page.getByRole("heading", { level: 1, name: "Alerts" })).toBeVisible();
      return;
    }
    const bell = page.getByTestId("bell").filter({ visible: true });
    await expect(bell).toHaveAttribute("aria-label", /^Alerts \d+\+? unread$/);
    await expect(bell.getByTestId("bell-count")).toBeVisible();
    await bell.click();
    const pop = page.getByTestId("bell-popover").filter({ visible: true });
    await expect(pop.getByText(LINE.payment_failed)).toBeVisible();
    await expect(pop.getByText(LINE.usage_100)).toBeVisible();
    await pop.getByRole("button", { name: "Mark all as read" }).click();
    await expect(page.getByTestId("bell-status").first()).toHaveText("No unread alerts");
    await expect(bell.getByTestId("bell-count")).toHaveCount(0);
    // Escape closes the popover and returns focus to the bell.
    await page.keyboard.press("Escape");
    await expect(pop).toHaveCount(0);
    await expect(bell).toBeFocused();
  });

  test("a row opens its call and marks itself read", async ({ browser, page }, info) => {
    const callId = world.aCallIds[info.project.name as "desktop" | "mobile"];
    await seedAlert(owner.userId, "call_needs_you", { type: "call", id: callId });
    await signInAs(browser, page, owner);
    await page.goto("/notifications?filter=unread");
    const row = page.getByTestId("alert-row").filter({ visible: true }).filter({ hasText: LINE.call_needs_you });
    await expect(row).toHaveCount(1);
    await row.getByRole("link").first().click();
    await expect(page).toHaveURL(new RegExp(`/calls/${callId}$`));
    await page.goto("/notifications?filter=unread");
    await expect(page.getByTestId("alert-row").filter({ hasText: LINE.call_needs_you })).toHaveCount(0);
  });

  test("a new job alert opens the customer of that job (Q84)", async ({ browser, page }, info) => {
    const db = serviceClient();
    const contact = await db.from("contacts").insert({ tenant_id: world.alpha.tenantId, name: `Jo Alerts ${info.project.name}` }).select("id").single();
    if (contact.error) throw contact.error;
    const lead = await db.from("leads").insert({ tenant_id: world.alpha.tenantId, contact_id: contact.data.id, scope: "Leaking gutter" }).select("id").single();
    if (lead.error) throw lead.error;
    await seedAlert(owner.userId, "new_job", { type: "lead", id: lead.data.id });
    await signInAs(browser, page, owner);
    await page.goto("/notifications?filter=unread");
    await page.getByTestId("alert-row").filter({ visible: true }).filter({ hasText: LINE.new_job }).getByRole("link").first().click();
    await expect(page).toHaveURL(new RegExp(`/customers\\?c=${contact.data.id}&j=${lead.data.id}$`));
  });

  test("an alert about a system matter opens the Alerts page", async ({ browser, page }) => {
    await seedAlert(owner.userId, "usage_80");
    await signInAs(browser, page, owner);
    await page.goto("/notifications?filter=unread");
    await page.getByTestId("alert-row").filter({ visible: true }).filter({ hasText: LINE.usage_80 }).getByRole("link").first().click();
    await expect(page).toHaveURL(/\/notifications$/);
  });

  test("dismiss shows an Undo that brings the alert back", async ({ browser, page }) => {
    await signInAs(browser, page, owner);
    await page.goto("/notifications");
    const row = page.getByTestId("alert-row").filter({ visible: true }).filter({ hasText: LINE.payment_failed });
    await expect(row).toHaveCount(1);
    await row.getByRole("button", { name: /^Dismiss/ }).click();
    await expect(row).toHaveCount(0);
    await expect(page.getByRole("status")).toContainText("Alert dismissed.");
    await page.getByRole("button", { name: "Undo" }).click();
    await expect(page.getByRole("status")).toContainText("Put back.");
    await expect(page.getByTestId("alert-row").filter({ hasText: LINE.payment_failed })).toHaveCount(1);
    await page.reload();
    await expect(page.getByTestId("alert-row").filter({ hasText: LINE.payment_failed })).toHaveCount(1);
  });

  test("staff see only their own alerts, no trouble section, and one email switch", async ({ browser, page }) => {
    await signInAs(browser, page, staff);
    await page.goto("/notifications");
    await expect(page.getByTestId("alert-row").filter({ hasText: LINE.usage_80 })).toHaveCount(1);
    await expect(page.getByText(LINE.payment_failed)).toHaveCount(0);
    await expect(page.getByTestId("could-not-deliver")).toHaveCount(0);
    await page.goto("/settings/notifications");
    await expect(page.getByText("Text and push alerts are for owners and managers.").filter({ visible: true })).toBeVisible();
    await expect(page.getByRole("switch", { name: "Text me about urgent calls" })).toHaveCount(0);
    // Staff are only sent the jobs assigned to them, so only that kind is listed.
    await expect(page.getByRole("switch")).toHaveCount(1);
    // P61: push alerts are for owners and managers only.
    await expect(page.getByRole("heading", { name: "Push alerts" })).toHaveCount(0);
    await expect(page.getByRole("switch", { name: "Alerts on this device" })).toHaveCount(0);
  });

  test("push alerts: an owner sees the section, the switch is off and disabled, and the line under it says why", async ({ browser, page }) => {
    await signInAs(browser, page, owner);
    await page.goto("/settings/notifications");
    await expect(page.getByRole("heading", { name: "Push alerts" })).toBeVisible();
    const sw = page.getByRole("switch", { name: "Alerts on this device" });
    await expect(sw).toHaveAttribute("aria-checked", "false");
    await expect(sw).toBeDisabled();
    // The test environment has no push key, so the first reason applies (no iPhone or browser reason can come before it).
    await expect(page.getByTestId("push-reason")).toHaveText("Push alerts are not set up yet.");
    await expect(page.getByRole("switch", { name: "Show who called on the lock screen" })).toHaveCount(0);
    await expectNoSeriousA11yViolations(page);
  });

  test("another business cannot read or change these alerts", async () => {
    // A signed-in member of business B asks the database directly for business A's rows: nothing comes back, and a
    // mark-as-read for A's rows changes nothing.
    const b = await memberClient(world.ownerB);
    const own = await serviceClient().from("notifications").select("id").eq("user_id", owner.userId).eq("tenant_id", world.alpha.tenantId);
    const ids = (own.data ?? []).map((r) => r.id as string);
    expect(ids.length).toBeGreaterThan(0);
    const read = await b.from("notifications").select("id").in("id", ids);
    expect(read.data ?? []).toHaveLength(0);
    const mark = await b.rpc("notification_mark_read", { p_tenant_id: world.alpha.tenantId, p_ids: ids });
    expect(mark.data === 0 || mark.data === null || mark.error !== null).toBe(true);
    const still = await serviceClient().from("notifications").select("id").in("id", ids).is("dismissed_at", null);
    expect((still.data ?? []).length).toBe(ids.length);
  });

  test("Try again on a page left open past the alert's age is refused: the button goes and the line shows", async ({ browser, page }, info) => {
    const db = serviceClient();
    const mine = await createMemberSessionCreds(db, world.alpha.tenantId, "owner", `Olive Late ${info.project.name}`);
    const hoursAgo = (h: number) => new Date(Date.now() - h * 3_600_000).toISOString();
    const event = await db.from("notification_events").insert({ tenant_id: world.alpha.tenantId, kind: "ingest_delayed", subject_type: "system", dedupe_key: `e2e:${randomUUID()}` }).select("id").single();
    if (event.error) throw event.error;
    const note = await db.from("notifications").insert({ tenant_id: world.alpha.tenantId, event_id: event.data.id, user_id: mine.userId, created_at: hoursAgo(23.9) }).select("id").single();
    if (note.error) throw note.error;
    const delivery = await db
      .from("notification_deliveries")
      .insert({ tenant_id: world.alpha.tenantId, notification_id: note.data.id, user_id: mine.userId, channel: "email", status: "failed", created_at: hoursAgo(23.9) })
      .select("id")
      .single();
    if (delivery.error) throw delivery.error;

    await signInAs(browser, page, mine);
    await page.goto("/notifications");
    const trouble = page.getByTestId("could-not-deliver").filter({ visible: true });
    await expect(trouble.getByText("Calls are arriving late")).toBeVisible();
    const again = trouble.getByRole("button", { name: "Try again" });
    await expect(again).toBeVisible();
    await expect(trouble.getByText("Too old to send again.")).toHaveCount(0);

    // The page stays open while the alert passes 24 hours; the database now refuses, and the screen says so.
    const aged = await db.from("notifications").update({ created_at: hoursAgo(24.5) }).eq("id", note.data.id);
    if (aged.error) throw aged.error;
    await again.click();
    const line = trouble.getByText("Too old to send again.").filter({ visible: true });
    await expect(line).toBeVisible();
    await expect(line).toBeFocused(); // the pressed button is gone: focus moved to the line, not lost
    await expect(trouble.getByRole("button", { name: "Try again" })).toHaveCount(0);
    const after = await db.from("notification_deliveries").select("status").eq("id", delivery.data.id).single();
    expect(after.data?.status).toBe("failed");
  });

  test("settings: honest email status and one switch per kind with Undo", async ({ browser, page }) => {
    await signInAs(browser, page, owner);
    await page.goto("/settings/notifications");
    await expect(page.getByRole("heading", { level: 1, name: "Alert settings" })).toBeVisible();
    await expect(page.getByTestId("email-status").filter({ visible: true })).toContainText("Not connected yet");
    await expect(page.getByText("If a text cannot reach you, we email you instead.").filter({ visible: true })).toBeVisible();
    for (const jargon of [/10DLC/i, /campaign/i, /messaging service/i]) await expect(page.locator("main").filter({ visible: true })).not.toContainText(jargon);
    const sw = page.getByRole("switch", { name: "A payment did not go through" });
    const before = await sw.getAttribute("aria-checked");
    await sw.click();
    await expect(sw).toHaveAttribute("aria-checked", before === "true" ? "false" : "true");
    await expect(page.getByRole("status")).toContainText("A payment did not go through: email");
    await page.getByRole("button", { name: "Undo" }).click();
    await expect(page.getByRole("status")).toContainText("Put back.");
    await expect(sw).toHaveAttribute("aria-checked", before ?? "false");
    await expectNoSeriousA11yViolations(page);
  });

  test("texts: not set up, then a bad number, a wrong code, the 30 second wait and a good code", async ({ browser, page }, info) => {
    test.skip(info.project.name !== "desktop", "the sender is global: only the desktop project touches it"); // tamper-ok: shared sender row, one Playwright project owns it
    await signInAs(browser, page, owner);
    await page.goto("/settings/notifications");
    const text = page.getByRole("switch", { name: "Text me about urgent calls" });
    await expect(text).toBeDisabled();
    await expect(page.getByTestId("sender-status").filter({ visible: true })).toHaveText("Texts not set up yet");

    await setPlatformSender("ready");
    try {
      await page.reload();
      await expect(page.getByTestId("sender-status").filter({ visible: true })).toHaveText("Texts on");
      await expect(text).toBeEnabled();
      await text.click();
      const alertIn = page.getByTestId("text-alerts").filter({ visible: true }).getByRole("alert");

      await page.getByLabel("Mobile number for texts").filter({ visible: true }).fill("12345");
      await page.getByRole("button", { name: "Send code" }).click();
      await expect(alertIn).toContainText("That number cannot get texts. Check it, or use a mobile number.");

      await page.getByLabel("Mobile number for texts").filter({ visible: true }).fill(PHONE);
      await page.getByRole("button", { name: "Send code" }).click();
      await expect(page.getByLabel("6 digit code").filter({ visible: true })).toBeVisible();
      await expect(page.getByText("Texts stay off until you enter the code.").filter({ visible: true })).toBeVisible();
      await expect(page.getByRole("button", { name: "Send a new code" })).toBeDisabled();
      await expect(page.getByTestId("resend-wait").filter({ visible: true })).toContainText("You can ask for a new code in");

      await page.getByLabel("6 digit code").filter({ visible: true }).fill("000000");
      await page.getByRole("button", { name: "Check code" }).click();
      await expect(alertIn).toContainText("That code is not right. 4 tries left.");

      // The worker sends the code; here it is read from the outbox the worker reads.
      const { data, error } = await serviceClient()
        .from("notification_deliveries")
        .select("verify_code")
        .eq("user_id", owner.userId)
        .eq("kind", "verify_code")
        .not("verify_code", "is", null)
        .limit(1)
        .maybeSingle();
      if (error || !data?.verify_code) throw new Error("no code waiting in the outbox");
      await page.getByLabel("6 digit code").filter({ visible: true }).fill(data.verify_code as string);
      await page.getByRole("button", { name: "Check code" }).click();
      await expect(page.getByRole("status")).toContainText("Text alerts are on.");
      await expect(text).toBeChecked();
      await expect(page.getByText(/Texts go to/).filter({ visible: true })).toContainText("(512) 555-0143");
      await expectNoSeriousA11yViolations(page);

      // Changing the number and cancelling leaves texts off: the database holds the new number as unverified.
      // The good code went out under 30 seconds ago, and a new code inside that wait is refused (texts then rightly
      // stay on), so move the last send back past the wait first.
      const rewind = await serviceClient()
        .from("member_text_phones")
        .update({ code_sent_at: new Date(Date.now() - 60_000).toISOString() })
        .eq("user_id", owner.userId)
        .eq("tenant_id", world.alpha.tenantId);
      if (rewind.error) throw new Error("could not move the last code back");
      await page.getByRole("button", { name: "Change number" }).click();
      await page.getByLabel("Mobile number for texts").filter({ visible: true }).fill("(512) 555-0144");
      await page.getByRole("button", { name: "Send code" }).click();
      await expect(page.getByLabel("6 digit code").filter({ visible: true })).toBeVisible();
      await page.getByRole("button", { name: "Cancel" }).click();
      await expect(text).not.toBeChecked();
      await expect(page.getByText(/Texts go to/)).toHaveCount(0);
    } finally {
      await setPlatformSender("not_set_up");
    }
  });

  test("texts: a send after the session ended says so and keeps the number (Q65)", async ({ browser, page }, info) => {
    test.skip(info.project.name !== "desktop", "the sender is global: only the desktop project touches it"); // tamper-ok: shared sender row, one Playwright project owns it
    await signInAs(browser, page, owner);
    await setPlatformSender("ready");
    try {
      await page.goto("/settings/notifications");
      const text = page.getByRole("switch", { name: "Text me about urgent calls" });
      await expect(text).toBeEnabled();
      await text.click();
      const number = page.getByLabel("Mobile number for texts").filter({ visible: true });
      await number.fill(PHONE);
      await page.context().clearCookies();
      await page.getByRole("button", { name: "Send code" }).click();
      await expect(page.getByTestId("text-alerts").filter({ visible: true }).getByRole("alert")).toContainText("You have been signed out");
      await expect(page.getByRole("button", { name: "Send code" })).toBeEnabled();
      await expect(number).toHaveValue(PHONE);
    } finally {
      await setPlatformSender("not_set_up");
    }
  });

  test("keyboard reaches the bell and Alerts has no serious accessibility problems", async ({ browser, page }, info) => {
    await signInAs(browser, page, owner);
    await page.goto("/notifications");
    await expect(page.getByRole("heading", { level: 1, name: "Alerts" })).toBeVisible();
    await expectNoSeriousA11yViolations(page);
    if (info.project.name === "mobile") {
      const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
      expect(overflow).toBeLessThanOrEqual(0);
      return;
    }
    await page.getByTestId("bell").filter({ visible: true }).focus();
    await page.keyboard.press("Enter");
    await expect(page.getByTestId("bell-popover").filter({ visible: true })).toBeVisible();
    await page.keyboard.press("Tab");
    await expect(page.getByTestId("bell-popover").filter({ visible: true }).locator(":focus")).toHaveCount(1);
    await page.keyboard.press("Escape");
    await expect(page.getByTestId("bell").filter({ visible: true })).toBeFocused();
  });
});
