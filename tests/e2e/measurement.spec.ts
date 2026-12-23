import { expect, test, type Page } from "@playwright/test";
import { randomUUID } from "node:crypto";
import { expectNoSeriousA11yViolations, hydrated, resetFeedback, signalsSince, signIn } from "./helpers";
import { loadWorld, serviceClient } from "./world";

const world = loadWorld();
const m = world.measure;
type Project = "desktop" | "mobile";
const who = (info: { project: { name: string } }) => info.project.name as Project;
const visible = { visible: true } as const;
const status = (page: Page) => page.getByRole("status");
const focusIsBody = (page: Page) => page.evaluate(() => document.activeElement === document.body);

test.beforeEach(async ({ page }, info) => {
  await resetFeedback(m.feedbackCallIds[who(info)]);
  await signIn(page, m.users[who(info)]);
});

test("something was wrong: give, change, remove and undo on the call page, by keyboard, with axe", async ({ page }, info) => {
  const callId = m.feedbackCallIds[who(info)];
  await page.goto(`/calls/${callId}`);
  const open = page.getByRole("button", { name: "Report a problem with this call" });
  await expect(open).toBeVisible();
  await expect(status(page)).toBeEmpty();
  await expectNoSeriousA11yViolations(page);

  // Keyboard: Enter opens the list and puts focus on the first reason; Escape closes and returns focus to the button.
  await open.focus();
  await page.keyboard.press("Enter");
  const list = page.getByRole("group", { name: "What went wrong with this call" });
  await expect(list).toBeVisible();
  await expect(list.getByRole("button")).toHaveCount(8); // seven reasons and Cancel
  await expect(list.getByRole("button", { name: "It gave wrong information" })).toBeFocused();
  await expectNoSeriousA11yViolations(page);
  await page.keyboard.press("Escape");
  await expect(list).toHaveCount(0);
  await expect(open).toBeFocused();

  // Choose with the keyboard: Enter on a reason saves, focus lands on Change (never on <body>).
  await page.keyboard.press("Enter");
  await list.getByRole("button", { name: "It gave a wrong price" }).focus();
  await page.keyboard.press("Enter");
  await expect(page.getByText("You said:")).toBeVisible();
  await expect(page.getByText("It gave a wrong price", { exact: true })).toBeVisible();
  await expect(status(page)).toContainText("Saved. This call is marked for follow-up.");
  await expect(page.getByRole("button", { name: "Change" })).toBeFocused();
  await expect(page.getByText("Why it is here: Marked wrong: It gave a wrong price").filter(visible)).toBeVisible();
  await expectNoSeriousA11yViolations(page);

  // Change it.
  await page.getByRole("button", { name: "Change" }).click();
  await list.getByRole("button", { name: "The booking went wrong" }).click();
  await expect(page.getByText("The booking went wrong", { exact: true })).toBeVisible();
  await expect(status(page)).toContainText("Changed what you said.");

  // Remove, then Undo brings the same words back.
  await page.getByRole("button", { name: "Remove" }).click();
  await expect(status(page)).toContainText("Feedback removed.");
  await expect(page.getByRole("button", { name: "Report a problem with this call" })).toBeVisible();
  await status(page).getByRole("button", { name: "Undo" }).click();
  await expect(page.getByText("The booking went wrong", { exact: true })).toBeVisible();
  await expect(status(page)).toContainText("Put back.");
  expect(await focusIsBody(page)).toBe(false);

  // The database agrees: one live row, the call needs a person.
  const db = serviceClient();
  const live = await db.from("call_feedback").select("reason").eq("call_id", callId).is("withdrawn_at", null);
  expect(live.data).toEqual([{ reason: "booking_problem" }]);
  const call = await db.from("calls").select("follow_up_status").eq("id", callId).single();
  expect(call.data?.follow_up_status).toBe("needs_action");
  await expectNoSeriousA11yViolations(page);
});

