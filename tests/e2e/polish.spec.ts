import AxeBuilder from "@axe-core/playwright";
import { expect, test } from "@playwright/test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { ShellFallback } from "../../src/components/app-shell/shell-fallback";
import { signIn } from "./helpers";
import { loadWorld } from "./world";

const world = loadWorld();
const PHONES = [360, 390, 430] as const;

test.describe("polish", () => {
  test.beforeEach(({}, info) => {
    test.skip(info.project.name !== "desktop", "viewport is set per assertion");
  });

  test("Visit booked stays on one line at phone widths", async ({ page }) => {
    await signIn(page, world.ownerA);
    for (const width of PHONES) {
      await page.setViewportSize({ width, height: 844 });
      await page.goto(`/customers?filter=all&c=${world.customers.shots.calm}`);
      const details = page.getByRole("region", { name: "Customer details" });
      const button = details.getByRole("button", { name: "Visit booked", exact: true });
      await expect(button).toBeVisible();
      const fits = await button.evaluate((el) => {
        const tops = new Set<number>();
        for (const node of el.childNodes) {
          if (node.nodeType !== Node.TEXT_NODE) continue; // the check icon sits beside the text, not in it
          const range = document.createRange();
          range.selectNodeContents(node);
          for (const r of range.getClientRects()) tops.add(Math.round(r.top));
        }
        const lines = tops.size;
        return { lines, clipped: el.scrollWidth > el.clientWidth + 1 };
      });
      expect(fits.lines, `Visit booked wraps at ${width}px`).toBe(1);
      expect(fits.clipped, `Visit booked is clipped at ${width}px`).toBe(false);
      const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
      expect(overflow).toBeLessThanOrEqual(0);
    }
  });

  test("mobile header keeps the business name readable and gives the full time zone to assistive tech", async ({ page }) => {
    await signIn(page, world.ownerA);
    for (const width of [360, 390] as const) {
      await page.setViewportSize({ width, height: 844 });
      await page.goto("/");
      const header = page.locator("header").first();
      const name = header.getByTestId("header-tenant-name");
      const full = world.alpha.name;
      const shown = await name.evaluate((el) => ({ truncated: el.scrollWidth > el.clientWidth + 1 || el.scrollHeight > el.clientHeight + 1, text: el.textContent }));
      expect(shown.text).toBe(full);
      expect(shown.truncated, `business name is cut off at ${width}px`).toBe(false);
      // The time zone note may be shortened on screen, but its full text must be in the accessibility tree.
      const sr = await header.locator("span.sr-only", { hasText: /^Times in / }).textContent();
      expect(sr).toMatch(/^Times in .+/);
    }
  });

  test("app shell loading fallback has no aria-allowed-attr violation and still announces loading", async ({ page }) => {
    await page.setContent(`<!doctype html><html lang="en"><head><title>Loading</title></head><body><main>${renderToStaticMarkup(createElement(ShellFallback))}</main></body></html>`);
    const results = await new AxeBuilder({ page }).analyze();
    expect(results.violations.filter((v) => v.id === "aria-allowed-attr" || v.id === "aria-prohibited-attr").map((v) => v.id)).toEqual([]);
    await expect(page.getByRole("status")).toHaveText("Loading");
  });
});
