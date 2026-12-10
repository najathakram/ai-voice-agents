import { expect, test, type Page } from "@playwright/test";
import { expectNoSeriousA11yViolations, resetFollowUp, signIn } from "./helpers";
import { loadWorld, serviceClient } from "./world";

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

// ---------------------------------------------------------------------------------------------------------------
// Bug batch 1, Today job (A1, A10, A2). Every call here is this project's own (global-setup: transferCallIds, groupCallIds).

const ownTransfer = (info: { project: { name: string } }) => world.transferCallIds[info.project.name as Project];
const ownGroup = (info: { project: { name: string } }) => world.groupCallIds[info.project.name as Project];
const followUp = async (ids: string[]) => {
  const { data, error } = await serviceClient().from("calls").select("id, follow_up_status").in("id", ids);
  if (error) throw error;
  return Object.fromEntries((data ?? []).map((r) => [r.id as string, r.follow_up_status as string]));
};

test("A1: a transferred call stays on Today until a person marks it done, and the Calls badge says so", async ({ page }, info) => {
  const id = ownTransfer(info);
  const phone = info.project.name === "desktop" ? "(555) 010-0401" : "(555) 010-0402";
  await resetFollowUp(id);
  await page.goto("/");
  await expect(page.getByRole("heading", { level: 1, name: HEADLINE })).toBeVisible();
  const c = card(page, id);
  await expect(c).toContainText("Transferred. Check it connected.");

  // The list shows the newest 25 calls of a business other specs add to: find this call by its own number (L-026).
  await page.goto(`/calls?q=${phone.replace(/[^0-9]/g, "")}`);
  const row = page.locator("tr, li").filter({ hasText: phone }).filter(visible);
  await expect(row.getByText("Transferred, not checked")).toBeVisible();

  await page.goto("/");
  await card(page, id).getByRole("button", { name: /^Mark call from .* done$/ }).click();
  await expect(card(page, id)).toHaveCount(0);
  await expect(toast(page)).toContainText("Marked done.");
  await toast(page).getByRole("button", { name: "Undo" }).click();
  await expect(toast(page)).toContainText("Put back.");
  await expect(card(page, id)).toBeVisible();
  await card(page, id).getByRole("button", { name: /^Mark call from .* done$/ }).click();
  await expect(card(page, id)).toHaveCount(0);
  await expect(toast(page)).toContainText("Marked done.");

  await page.goto("/calls");
  await expect(page.locator("tr, li").filter({ hasText: phone }).filter(visible).getByText("Transferred, not checked")).toHaveCount(0);
  await resetFollowUp(id);
});

test("A10: the card has a real Call link with the number in its name; none for a withheld caller", async ({ page }, info) => {
  await page.goto("/");
  await expect(page.getByRole("heading", { level: 1, name: HEADLINE })).toBeVisible();
  const phone = info.project.name === "desktop" ? "(555) 010-0301" : "(555) 010-0302";
  const link = card(page, own(info)).getByRole("link", { name: `Call ${phone}` });
  await expect(link).toBeVisible();
  await expect(link).toHaveAttribute("href", info.project.name === "desktop" ? "tel:+15550100301" : "tel:+15550100302");

  await page.goto("/?tab=all");
  const withheld = card(page, world.withheldCallId);
  await expect(withheld).toBeVisible();
  await expect(withheld.getByRole("link", { name: /^Call / })).toHaveCount(0);
});

test("A10: Keep on Today is a plain close that says it records nothing", async ({ page }, info) => {
  const id = own(info);
  await page.goto(`/?call=${id}`);
  const details = page.getByRole("region", { name: "Call details" });
  await expect(details.getByRole("link", { name: "Call back" })).toBeVisible();
  // The browser would try to hand the number to a phone app: stop that, the click handler still runs.
  await page.evaluate(() => document.addEventListener("click", (e) => { if ((e.target as Element).closest('a[href^="tel:"]')) e.preventDefault(); }, true));
  await details.getByRole("link", { name: "Call back" }).click();
  await expect(details.getByText("Did you reach them?")).toBeVisible();
  await expect(details.getByRole("button", { name: "Not yet" })).toHaveCount(0);
  await expect(details.getByText("Nothing is recorded.")).toBeVisible();
  await details.getByRole("button", { name: "Keep on Today" }).click();
  await expect(details.getByText("Did you reach them?")).toHaveCount(0);
  // Nothing was saved: still open, no toast.
  await expect(toast(page)).toBeEmpty();
  expect((await followUp([id]))[id]).toBe("none");
  await page.goto("/");
  await expect(card(page, id)).toBeVisible();
});

