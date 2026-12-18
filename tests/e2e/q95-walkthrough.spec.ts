import { expect, test } from "./fixtures";
import { signIn } from "./helpers";
import { loadWorld } from "./world";

/**
 * Q95 walkthrough bugs and Q96 UX Top-10 that need no data of their own beyond the worker's calls (L-042). Runs at 1440 and 390.
 * Staff are the world's staff A; the owner is owner A. Items that live in a larger spec (receptionist, team, calendar, customers,
 * keys, notifications, stale tab) are tested in that spec.
 */
const world = loadWorld();
const visible = { visible: true } as const;
const STAFF_LINE = "Prices and settings are changed by an owner or manager.";

test("Q96 F01: a Today card and the call page are headed by the customer's name, with the number second", async ({ page, mine }) => {
  const number = mine.phone(2);
  const customerId = await mine.customer("Omar Ali Walkthrough", number);
  const callId = await mine.call({ caller_e164: number, contact_id: customerId, disposition: "callback_requested", summary: "Asked for a call back about a quote." });
  await signIn(page, world.ownerA);
  await page.goto("/");
  const card = page.locator(`[data-queue-card]`).filter({ hasText: "Omar Ali Walkthrough" }).filter(visible).first();
  await expect(card).toBeVisible();
  const link = card.locator("a[id^='queue-link-']").first();
  await expect(link).toContainText("Omar Ali Walkthrough");
  await expect(card).toContainText(number.slice(-4)); // the number is still on the card, second
  const text = (await card.innerText()).replace(/\s+/g, " ");
  expect(text.indexOf("Omar Ali Walkthrough")).toBeLessThan(text.indexOf(number.slice(-4)));

  await page.goto(`/calls/${callId}`);
  await expect(page.getByRole("heading", { level: 1, name: "Omar Ali Walkthrough" })).toBeVisible();
  await expect(page.locator("[data-call-heading]").locator("xpath=following-sibling::p[1]")).toContainText(number.slice(-4));
  // POL06: the why-line is the card's dot and words, not a coloured bar.
  const why = page.locator("p").filter({ hasText: /^Why it is here:/ }).first();
  await expect(why).toBeVisible();
  await expect(why).not.toHaveClass(/bg-warning-soft/);
});

test("Q96 F01: a caller with no customer record is still headed by the number", async ({ page, mine }) => {
  const callId = await mine.call({ caller_e164: mine.phone(3) });
  await signIn(page, world.ownerA);
  await page.goto(`/calls/${callId}`);
  await expect(page.getByRole("heading", { level: 1 })).toContainText(mine.phone(3).slice(-4));
});

test("Q95 B6: staff opening Setup get the permission sentence and a way out, not four steps they cannot open", async ({ page }) => {
  await signIn(page, world.staffA);
  await page.goto("/setup");
  const gate = page.getByTestId("setup-permission-state");
  await expect(gate).toContainText("Only owners and managers can change settings.");
  await gate.getByRole("link", { name: "Go to Today" }).click();
  await expect(page).toHaveURL(/localhost:\d+\/(\?.*)?$/);
  await page.goto("/setup");
  await expect(page.getByRole("link", { name: /Connect|Set up|Open/ }).filter(visible)).toHaveCount(0);
});

test("Q96 F22: staff are told once who changes prices and settings", async ({ page }, info) => {
  await signIn(page, world.staffA);
  if (info.project.name === "mobile") {
    await page.getByRole("button", { name: "More" }).click();
    await expect(page.getByRole("dialog").getByText(STAFF_LINE)).toBeVisible();
  } else {
    await expect(page.getByText(STAFF_LINE).filter(visible)).toBeVisible();
  }
});

test("Q96 F22: an owner is not shown the staff line", async ({ page }, info) => {
  await signIn(page, world.ownerA);
  if (info.project.name === "mobile") {
    await page.getByRole("button", { name: "More" }).click();
    await expect(page.getByRole("dialog").getByRole("button", { name: /Sign out/ })).toBeVisible();
  }
  await expect(page.getByText(STAFF_LINE)).toHaveCount(0);
});
