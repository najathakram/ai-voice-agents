import { expect, test, type Page } from "@playwright/test";
import { expectNoSeriousA11yViolations, resetFollowUp, signIn } from "./helpers";
import { loadWorld } from "./world";

const world = loadWorld();
type Project = "desktop" | "mobile";

/** Never assert the exact headline number: both projects share the tenant (L-006). */
const HEADLINE = /callers? needs? you|all caught up/;

const own = (info: { project: { name: string } }) => world.todayCallIds[info.project.name as Project];
// Streamed (Suspense) pages briefly hold a hidden copy of the content, so match visible elements only.
const visible = { visible: true } as const;
const card = (page: Page, id: string) => page.locator(`[data-queue-card="${id}"]`).filter(visible);
// The status element is the always-mounted wrapper: empty when there is no toast.
const toast = (page: Page) => page.getByRole("status");
const focusIsBody = (page: Page) => page.evaluate(() => document.activeElement === document.body);
const tabLink = (page: Page, name: RegExp) => page.getByRole("navigation", { name: "Show calls" }).getByRole("link", { name });

/** The id of the call the Call details pane shows (empty while it is loading) and of the highlighted card. */
const paneCallId = (page: Page) =>
  page.evaluate(
    () =>
      [...document.querySelectorAll<HTMLElement>('[role="region"][aria-label="Call details"] [data-call-id]')]
        .find((el) => !el.closest("[hidden]"))
        ?.getAttribute("data-call-id") ?? "",
  );
const selectedCardId = (page: Page) =>
  page.evaluate(() => document.querySelector('[data-queue-card] a[aria-current="true"]')?.id.replace("queue-link-", "") ?? "");

/** The pane shows the call the highlighted card names, and the URL agrees when it names one. Waits out loading. */
async function expectPaneMatchesSelection(page: Page, id?: string) {
  await expect.poll(() => paneCallId(page)).not.toBe("");
  const pane = await paneCallId(page);
  expect(pane).toBe(await selectedCardId(page));
  if (id) expect(pane).toBe(id);
  const urlCall = new URL(page.url()).searchParams.get("call");
  if (urlCall) expect(pane).toBe(urlCall);
}

test.beforeEach(async ({ page }, info) => {
  await resetFollowUp(own(info));
  await signIn(page, world.ownerA);
});

/** Steps shared by T3 and T8: the card is listed, Done removes it, Undo brings it back. */
async function doneThenUndo(page: Page, id: string) {
  await page.goto("/");
  await expect(page.getByRole("heading", { level: 1, name: HEADLINE })).toBeVisible();
  const c = card(page, id);
  await expect(c).toBeVisible();
  await expect(c).toContainText("Not sorted yet, take a look");
  await c.getByRole("button", { name: /^Mark call from .* done$/ }).click();
  await expect(c).toHaveCount(0);
  await expect(toast(page)).toContainText("Marked done.");
  await toast(page).getByRole("button", { name: "Undo" }).click();
  // Focus moves to the page heading before the toast unmounts, never to <body>.
  expect(await focusIsBody(page)).toBe(false);
  await expect(toast(page)).toContainText("Put back.");
  await expect(card(page, id)).toBeVisible();
  // The pointer still rests on the toast (hover pauses its timer) and the toast can cover the next target.
  await toast(page).getByRole("button", { name: "Dismiss" }).click();
  await expect(toast(page)).toBeEmpty();
}

test("today flow: done, undo, handled, reopen", async ({ page }, info) => {
  const id = own(info);
  await doneThenUndo(page, id);

  await card(page, id).getByRole("button", { name: /^Mark call from .* done$/ }).click();
  await expect(card(page, id)).toHaveCount(0);
  await expect(toast(page)).toContainText("Marked done.");

  await tabLink(page, /^Handled/).click();
  await expect(page).toHaveURL(/tab=handled/);
  await expect(card(page, id)).toBeVisible();
  await expectPaneMatchesSelection(page);
  await page.locator(`#queue-link-${id}`).filter(visible).click();
  await expect(page).toHaveURL(new RegExp(`call=${id}`));
  await expectPaneMatchesSelection(page, id);
  const details = page.getByRole("region", { name: "Call details" });
  await details.getByRole("button", { name: "Reopen" }).click();
  await expect(toast(page)).toContainText("Moved to Needs you.");
  await expect(page).not.toHaveURL(/call=/);

  await tabLink(page, /^Needs you/).click();
  await expect(card(page, id)).toContainText("Flagged for follow-up");
});

