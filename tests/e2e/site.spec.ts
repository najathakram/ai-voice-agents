import { expect, test, type Page } from "@playwright/test";

// oiee.io is mapped to this machine for the browser only; the server decides by the Host header.
const PORT = Number(process.env.E2E_PORT ?? 3100);
test.use({
  baseURL: `http://oiee.io:${PORT}`,
  launchOptions: { args: ["--host-resolver-rules=MAP oiee.io 127.0.0.1"] },
});

test("oiee.io serves the site and Sign in goes to the app", async ({ page }) => {
  await page.goto("/");
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("oiee answers the calls you can’t pick up");
  await expect(page.getByText("$299").first()).toBeVisible();
  const signIn = page.getByRole("link", { name: "Sign in" }).first();
  await expect(signIn).toHaveAttribute("href", "https://app.oiee.io/auth/login");
  // The header action follows the build flag: "Get started" (a link to /auth/sign-up) when it is on, otherwise "Talk to us" and no sign-up link.
  // CI builds with SITE_SIGNUP_OPEN=true; the flag-off state is proved on staging before the flip.
  if (process.env.SITE_SIGNUP_OPEN === "true") {
    await expect(page.getByRole("link", { name: "Get started" }).first()).toHaveAttribute("href", /\/auth\/sign-up$/);
  } else {
    await expect(page.locator('a[href*="sign-up"]')).toHaveCount(0);
  }
});

test("the home page promises alerts, five setup steps and a plain price heading", async ({ page }) => {
  await page.goto("/");
  const main = page.locator("body");
  await expect(main).not.toContainText(/\b(texts?|texted|texting|SMS)\b/i);
  await expect(page.locator("#how li").nth(5)).toContainText("It puts the call in the oiee app and alerts you if it’s urgent.");
  await expect(main).not.toContainText(/only when a call is urgent/i);
  // Q88: what a caller's no to the recording drops.
  await expect(page.locator("#how")).toContainText("If a caller asks us not to keep the recording, we don’t keep the summary or transcript either.");
  await expect(page.getByRole("heading", { name: "Set up oiee in five steps" })).toBeVisible();
  await expect(page.locator("#setup li b")).toHaveText(["Your business", "What callers hear", "Your calendar", "Your oiee number", "Go live"]);
  await expect(page.getByRole("heading", { name: "What oiee costs" })).toBeVisible();
});

// P70: booking and transfer are not yet tried on real calls, so the home page must not say they work.
test("the home page does not promise booking or transfer yet", async ({ page }) => {
  await page.goto("/");
  const body = page.locator("body");
  await expect(body).toContainText("Not yet. Booking visits into your Google Calendar is being tested now. Until it’s ready, oiee takes the details and your team calls back.", { useInnerText: false });
  await expect(body).toContainText("It takes the details, saves a callback for your team, and alerts you about urgent calls.");
  await expect(body).not.toContainText(/books the visit|Booked|transfers urgent calls/, { useInnerText: false });
});

// The contact box is on screen already at the end of the page, so a link to it must show more than a jump.
test("a contact link outlines the contact box, and its address can be copied", async ({ page }) => {
  await page.addInitScript(() => Object.defineProperty(navigator, "clipboard", { value: { writeText: async (t: string) => void Object.assign(window, { copied: t }) } }));
  await page.goto("/");
  const card = page.locator("#contact > div");
  const before = await card.evaluate((e) => getComputedStyle(e).boxShadow);
  await page.getByRole("link", { name: "Contact", exact: true }).click();
  await expect(card).toBeInViewport();
  await expect.poll(() => card.evaluate((e) => getComputedStyle(e).boxShadow)).not.toBe(before);
  await page.getByRole("button", { name: "Copy address" }).click();
  await expect(card.getByRole("status")).toHaveText("Copied");
  expect(await page.evaluate(() => (window as unknown as { copied: string }).copied)).toBe("hello@oiee.io");
});

// Q169: the pictures and the motion (docs/28 section 7).
/** How many elements of the page are not fully shown (faded or hidden); closed answers and `skip` aside. */
const unshown = (page: Page, skip = "details") =>
  page.evaluate(
    (skipped) =>
      [...document.querySelectorAll("main *")].filter((el) => !el.closest(skipped) && (getComputedStyle(el).opacity !== "1" || getComputedStyle(el).visibility !== "visible")).length,
    `.hidden, ${skip}`,
  );

