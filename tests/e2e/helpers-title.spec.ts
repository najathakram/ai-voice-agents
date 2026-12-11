import { expect, test } from "@playwright/test";
import { expectNoSeriousA11yViolations } from "./helpers";

// The settled-title wait must fail a page that never has a title, not pass it (P22, L-042).
test("a page with no title still fails the accessibility check", async ({ page }) => {
  await page.setContent('<html lang="en"><head></head><body><main><h1>No title here</h1></main></body></html>');
  await expect(expectNoSeriousA11yViolations(page, { titleTimeout: 1_500 })).rejects.toThrow(/no stable title/);
});
