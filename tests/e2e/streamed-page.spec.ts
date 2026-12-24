import { expect, test } from "./fixtures";
import { hydrated, signIn } from "./helpers";
import { loadWorld, serviceClient } from "./world";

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
    Object.assign(window, { revealHeld: () => held.splice(0).forEach((batch) => reveal!(batch)), pageHeld: () => held.some((batch) => batch.length > 0) });
  });
  await page.goto("/settings/forwarding", { waitUntil: "commit" });
  const copies = page.getByText("check with yours before you rely on them");
  await expect(copies.first()).toBeAttached();
  await page.waitForFunction(() => (window as unknown as { pageHeld?(): boolean }).pageHeld?.()); // reveals are batched: wait for the hold itself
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

/**
 * Q118, second half: a tap on a page that has not hydrated yet makes React hydrate it inside the tap's own pointerdown. The
 * phone's customer page scrolled to the next-step form right then, so the button left the finger and the click landed on
 * something else. Here nothing hydrates until the tap does it.
 */
test("a tap on a customer page that has not hydrated yet still opens what was tapped", async ({ page, mine }) => {
  const contactId = await mine.customer("Early Tap", mine.phone(17));
  // The job gives the page its next-step form, the thing a phone scrolls to.
  const job = await serviceClient().from("leads").insert({ tenant_id: loadWorld().alpha.tenantId, contact_id: contactId, stage: "new" });
  expect(job.error).toBeNull();
  await signIn(page, loadWorld().ownerA);
  await page.addInitScript(() => {
    type Reveal = (batch: unknown[]) => void;
    let reveal: Reveal | undefined;
    let paused = false;
    const held: unknown[] = [];
    const waiting: (() => void)[] = [];
    // React runs its background work, hydration included, from its scheduler's MessageChannel (port1.onmessage). The pause is
    // at delivery, not at postMessage: a message posted just before the pause still arrives after it, and runs whatever is queued.
    const Channel = window.MessageChannel;
    const native = Object.getOwnPropertyDescriptor(MessagePort.prototype, "onmessage")!;
    window.MessageChannel = class extends Channel {
      constructor() {
        super();
        const port = this.port1;
        Object.defineProperty(port, "onmessage", {
          set: (run: (e: MessageEvent) => void) => native.set!.call(port, (e: MessageEvent) => (paused ? void waiting.push(() => run(e)) : run(e))),
        });
      }
    };
    // Hold the [boundary, content] pair that carries the customer card; let every other one through.
    const hold: Reveal = (batch) => {
      const now: unknown[] = [];
      while (batch.length) {
        const pair = batch.splice(0, 2);
        ((pair[1] as Element).querySelector("#customer-edit-details") ? held : now).push(...pair);
      }
      if (now.length) reveal!(now);
    };
    Object.defineProperty(window, "$RV", { configurable: true, set: (f: Reveal) => (reveal = f), get: () => reveal && hold });
    Object.assign(window, {
      cardHeld: () => held.length > 0,
      revealUnhydrated: () => {
        paused = true;
        reveal!(held.splice(0));
      },
      resumeReact: () => {
        paused = false;
        waiting.splice(0).forEach((run) => run());
      },
    });
  });
  await page.goto(`/customers?filter=all&c=${contactId}`, { waitUntil: "commit" });
  // The card is in the document before React hands it to $RV (reveals are batched), so wait for the hold itself.
  await page.waitForFunction(() => (window as unknown as { cardHeld?(): boolean }).cardHeld?.());
  await hydrated(page, 'header [data-sidebar="trigger"]');
  await page.waitForLoadState("load"); // the whole stream is here, so the tap has everything it needs to hydrate with

  await page.evaluate(() => (window as unknown as { revealUnhydrated(): void }).revealUnhydrated());
  const button = page.getByRole("button", { name: "Edit details" });
  await expect(button).toBeVisible();
  expect(await button.evaluate((el) => Object.keys(el).some((k) => k.startsWith("__reactProps$")))).toBe(false);
  await button.click();
  await page.evaluate(() => (window as unknown as { resumeReact(): void }).resumeReact());
  await expect(page.getByRole("dialog", { name: "Edit details" })).toBeVisible();
});