async function expectPictures(page: Page) {
  await expect(page.getByRole("group", { name: "A sample call: oiee answers and takes a message" })).toContainText("123 Main Street, on your Today screen");
  await expect(page.locator("[data-line]")).toHaveCount(3);
  await expect(page.locator("[data-scene]")).toHaveCount(6);
  for (const scene of await page.locator("[data-scene]").all()) await expect(scene).toBeVisible();
  await expect(page.locator("#setup li svg")).toHaveCount(5);
  await expect(page.locator("[aria-labelledby=rules-h] li svg")).toHaveCount(4);
  await expect(page.getByRole("img", { name: /^The oiee app with example data/ })).toBeVisible();
  await expect(page.getByText("Example data")).toBeVisible();
}

const sideways = (page: Page) => page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);

test.describe("with reduced motion", () => {
  test.use({ contextOptions: { reducedMotion: "reduce" } });

  test("nothing on the home page moves and all of it is shown", async ({ page }) => {
    await page.goto("/", { waitUntil: "networkidle" });
    await expectPictures(page);
    expect(await unshown(page)).toBe(0);
    // Nothing is held still either: the steps scroll away like the rest of the page.
    const heading = page.locator("#how-h");
    await heading.evaluate((el) => window.scrollTo(0, el.getBoundingClientRect().top + window.scrollY));
    const before = (await heading.boundingBox())!.y;
    await page.mouse.wheel(0, 400);
    await expect.poll(async () => (await heading.boundingBox())!.y).toBeLessThan(before - 300);
    expect(await unshown(page)).toBe(0);
    expect(await sideways(page)).toBe(0);
  });
});

test.describe("with scripts off", () => {
  test.use({ javaScriptEnabled: false });

  test("the whole home page and every picture is shown", async ({ page }) => {
    await page.goto("/");
    await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
    await expectPictures(page);
    expect(await unshown(page)).toBe(0);
    expect(await sideways(page)).toBe(0);
  });
});

const HERO_PARTS = "[data-line], [data-head], [data-land]";

