import { mkdirSync } from "node:fs";
import { expect, test } from "@playwright/test";
import { resetFollowUp, signIn } from "./helpers";
import { loadWorld } from "./world";

/** Evidence screenshots for bug batch 1, Today job (SYNTHETIC data). Images are written only when capturing evidence. */
const world = loadWorld();
const OUT = "factory/evidence/screenshots/BUGS-1";
const CAPTURE = process.env.CAPTURE_EVIDENCE === "1";

test("capture the Today job at desktop and phone widths", async ({ page }, info) => {
  test.skip(info.project.name !== "desktop", "screenshots run once");
  test.setTimeout(240_000);
  if (CAPTURE) mkdirSync(OUT, { recursive: true });
  const g = world.groupCallIds.desktop;
  await resetFollowUp(g.older);
  await resetFollowUp(g.newest);
  await resetFollowUp(world.transferCallIds.desktop);
  await signIn(page, world.ownerA);

  for (const [width, height] of [[1440, 900], [390, 844]] as const) {
    await page.setViewportSize({ width, height });
    const shots: [string, string][] = [
      ["today", "/"],
      ["today-caller-detail", `/?call=${g.newest}`],
      ["calls", "/calls"],
      ["customers", "/customers"],
    ];
    for (const [name, path] of shots) {
      await page.goto(path);
      await page.waitForLoadState("networkidle");
      await expect(page.locator("[data-screen-updated]").filter({ visible: true })).toBeVisible();
      const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
      expect(overflow, `${name} at ${width}px has horizontal overflow`).toBeLessThanOrEqual(0);
      if (CAPTURE) await page.screenshot({ path: `${OUT}/${name}-${width}.png`, fullPage: true });
    }
  }
});
