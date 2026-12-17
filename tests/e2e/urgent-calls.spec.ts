import { expect, test } from "./fixtures";
import { expectNoSeriousA11yViolations, signIn } from "./helpers";
import { loadWorld } from "./world";

/** Q66: an urgent call shows the line "Urgent call. Call them back now." on Today and comes first there until it is handled; Calls and the call page show "Urgent" as a word badge, and the call page also says why it is there. */
const world = loadWorld();
const visible = { visible: true } as const;

test("an urgent call is badged everywhere and first on Today until someone handles it", async ({ page, mine }) => {
  const minutesAgo = (m: number) => new Date(Date.now() - m * 60_000).toISOString();
  // The urgent call is older, and was otherwise answered ("info only"): only its urgency makes it need a person.
  const urgent = await mine.call({ caller_e164: mine.phone(5), urgency: "urgent", disposition: "info_only", summary: "Caller reported a gas smell.", started_at: minutesAgo(90) });
  await mine.call({ caller_e164: mine.phone(6), disposition: "callback_requested", summary: "Wants a quote.", started_at: minutesAgo(5) });
  const digits = mine.phone(5).slice(-4);

  await signIn(page, world.ownerA);
  await page.goto("/");
  // Another worker may have an urgent call of its own on top: this worker's urgent card comes before its own newer, normal one.
  const cards = page.getByRole("list", { name: "Calls" }).filter(visible).getByRole("listitem");
  const mineUrgent = cards.filter({ hasText: digits });
  const mineNormal = cards.filter({ hasText: mine.phone(6).slice(-4) });
  await expect(mineUrgent).toContainText("Urgent call. Call them back now.");
  await expect(mineNormal).toBeVisible();
  const [ua, na] = [await mineUrgent.boundingBox(), await mineNormal.boundingBox()];
  expect(ua!.y).toBeLessThan(na!.y);
  // Nothing that is not urgent sits above an urgent card.
  await expect(cards.first()).toContainText("Urgent call. Call them back now.");
  await expectNoSeriousA11yViolations(page);

  await page.goto(`/calls?q=${mine.phone(5).slice(-7)}`);
  await expect(page.locator("main").getByText("Urgent", { exact: true }).filter(visible).first()).toBeVisible();

  await page.goto(`/calls/${urgent}`);
  await expect(page.locator("main").getByText("Urgent", { exact: true }).filter(visible).first()).toBeVisible();
  await expect(page.getByText("Why it is here: Urgent call. Call them back now.").filter(visible)).toBeVisible();
  await page.getByRole("button", { name: "Mark done" }).click();
  await expect(page.getByRole("status")).toContainText("Marked as done.");
  // Handled: the call page drops the badge, as Today and Calls do.
  await page.goto(`/calls/${urgent}`);
  await expect(page.getByRole("heading").first()).toBeVisible();
  await expect(page.locator("main").getByText("Urgent", { exact: true }).filter(visible)).toHaveCount(0);

  // Handled: it leaves the needs list and sorts like any other call.
  await page.goto("/");
  await expect(page.getByRole("list", { name: "Calls" }).filter(visible).getByRole("listitem").filter({ hasText: digits })).toHaveCount(0);
});
