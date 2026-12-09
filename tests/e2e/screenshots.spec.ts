import { mkdirSync } from "node:fs";
import { expect, test } from "@playwright/test";
import { signIn } from "./helpers";
import { loadWorld } from "./world";

/** Evidence screenshots (SYNTHETIC data) at the docs/24 target widths. */
const world = loadWorld();
const WIDTHS = [360, 390, 430, 768, 1280, 1440] as const;
const OUT = "factory/evidence/screenshots/B02";
/** Overflow is asserted on every run; images are written only when capturing evidence. */
const CAPTURE = process.env.CAPTURE_EVIDENCE === "1";

test("capture today, calls and call detail at target widths", async ({ page }, info) => {
  test.skip(info.project.name !== "desktop", "screenshots run once");
  test.setTimeout(120_000); // 24 page loads (4 pages x 6 widths)
  if (CAPTURE) mkdirSync(OUT, { recursive: true });
  await signIn(page, world.ownerA);

  for (const width of WIDTHS) {
    await page.setViewportSize({ width, height: width < 768 ? 844 : 900 });
    for (const [name, path] of [["today", "/"], ["today-detail", `/?call=${world.aCallIds.desktop}`], ["calls", "/calls"], ["call-detail", `/calls/${world.aCallIds.desktop}`]] as const) {
      await page.goto(path);
      await page.waitForLoadState("networkidle");
      const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
      expect(overflow, `${name} at ${width}px has horizontal overflow`).toBeLessThanOrEqual(0);
      if (name === "today" && width === 768) {
        const tab = await page.getByRole("link", { name: /^Needs you/ }).boundingBox();
        const input = await page.locator("#today-q").boundingBox();
        const button = await page.getByRole("button", { name: "Search" }).boundingBox();
        expect(tab?.height, "Needs you tab is one line at 768px").toBeLessThan(48);
        expect((input?.x ?? 0) + (input?.width ?? 0), "search input and button overlap at 768px").toBeLessThanOrEqual(button?.x ?? 0);
      }
      if (CAPTURE) await page.screenshot({ path: `${OUT}/${name}-${width}.png`, fullPage: true });
    }
  }
});
