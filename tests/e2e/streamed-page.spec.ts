import { expect, test } from "@playwright/test";
import { hydrated, signIn } from "./helpers";
import { loadWorld } from "./world";

/**
 * Q118: a streamed page's content waits in a hidden `<div id="S:n">` until React reveals it in place. An update above that
 * boundary makes React give up on the server HTML and draw the content itself, so the page holds it twice until the reveal
 * (on phones this was the sidebar's media query). Strict locators then matched 2 elements. Here the reveal is held on purpose.
 */
test("a streamed page is not drawn a second time while its server copy waits to be revealed", async ({ page }, info) => {
  await signIn(page, loadWorld().ownerA);
  await page.addInitScript(() => {
    type Reveal = (batch: unknown[]) => void;
    let reveal: Reveal | undefined;
    let shellShown = false;
    const held: unknown[][] = [];
    // $RV is React's reveal function; its batch is [boundary, content] pairs. Let the app shell through, hold the page.
    const hold: Reveal = (batch) => {
      if (!shellShown) reveal!(batch.splice(0, 2));
      shellShown = true;
      held.push(batch);
    };
    Object.defineProperty(window, "$RV", { configurable: true, set: (f: Reveal) => (reveal = f), get: () => reveal && hold });
    Object.assign(window, { revealHeld: () => held.splice(0).forEach((batch) => reveal!(batch)) });
  });
  await page.goto("/settings/forwarding", { waitUntil: "commit" });
  const copies = page.getByText("check with yours before you rely on them");
  await expect(copies.first()).toBeAttached();
  await hydrated(page, 'header [data-sidebar="trigger"]');
  // The server draws the desktop sidebar; the phone one has replaced it once React has read the media query.
  await expect(page.locator('[data-slot="sidebar-gap"]')).toHaveCount(info.project.name === "mobile" ? 0 : 1);
  // What that update does to the boundary below is a later React task: let the browser go idle first.
  await page.evaluate(() => new Promise((done) => requestAnimationFrame(() => requestIdleCallback(done))));
  await expect(copies).toHaveCount(1);
  await expect(page.getByRole("group", { name: "Loading call forwarding" })).toBeVisible();
  await expect(copies).toBeHidden();

  await page.evaluate(() => (window as unknown as { revealHeld(): void }).revealHeld());
  await expect(copies).toBeVisible();
});
