import { mkdirSync } from "node:fs";
import { expect, test } from "@playwright/test";
import { loadWorld } from "./world";

/** Evidence screenshots (SYNTHETIC data) at the docs/24 target widths. */
const world = loadWorld();
const WIDTHS = [360, 390, 430, 768, 1280, 1440] as const;
const OUT = "factory/evidence/screenshots/B01";
/** Overflow is asserted on every run; images are written only when capturing evidence. */
const CAPTURE = process.env.CAPTURE_EVIDENCE === "1";

test("capture overview, calls and call detail at target widths", async ({ page }, info) => {
  test.skip(info.project.name !== "desktop", "screenshots run once");
  if (CAPTURE) mkdirSync(OUT, { recursive: true });
  await page.goto("/auth/login");
  await page.getByLabel("Email").fill(world.ownerA.email);
  await page.getByLabel("Password").fill(world.ownerA.password);
  await page.getByRole("button", { name: "Sign in" }).click();
  await expect(page.getByRole("heading", { name: "Overview" })).toBeVisible();

  for (const width of WIDTHS) {
    await page.setViewportSize({ width, height: width < 768 ? 844 : 900 });
    for (const [name, path] of [["overview", "/"], ["calls", "/calls"], ["call-detail", `/calls/${world.aCallIds.desktop}`]] as const) {
      await page.goto(path);
      await page.waitForLoadState("networkidle");
      const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
      expect(overflow, `${name} at ${width}px has horizontal overflow`).toBeLessThanOrEqual(0);
      if (CAPTURE) await page.screenshot({ path: `${OUT}/${name}-${width}.png`, fullPage: true });
    }
  }
});