test("today: feedback shows as the card's need line, and Done then Undo records an undo signal", async ({ page }, info) => {
  const callId = m.feedbackCallIds[who(info)];
  const user = m.users[who(info)];
  const since = new Date();
  await page.goto(`/?call=${callId}`);
  const details = page.getByRole("region", { name: "Call details" });
  await details.getByRole("button", { name: "Report a problem with this call" }).click();
  await page.getByRole("group", { name: "What went wrong with this call" }).getByRole("button", { name: "It promised something we do not do" }).click();
  await expect(details.getByText("It promised something we do not do", { exact: true })).toBeVisible();
  await expect(status(page)).toContainText("Saved. This call is marked for follow-up.");
  // Desktop shows the list beside the detail, so the card carries the need line; on a phone the detail replaces the list.
  await expect(details.getByText("Why it is here: Marked wrong: It promised something we do not do")).toBeVisible();
  const card = page.locator(`[data-queue-card="${callId}"]`).filter(visible);
  if (who(info) === "desktop") await expect(card).toContainText("Marked wrong: It promised something we do not do");

  // Mark it done (card on desktop, detail on a phone), then Undo from the toast: one aggregate undo signal, no ids.
  if (who(info) === "desktop") await card.getByRole("button", { name: /^Mark call from .* done$/ }).click();
  else await details.getByRole("button", { name: "Mark done" }).click();
  await expect(status(page)).toContainText("Marked done.");
  await status(page).getByRole("button", { name: "Undo" }).click();
  await expect(status(page)).toContainText("Put back.");
  await expect.poll(async () => (await signalsSince(user.userId, since)).map((s) => `${s.signal}|${s.area}|${s.action}`)).toContain("undo_used|today|call.undo");
  expect(await focusIsBody(page)).toBe(false);
});

test("Q160: today: feedback that cannot reach the server says so in an alert", async ({ page }, info) => {
  await page.goto(`/?call=${m.feedbackCallIds[who(info)]}`);
  const open = page.getByRole("region", { name: "Call details" }).getByRole("button", { name: "Report a problem with this call" });
  await hydrated(page, open);
  await open.click();
  await page.route("**/*", (route) => (route.request().method() === "POST" ? route.abort() : route.fallback()));
  await page.getByRole("group", { name: "What went wrong with this call" }).getByRole("button", { name: "Something else" }).click();
  await expect(page.getByRole("alert").filter({ hasText: "That did not save. Try again." })).toBeVisible();
});

test("a failed save says so and records a save_failed signal", async ({ page }, info) => {
  const user = m.users[who(info)];
  const since = new Date();
  // A call that is deleted while its page is open: the save cannot succeed.
  const db = serviceClient();
  const made = await db
    .from("calls")
    .insert({ tenant_id: m.tenantId, provider_conversation_id: `e2e-gone-${randomUUID()}`, caller_e164: "+15550102198", status: "completed", disposition: "info_only", summary: "Synthetic call." })
    .select("id")
    .single();
  if (made.error) throw new Error(made.error.message);
  await page.goto(`/calls/${made.data.id}`);
  await expect(page.getByRole("button", { name: "Report a problem with this call" })).toBeVisible();
  await db.from("calls").delete().eq("id", made.data.id);
  await page.getByRole("button", { name: "Report a problem with this call" }).click();
  await page.getByRole("group", { name: "What went wrong with this call" }).getByRole("button", { name: "Something else" }).click();
  await expect(status(page)).toContainText("Someone else changed this");
  await expect.poll(async () => (await signalsSince(user.userId, since)).map((s) => `${s.signal}|${s.area}|${s.action}`)).toContain("save_failed|calls|call.feedback");
  // Nothing about the call, the caller or what was typed is in the row.
  const rows = await db.from("usage_signals").select("*").eq("user_id", user.userId).eq("action", "call.feedback");
  for (const row of rows.data ?? []) expect(Object.keys(row).sort()).toEqual(["action", "area", "created_at", "id", "signal", "tenant_id", "user_id"]);
});