test("dismissing the toast with the keyboard keeps focus on the page", async ({ page }, info) => {
  await page.goto("/");
  await expect(page.getByRole("heading", { level: 1, name: HEADLINE })).toBeVisible();
  const c = card(page, own(info));
  await c.getByRole("button", { name: /^Mark call from .* done$/ }).click();
  await expect(toast(page)).toContainText("Marked done.");
  await toast(page).getByRole("button", { name: "Dismiss" }).focus();
  await page.keyboard.press("Enter");
  await expect(toast(page)).toBeEmpty();
  expect(await focusIsBody(page)).toBe(false);
});

test("reduced motion: done and undo still work", async ({ page }, info) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await doneThenUndo(page, own(info));
});

test("search spans tabs and can be cleared", async ({ page }) => {
  await page.goto("/");
  await expect(page.getByRole("heading", { level: 1, name: HEADLINE })).toBeVisible();
  await page.getByLabel("Search by caller number").fill("0222");
  await page.getByRole("button", { name: "Search" }).click();
  await expect(page).toHaveURL(/q=0222/);
  const cards = page.locator("[data-queue-card]").filter(visible);
  await expect(cards).toHaveCount(1);
  await expect(cards.first()).toContainText("(555) 010-0222");
  await expect(cards.first()).toContainText("Booked");
  await expect(page.getByText("1 match in all calls").filter(visible)).toBeVisible();
  await page.getByRole("link", { name: "Clear search" }).click();
  await expect(page).not.toHaveURL(/q=/);
  await expect(tabLink(page, /^Needs you/)).toHaveAttribute("aria-current", "page");
});

test("detail: desktop shows it beside the list, mobile replaces the list", async ({ page }, info) => {
  const id = own(info);
  await page.goto("/?tab=all");
  await expect(page.getByRole("heading", { level: 1, name: HEADLINE })).toBeVisible();
  await page.locator(`#queue-link-${id}`).filter(visible).click();
  await expect(page).toHaveURL(new RegExp(`call=${id}`));
  await expectPaneMatchesSelection(page, id);
  const details = page.getByRole("region", { name: "Call details" });
  await expect(details.getByText("Hi, my roof is leaking.").filter(visible)).toBeVisible();
  if (info.project.name === "desktop") {
    await expect(card(page, id)).toBeVisible();
  } else {
    await expect(card(page, id)).toHaveCount(0);
    await page.getByRole("link", { name: "Back to Today" }).click();
    await expect(page).not.toHaveURL(/call=/);
    await expect(card(page, id)).toBeVisible();
  }
});

test("withheld caller has no call back link", async ({ page }) => {
  await page.goto(`/?tab=all&call=${world.withheldCallId}`);
  const details = page.getByRole("region", { name: "Call details" });
  await expect(details.getByText("Caller ID was withheld, so there is no number to call back.").filter(visible)).toBeVisible();
  await expect(details.getByRole("link", { name: "Call back" })).toHaveCount(0);
});

test("another business's calls never appear on Today", async ({ page }) => {
  for (const url of ["/", "/?tab=handled", "/?tab=all", "/?q=0777"]) {
    await page.goto(url);
    await expect(page.getByRole("heading", { level: 1, name: HEADLINE })).toBeVisible();
    await expect(page.getByText("(555) 010-0777")).toHaveCount(0);
  }
  await expect(page.getByText("No calls match that number.").filter(visible)).toBeVisible();
});

test("today has no serious accessibility violations", async ({ page }, info) => {
  const heading = page.getByRole("heading", { level: 1, name: HEADLINE });
  await page.goto("/");
  await expect(heading).toBeVisible();
  await expect(card(page, own(info))).toBeVisible();
  await expectNoSeriousA11yViolations(page);

  await page.goto(`/?tab=all&call=${own(info)}`);
  await expect(heading).toBeVisible();
  await expect(page.getByRole("region", { name: "Call details" }).getByText("Hi, my roof is leaking.").filter(visible)).toBeVisible();
  await expectNoSeriousA11yViolations(page);

  await page.goto("/?q=999999");
  await expect(page.getByText("No calls match that number.").filter(visible)).toBeVisible();
  await expectNoSeriousA11yViolations(page);
});