test.describe("with motion", () => {
  test.use({ contextOptions: { reducedMotion: "no-preference" } });

  // The hero must never show itself finished and then take it away, whether the script is quick or very late.
  for (const [name, delay] of [["after 1 s", 1000], ["after 3.5 s", 3500]] as const) {
    test(`nothing in the hero is shown and then hidden, script arriving ${name}`, async ({ page }) => {
      await page.route(/\/_next\/static\/.*\.js/, async (route) => {
        await new Promise((done) => setTimeout(done, delay));
        await route.continue();
      });
      await page.addInitScript((parts) => {
        const seen: number[][] = [];
        Object.assign(window, { seen });
        const sample = () => {
          const found = [...document.querySelectorAll(parts)];
          if (found.length) seen.push(found.map((el) => Number(getComputedStyle(el).opacity)));
          requestAnimationFrame(sample);
        };
        requestAnimationFrame(sample);
      }, HERO_PARTS);
      await page.goto("/", { waitUntil: "commit" });
      await page.waitForTimeout(delay + 1500);
      const seen = await page.evaluate(() => (window as unknown as { seen: number[][] }).seen);
      expect(seen.length).toBeGreaterThan(10);
      const drops = seen.slice(1).filter((now, i) => now.some((o, part) => o < seen[i]![part]! - 0.01));
      expect(drops).toEqual([]);
    });
  }

  test("with the script blocked the hero and every sentence show within 4 seconds", async ({ page }) => {
    await page.route(/\/_next\/static\/.*\.js/, (route) => route.abort());
    await page.goto("/", { waitUntil: "commit" });
    // First the hold-back itself: before the stylesheet applies, a bare page would pass for a shown one.
    await expect(page.locator("[data-land]")).toHaveCSS("opacity", "0");
    // All of it, the six step pictures too (Q181).
    await expect.poll(() => unshown(page), { timeout: 4000, intervals: [200] }).toBe(0);
    // No script, no scroll distance: nothing but the steps themselves in their part of the page.
    expect(await page.locator("[data-track]").evaluate((el) => el.clientHeight - el.firstElementChild!.clientHeight)).toBe(0);
  });

  test("a script that arrives after 4 seconds moves nothing for someone reading further down", async ({ page }) => {
    await page.route(/\/_next\/static\/.*\.js/, async (route) => {
      await new Promise((done) => setTimeout(done, 4500));
      await route.continue();
    });
    await page.goto("/", { waitUntil: "commit" });
    await expect(page.locator("[data-land]")).toHaveCSS("opacity", "0");
    // Without the browser's scroll anchoring (Safari has none), anything added above the reader shows as a jump.
    await page.addStyleTag({ content: "* { overflow-anchor: none !important; }" });
    const price = page.locator("#price-h");
    await price.evaluate(async (el) => {
      await document.fonts.ready;
      el.scrollIntoView();
    });
    const before = (await price.boundingBox())!.y;
    // React has taken the page over once its elements carry its properties.
    await page.waitForFunction(() => Object.keys(document.querySelector("details")!).some((k) => k.startsWith("__react")));
    await page.waitForTimeout(1000);
    expect(Math.abs((await price.boundingBox())!.y - before)).toBeLessThan(2);
  });

  test("from 1024 px up the steps are held in place while you scroll through them", async ({ page }) => {
    test.skip(page.viewportSize()!.width < 1024, "pinned from 1024 px up only");
    await page.goto("/", { waitUntil: "networkidle" });
    const pin = page.locator("[data-pin]");
    // The script has added the scroll distance; scrolling before it runs is the late-script case above.
    await expect(page.locator("[data-track]")).toHaveAttribute("data-live", "");
    await pin.evaluate((el) => window.scrollTo(0, el.getBoundingClientRect().top + window.scrollY + 600));
    await page.waitForTimeout(500);
    const [top, scrolled] = [(await pin.boundingBox())!.y, await page.evaluate(() => window.scrollY)];
    await page.mouse.wheel(0, 300);
    await expect.poll(() => page.evaluate(() => window.scrollY)).toBeGreaterThan(scrolled + 250);
    await page.waitForTimeout(500);
    expect(Math.abs((await pin.boundingBox())!.y - top)).toBeLessThan(2);
  });

  test("a reload while reading below the held steps keeps your place", async ({ page }) => {
    // Without the browser's scroll anchoring (Safari has none), which can hide the jump.
    await page.addInitScript(() => addEventListener("DOMContentLoaded", () => document.head.insertAdjacentHTML("beforeend", "<style>*{overflow-anchor:none!important}</style>")));
    await page.goto("/", { waitUntil: "networkidle" });
    const heading = page.locator("#setup-h");
    await heading.evaluate((el) => el.scrollIntoView());
    const before = (await heading.boundingBox())!.y;
    await page.reload({ waitUntil: "networkidle" });
    await expect.poll(async () => Math.abs((await heading.boundingBox())!.y - before)).toBeLessThan(2);
    // A real print narrows the page to the paper and back; emulateMedia does not.
    await page.pdf();
    await page.waitForTimeout(500);
    expect(Math.abs((await heading.boundingBox())!.y - before)).toBeLessThan(2);
  });

  test("a reload with a slow script leaves a reader who has gone to the end there", async ({ page }) => {
    await page.goto("/", { waitUntil: "networkidle" });
    await page.locator("#setup-h").evaluate((el) => el.scrollIntoView());
    await page.waitForTimeout(300);
    await page.route(/\/_next\/static\/.*\.js/, async (route) => {
      await new Promise((done) => setTimeout(done, 3000));
      await route.continue();
    });
    await page.reload({ waitUntil: "commit" });
    await page.locator("footer").waitFor();
    await page.waitForTimeout(500);
    const fromEnd = () => page.evaluate(() => document.documentElement.scrollHeight - window.innerHeight - window.scrollY);
    // A key press, as a script's own scroll does not stop the browser restoring the old place.
    await page.keyboard.press("End");
    await expect.poll(fromEnd).toBeLessThan(2);
    await page.waitForFunction(() => Object.keys(document.querySelector("details")!).some((k) => k.startsWith("__react")));
    await page.waitForTimeout(1000);
    expect(await fromEnd()).toBeLessThan(2);
  });

  test.describe("on a wide touch screen", () => {
    test.use({ viewport: { width: 1180, height: 820 }, isMobile: true, hasTouch: true });

    test("the steps are not held and each keeps its picture, so turning a tablet keeps your place", async ({ page }) => {
      await page.goto("/", { waitUntil: "networkidle" });
      await expect(page.locator("[data-land]")).toHaveCSS("opacity", "1");
      await expect(page.locator("[data-track]")).not.toHaveAttribute("data-live", "");
      for (const scene of await page.locator("[data-scene]").all()) {
        await scene.scrollIntoViewIfNeeded();
        await expect(scene).toBeInViewport();
        await expect.poll(() => scene.evaluate((el) => Number(getComputedStyle(el).opacity))).toBe(1);
        expect(await scene.evaluate((el) => getComputedStyle(el).position)).not.toBe("absolute");
      }
    });
  });

  test("the hero ends fully shown, the steps drive the pictures, and nothing scrolls sideways", async ({ page }) => {
    await page.goto("/", { waitUntil: "networkidle" });
    // Q181: printed before anything is scrolled to, all of it is on the paper and no scroll distance is.
    await page.emulateMedia({ media: "print" });
    await expect.poll(() => unshown(page)).toBe(0);
    expect(await page.locator("[data-track]").evaluate((el) => el.clientHeight - el.firstElementChild!.clientHeight)).toBe(0);
    await page.emulateMedia({ media: "screen" });
    // On a phone the hero's picture is below the first screen and plays when it is scrolled to.
    await page.locator("[data-land]").scrollIntoViewIfNeeded();
    for (const part of await page.locator(HERO_PARTS).all()) await expect(part).toHaveCSS("opacity", "1");
    expect(await sideways(page)).toBe(0);
    const wide = page.viewportSize()!.width >= 1024;
    const active = page.locator("[data-step][data-active] [data-scene]");
    // Scroll the way a person does, to the end of the page: every section has risen in by then.
    const seen = new Set<string>();
    await expect
      .poll(
        async () => {
          // Small steps, read after the next two frames: a bigger jump can pass a picture by.
          await page.mouse.wheel(0, 100);
          await page.evaluate(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))));
          seen.add((await active.textContent()) ?? "");
          return page.evaluate(() => window.scrollY + window.innerHeight >= document.documentElement.scrollHeight - 2);
        },
        { intervals: [50], timeout: 45_000 },
      )
      .toBe(true);
    // From 1024 px up one picture shows at a time and every one of the six had its turn; below, each step keeps its own.
    expect(seen.size).toBe(wide ? 6 : 1);
    // The pictures that wait their turn behind the active one are the only things left faded.
    await expect.poll(() => unshown(page, wide ? "details, [data-step]:not([data-active]) [data-scene]" : "details")).toBe(0);
    expect(await sideways(page)).toBe(0);
  });
});