test("calls outcome filter: chips, URL, one outcome each, help text, empty state, keyboard and axe", async ({ page }) => {
  await page.goto("/calls");
  await expect(page.getByRole("heading", { name: "Calls" })).toBeVisible();
  const nav = page.getByRole("navigation", { name: "Filter calls by outcome" });
  await expect(nav.getByRole("link")).toHaveText([
    "All calls", "Needs you", "Done", "Booked", "Waiting on a booking", "Lead", "Call back",
    "Transferred", "Questions only", "Hung up", "Spam", "Not sorted yet",
  ]);
  await expect(nav.getByRole("link", { name: "All calls" })).toHaveAttribute("aria-current", "page");
  const main = page.locator("main").filter({ visible: true });
  const num = (n: string) => main.getByRole("link", { name: new RegExp(n.replace(/[()]/g, "\\$&")) }).filter(visible);

  await nav.getByRole("link", { name: "Booked", exact: true }).click();
  await expect(page).toHaveURL(/outcome=booked/);
  await expect(nav.getByRole("link", { name: "Booked", exact: true })).toHaveAttribute("aria-current", "page");
  await expect(num("(555) 010-2101")).toBeVisible();
  await expect(num("(555) 010-2102")).toHaveCount(0); // the lead
  await expectNoSeriousA11yViolations(page);

  await nav.getByRole("link", { name: "Spam" }).click();
  await expect(num("(555) 010-2107")).toBeVisible();
  await expect(num("(555) 010-2101")).toHaveCount(0);

  await nav.getByRole("link", { name: "Transferred" }).click();
  await expect(num("(555) 010-2104")).toBeVisible();
  await expect(page.getByText("We passed the call to you. We cannot see whether it was answered.")).toBeVisible();
  await expectNoSeriousA11yViolations(page);

  // Needs you is the triage rule: the lead, the call back and the unsorted call, not the booked one.
  await nav.getByRole("link", { name: "Needs you" }).click();
  await expect(num("(555) 010-2102")).toBeVisible();
  await expect(num("(555) 010-2103")).toBeVisible();
  await expect(num("(555) 010-2108")).toBeVisible();
  await expect(num("(555) 010-2101")).toHaveCount(0);
  // The old URL still selects the same chip.
  await page.goto("/calls?needs=1");
  await expect(nav.getByRole("link", { name: "Needs you" })).toHaveAttribute("aria-current", "page");

  // An outcome nobody has: the empty state names the filter and offers a way out.
  await page.goto("/calls");
  await nav.getByRole("link", { name: "Waiting on a booking" }).click();
  await expect(page).toHaveURL(/outcome=booking_pending/);
  await expect(page.getByRole("main").getByText('No calls under "Waiting on a booking"')).toBeVisible();
  await expect(page.getByText('The "Waiting on a booking" filter is on.')).toBeVisible();
  await expectNoSeriousA11yViolations(page);

  // Keyboard path: Tab reaches the link, Enter follows it, "Show all calls" clears the filter.
  await page.getByRole("link", { name: "Show all calls" }).focus();
  await page.keyboard.press("Enter");
  await expect(page).toHaveURL(/\/calls$/);
  await expect(nav.getByRole("link", { name: "All calls" })).toHaveAttribute("aria-current", "page");
  await nav.getByRole("link", { name: "Hung up" }).focus();
  await page.keyboard.press("Enter");
  await expect(page).toHaveURL(/outcome=abandoned/);
  expect(await focusIsBody(page)).toBe(false);
  // A number search keeps the chip.
  await page.getByLabel("Name or number").fill("010 2106");
  await page.getByRole("button", { name: "Search" }).click();
  await expect(page).toHaveURL(/outcome=abandoned/);
  await expect(num("(555) 010-2106")).toBeVisible();
});