test("A2: one card per caller; Done and Undo act on every call the card showed; the pane lists the other open call", async ({ page }, info) => {
  const g = ownGroup(info);
  await resetFollowUp(g.older);
  await resetFollowUp(g.newest);
  await page.goto("/");
  await expect(page.getByRole("heading", { level: 1, name: HEADLINE })).toBeVisible();
  const forCaller = page.locator("[data-queue-card]").filter(visible).filter({ hasText: g.phone });
  await expect(forCaller).toHaveCount(1);
  const c = card(page, g.newest);
  await expect(c).toContainText("2 calls");
  await expect(c).toContainText("Asked for a call back");
  await expect(c).toContainText("Called again, nobody had rung back.");
  await expect(card(page, g.older)).toHaveCount(0);
  await expect(card(page, g.other)).toBeVisible();

  // The pane shows the newest call and links to the other open one.
  await page.locator(`#queue-link-${g.newest}`).filter(visible).click();
  await expectPaneMatchesSelection(page, g.newest);
  const details = page.getByRole("region", { name: "Call details" });
  const otherLink = details.getByRole("link", { name: /Asked for a call back/ }).filter(visible);
  await expect(otherLink).toBeVisible();
  await otherLink.click();
  await expect(page).toHaveURL(new RegExp(`call=${g.older}`));
  await expect.poll(() => paneCallId(page)).toBe(g.older);
  // The caller's card stays the highlighted one.
  if (info.project.name === "desktop") {
    await expect(page.locator(`#queue-link-${g.newest}`).filter(visible)).toHaveAttribute("aria-current", "true");
  }

  // Done marks both calls the card showed; Undo puts back exactly those.
  await page.goto("/");
  await expect(card(page, g.newest)).toBeVisible();
  await card(page, g.newest).getByRole("button", { name: /^Mark call from .* done$/ }).click();
  await expect(card(page, g.newest)).toHaveCount(0);
  await expect(toast(page)).toContainText("Marked done.");
  expect(await followUp([g.older, g.newest])).toEqual({ [g.older]: "done", [g.newest]: "done" });
  expect((await followUp([g.other]))[g.other]).toBe("none");
  await toast(page).getByRole("button", { name: "Undo" }).click();
  await expect(toast(page)).toContainText("Put back.");
  await expect(card(page, g.newest)).toContainText("2 calls");
  expect(await followUp([g.older, g.newest])).toEqual({ [g.older]: "none", [g.newest]: "none" });
  await resetFollowUp(g.older);
  await resetFollowUp(g.newest);
});

test("R2: Undo puts back what Done changed and leaves a call someone else changed since", async ({ page }, info) => {
  const g = ownGroup(info);
  await resetFollowUp(g.older);
  await resetFollowUp(g.newest);
  await page.goto("/");
  await expect(card(page, g.newest)).toContainText("2 calls");
  await card(page, g.newest).getByRole("button", { name: /^Mark call from .* done$/ }).click();
  await expect(toast(page)).toContainText("Marked done.");
  expect(await followUp([g.older, g.newest])).toEqual({ [g.older]: "done", [g.newest]: "done" });
  // Someone else reopens the older call before Undo.
  await serviceClient().from("calls").update({ follow_up_status: "needs_action" }).eq("id", g.older);
  await toast(page).getByRole("button", { name: "Undo" }).click();
  await expect(toast(page)).toContainText("Put back. 1 call was changed by someone else and was left as it is.");
  expect(await followUp([g.older, g.newest])).toEqual({ [g.older]: "needs_action", [g.newest]: "none" });
  await resetFollowUp(g.older);
  await resetFollowUp(g.newest);
});