test("terms stay marked draft until the lawyer check; privacy is final", async ({ page }) => {
  await page.goto("/terms");
  await expect(page.getByRole("note")).toContainText("DRAFT");
  await page.goto("/privacy");
  await expect(page.getByRole("heading", { name: "Privacy Policy" })).toBeVisible();
  await expect(page.getByRole("note")).toHaveCount(0);
  await expect(page.getByRole("heading", { name: "Google Calendar" })).toBeVisible();
});

// Q121: approved words (2026-12-21); the owner reads hello@oiee.io every working day (2026-12-26).
test("the contact block says when a person replies", async ({ page }) => {
  await page.goto("/");
  await expect(page.locator("#contact")).toContainText("Write to us. A person replies within one business day, Monday to Friday, except public holidays.");
  await expect(page.locator("#contact").getByRole("link", { name: "hello@oiee.io" })).toHaveAttribute("href", "mailto:hello@oiee.io");
});

test("a dashboard path on oiee.io redirects to app.oiee.io", async ({ request }) => {
  const res = await request.get(`http://127.0.0.1:${PORT}/calls`, { headers: { host: "oiee.io" }, maxRedirects: 0 });
  expect(res.status()).toBe(307);
  expect(res.headers().location).toBe("https://app.oiee.io/calls");
});
