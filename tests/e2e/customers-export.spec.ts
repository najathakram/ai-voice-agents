/**
 * P56: the Export button on Customers. Read-only: it changes no customer, so it never races the other customer specs.
 */
import { readFileSync } from "node:fs";
import { expect, test } from "@playwright/test";
import { expectNoSeriousA11yViolations, signIn } from "./helpers";
import { loadWorld } from "./world";

const world = loadWorld();

test("an owner exports the customers in view, and the file is a CSV of the screen's fields", async ({ page }) => {
  await signIn(page, world.ownerA);
  await page.goto("/customers?filter=all");
  await page.getByRole("button", { name: "Export" }).click();
  const dialog = page.getByRole("dialog", { name: "Export customers" });
  await expect(dialog).toBeVisible();
  await expect(dialog).toContainText("Call history, job details and notes are not included.");
  await expectNoSeriousA11yViolations(page);
  const [download] = await Promise.all([page.waitForEvent("download"), dialog.getByRole("button", { name: "Download CSV" }).click()]);
  expect(download.suggestedFilename()).toMatch(/^customers-\d{4}-\d{2}-\d{2}\.csv$/);
  const lines = readFileSync(await download.path(), "utf8").trim().split("\r\n");
  expect(lines[0]).toMatch(/^Name,Phone,Email,Address,Last activity \(.+\),Job stage,Next step,Next step due$/);
  expect(lines.length).toBeGreaterThan(1);
  await expect(dialog).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Export" })).toBeFocused();
});

test("staff see no Export button and the route refuses them", async ({ page }) => {
  await signIn(page, world.staffA);
  await page.goto("/customers?filter=all");
  await expect(page.getByRole("heading", { name: "Customers" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Export" })).toHaveCount(0);
  const res = await page.request.get("/api/exports/customers");
  expect(res.status()).toBe(403);
});
