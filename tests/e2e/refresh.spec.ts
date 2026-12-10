import { expect, test, type Page } from "@playwright/test";
import { resetFollowUp, signIn } from "./helpers";
import { loadWorld, serviceClient } from "./world";

/** A3: Today, Calls and Customers refresh themselves when the tab is visible again and every 60 seconds while visible. */
const world = loadWorld();
type Project = "desktop" | "mobile";
const own = (info: { project: { name: string } }) => world.refreshCallIds[info.project.name as Project];
const visible = { visible: true } as const;
const UPDATED = /^Updated \d{1,2}:\d{2}\s?(AM|PM)$/;

test.beforeEach(async ({ page }, info) => {
  await resetFollowUp(own(info));
  await signIn(page, world.ownerA);
});

/** Counts page-data (RSC) requests the app makes from now on. */
function countRefreshes(page: Page) {
  const seen = { n: 0 };
  page.on("request", (r) => {
    if (r.method() === "GET" && r.headers()["rsc"] === "1") seen.n += 1;
  });
  return seen;
}

/** Makes the page believe the tab is hidden or visible, and tells it. */
const setVisibility = (page: Page, state: "hidden" | "visible") =>
  page.evaluate((s) => {
    Object.defineProperty(document, "visibilityState", { configurable: true, get: () => s });
    document.dispatchEvent(new Event("visibilitychange"));
  }, state);

async function waitForTimers(page: Page) {
  // The component's effect has run once the update line exists and the page has settled.
  await expect(page.locator("[data-screen-updated]").filter(visible)).toHaveText(UPDATED);
  await page.waitForLoadState("networkidle");
}

test("Today shows when it was updated and picks up changes by itself every 60 seconds while visible", async ({ page }, info) => {
  await page.clock.install();
  await page.goto("/");
  await waitForTimers(page);
  const id = own(info);
  await expect(page.locator(`[data-queue-card="${id}"]`).filter(visible)).toBeVisible();
  // Someone else (or the phone side) finishes this call: the card must leave without any click here.
  await serviceClient().from("calls").update({ follow_up_status: "done" }).eq("id", id);
  // A refresh that finds another one still running waits for the next minute, so keep the clock moving.
  await expect.poll(async () => {
    await page.clock.runFor(61_000);
    return page.locator(`[data-queue-card="${id}"]`).filter(visible).count();
  }).toBe(0);
  await expect(page.locator("[data-screen-updated]").filter(visible)).toHaveText(UPDATED);
});

test("a hidden tab never refreshes; becoming visible refreshes at once", async ({ page }) => {
  await page.clock.install();
  await page.goto("/");
  await waitForTimers(page);
  await setVisibility(page, "hidden");
  const seen = countRefreshes(page);
  await page.clock.runFor(3 * 60_000);
  await page.waitForTimeout(500);
  expect(seen.n).toBe(0);
  const req = page.waitForRequest((r) => r.method() === "GET" && r.headers()["rsc"] === "1");
  await setVisibility(page, "visible");
  await req;
  // Visible again: the 60 second timer runs once more.
  const before = seen.n;
  await expect.poll(async () => {
    await page.clock.runFor(61_000);
    return seen.n;
  }).toBeGreaterThan(before);
});

async function refreshNow(page: Page) {
  const req = page.waitForRequest((r) => r.method() === "GET" && r.headers()["rsc"] === "1");
  await setVisibility(page, "hidden");
  await setVisibility(page, "visible");
  await req;
  await page.waitForLoadState("networkidle");
  await page.clock.runFor(61_000);
  await page.waitForLoadState("networkidle");
}

test("a refresh never discards text typed in the search box", async ({ page }) => {
  await page.clock.install();
  await page.goto("/");
  await waitForTimers(page);
  const search = page.getByLabel("Search by caller number").filter(visible);
  await search.fill("555 0199");
  await refreshNow(page);
  await expect(search).toHaveValue("555 0199");
});

test("a refresh never closes an open form in the call pane", async ({ page }, info) => {
  await page.clock.install();
  await page.goto(`/?call=${own(info)}`);
  await waitForTimers(page);
  const details = page.getByRole("region", { name: "Call details" });
  await details.getByRole("button", { name: "Something was wrong" }).click();
  const form = details.getByRole("group", { name: "What went wrong with this call" });
  await expect(form).toBeVisible();
  await refreshNow(page);
  await expect(form).toBeVisible();
});

test("Calls and Customers show the update line and keep typed text through a refresh", async ({ page }) => {
  await page.clock.install();
  for (const [url, label] of [["/calls", "Search by caller number"], ["/customers", "Name or number"]] as const) {
    await page.goto(url);
    await waitForTimers(page);
    const input = page.getByLabel(label).filter(visible);
    await input.fill("typing");
    const req = page.waitForRequest((r) => r.method() === "GET" && r.headers()["rsc"] === "1");
    await setVisibility(page, "hidden");
    await setVisibility(page, "visible");
    await req;
    await page.waitForLoadState("networkidle");
    await expect(input).toHaveValue("typing");
    await expect(page.locator("[data-screen-updated]").filter(visible)).toHaveText(UPDATED);
  }
});

test("reduced motion: a refresh still works and nothing waits on an animation", async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.goto("/");
  await waitForTimers(page);
  const req = page.waitForRequest((r) => r.method() === "GET" && r.headers()["rsc"] === "1");
  await setVisibility(page, "hidden");
  await setVisibility(page, "visible");
  await req;
  await expect(page.locator("[data-screen-updated]").filter(visible)).toHaveText(UPDATED);
});
