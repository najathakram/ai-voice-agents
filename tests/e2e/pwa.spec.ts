import { expect, test, type Page } from "@playwright/test";
import { mkdirSync } from "node:fs";
import { signIn } from "./helpers";
import { customerFacts, loadWorld } from "./world";

// Every other spec blocks service workers (playwright.config.ts); this one tests the worker itself.
test.use({ serviceWorkers: "allow" });

const OUT = "factory/evidence/screenshots/S8-pwa";
const WIDTHS = [320, 375, 390, 768, 1024, 1440];
const world = loadWorld();
const ALLOWED = [/^\/_next\/static\//, /^\/icons\//, /^\/manifest\.webmanifest$/, /^\/offline$/];

/** Waits until the worker controls the page, so offline navigations go through it. */
async function workerReady(page: Page) {
  await page.evaluate(async () => {
    await navigator.serviceWorker.ready;
    if (!navigator.serviceWorker.controller) await new Promise<void>((r) => navigator.serviceWorker.addEventListener("controllerchange", () => r(), { once: true }));
  });
}

/** Screenshots at all six widths on desktop; on mobile one at the project's own width. */
async function shoot(page: Page, name: string, project: string) {
  mkdirSync(OUT, { recursive: true });
  if (project !== "desktop") return page.screenshot({ path: `${OUT}/${name}-${project}.png` });
  const original = page.viewportSize();
  for (const width of WIDTHS) {
    await page.setViewportSize({ width, height: 800 });
    await page.screenshot({ path: `${OUT}/${name}-${width}.png` });
  }
  if (original) await page.setViewportSize(original);
}

test.describe("signed out", () => {
  test("serves the manifest and an uncached worker", async ({ request }) => {
    const manifest = await request.get("/manifest.webmanifest");
    expect(manifest.status()).toBe(200);
    const json = (await manifest.json()) as { name: string; short_name: string; display: string };
    expect(json).toMatchObject({ name: "oiee", short_name: "oiee", display: "standalone" });
    const sw = await request.get("/sw.js");
    expect(sw.status()).toBe(200);
    expect(sw.headers()["cache-control"]).toContain("no-cache");
    expect(sw.headers()["content-type"]).toContain("javascript");
  });
});

test.describe("signed in", () => {
  test.beforeEach(async ({ page }) => {
    await signIn(page, world.ownerA);
    await workerReady(page);
  });

  test("caches only static files, shows the offline page without account data, and recovers", async ({ page, context }, info) => {
    await page.goto("/calls");
    await page.goto(`/customers/${world.linkedContactId}`);
    await page.goto("/");
    const urls = await page.evaluate(async () => {
      const found: string[] = [];
      for (const name of await caches.keys()) for (const req of await (await caches.open(name)).keys()) found.push(new URL(req.url).pathname);
      return found;
    });
    expect(urls.length).toBeGreaterThan(0);
    for (const u of urls) expect(ALLOWED.some((re) => re.test(u)), `cached ${u}`).toBe(true);
    // Nothing else holds account data on the device.
    expect(await page.evaluate(() => (indexedDB.databases ? indexedDB.databases().then((d) => d.length) : 0))).toBe(0);

    await context.setOffline(true);
    await page.goto("/customers").catch(() => undefined);
    await expect(page.getByRole("heading", { name: "You are offline" })).toBeVisible();
    await expect(page.getByText("Nothing from your account is saved on this device.")).toBeVisible();
    await expect(page.locator("body")).not.toContainText(customerFacts(info.project.name === "mobile" ? "mobile" : "desktop").names.needs);
    await shoot(page, "offline-page", info.project.name);

    await context.setOffline(false);
    await page.getByRole("link", { name: "Try again" }).click();
    await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
    await expect(page.getByRole("heading", { name: "You are offline" })).toHaveCount(0);
  });

  // P30: Today records its pane in the URL after load. That must not be a navigation (router.replace is a server fetch),
  // or a connection lost just after load turns the fetch into a full page load that the worker answers with /offline,
  // and the offline bar is gone with the page. Two checks: no navigation request carries the pane, and cutting the
  // connection the moment Today has loaded leaves the bar, not the offline page.
  test("losing the connection right after Today loads shows the offline bar, not the offline page", async ({ page, context }) => {
    const navigations: string[] = [];
    page.on("request", (r) => {
      if (/[?&]_rsc=/.test(r.url()) && /[?&]pane=/.test(r.url())) navigations.push(r.url());
    });
    await page.goto("/");
    await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
    await page.waitForLoadState("networkidle");
    expect(navigations, "recording the pane in the URL must not fetch from the server").toEqual([]);
    await expect(page).toHaveURL(/[?&]pane=[0-9a-f-]{36}/);
    await page.goto("/");
    await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
    await context.setOffline(true);
    await expect(page.getByTestId("offline-bar")).toHaveText("You are offline. Changes will not save until you reconnect.");
    await expect(page.getByRole("heading", { name: "You are offline" })).toHaveCount(0);
    await context.setOffline(false);
    await expect(page.getByTestId("offline-bar")).toBeEmpty();
  });

  test("shows the offline bar and removes it on reconnect", async ({ page, context }, info) => {
    const bar = page.getByTestId("offline-bar");
    await expect(bar).toBeEmpty();
    // Go offline only once the page is quiet. Today records its pane in the URL (router.replace, a server fetch) and the
    // bell asks for its count just after load; a router fetch cut off by the lost connection falls back to a full load,
    // which the worker answers with /offline, and the bar is gone with the page.
    await page.waitForLoadState("networkidle");
    await context.setOffline(true);
    await expect(bar).toHaveText("You are offline. Changes will not save until you reconnect.");
    // The bar shares the content column: on desktop widths it never sits under the fixed sidebar.
    if (info.project.name === "desktop") {
      for (const width of [768, 1440]) {
        await page.setViewportSize({ width, height: 800 });
        const sidebar = await page.locator('[data-slot="sidebar-container"]').boundingBox();
        const box = await bar.boundingBox();
        expect(box, `bar box at ${width}`).not.toBeNull();
        expect(sidebar, `sidebar box at ${width}`).not.toBeNull();
        expect(sidebar!.width, `sidebar width at ${width}`).toBeGreaterThan(0);
        expect(box!.x, `bar left edge at ${width}`).toBeGreaterThanOrEqual(sidebar!.x + sidebar!.width - 0.5);
      }
    }
    await shoot(page, "offline-bar", info.project.name);
    await context.setOffline(false);
    await expect(bar).toBeEmpty();
  });

  test("keeps the install event from before the menu was opened, hides after a dismissal, returns with a new event", async ({ page }, info) => {
    const phone = info.project.name === "mobile";
    const item = page.getByRole("button", { name: "Install app" });
    const openMenu = async () => {
      if (phone) await page.getByRole("button", { name: "Show or hide navigation" }).click();
    };
    if (!phone) await expect(item).toHaveCount(0);
    // The browser fires the event while the phone's sidebar sheet is still closed (its contents are not mounted).
    const fire = () =>
      page.evaluate(() => {
        const e = new Event("beforeinstallprompt", { cancelable: true }) as Event & { prompt: () => Promise<void>; userChoice: Promise<{ outcome: string }> };
        const w = window as unknown as { __prompted?: number };
        e.prompt = async () => void (w.__prompted = (w.__prompted ?? 0) + 1);
        e.userChoice = Promise.resolve({ outcome: "dismissed" });
        window.dispatchEvent(e);
      });
    await fire();
    await openMenu();
    await expect(item).toBeVisible();
    await item.click();
    await expect.poll(() => page.evaluate(() => (window as unknown as { __prompted?: number }).__prompted)).toBe(1);
    // A spent event cannot prompt again: the item goes, nothing opens by itself, and a new event brings it back.
    await expect(item).toHaveCount(0);
    await expect(page.getByRole("dialog", { name: "Install the app" })).toHaveCount(0);
    await fire();
    await expect(item).toBeVisible();
  });

  test("on iPhone Safari the item opens the steps; screenshots at six widths", async ({ browser }, info) => {
    test.skip(info.project.name !== "desktop", "screenshots run once"); // tamper-ok: screenshots loop all six widths on desktop; the mobile project would repeat them
    mkdirSync(OUT, { recursive: true });
    const iphone = "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1";
    for (const width of WIDTHS) {
      const context = await browser.newContext({ userAgent: iphone, viewport: { width, height: 800 }, baseURL: info.project.use.baseURL });
      const page = await context.newPage();
      await signIn(page, world.ownerA);
      if (width < 768) await page.getByRole("button", { name: "Show or hide navigation" }).click();
      await page.getByRole("button", { name: "Install app" }).click();
      const dialog = page.getByRole("dialog", { name: "Install the app" });
      await expect(dialog).toContainText("In Safari, tap the Share button, then Add to Home Screen.");
      await expect(page.getByRole("button", { name: "Got it" })).toBeVisible();
      await expect.poll(() => dialog.evaluate((el) => el.getAnimations({ subtree: true }).length)).toBe(0);
      await page.screenshot({ path: `${OUT}/ios-dialog-${width}.png` });
      await page.getByRole("button", { name: "Got it" }).click();
      await expect(dialog).toHaveCount(0);
      await context.close();
    }
  });
});
