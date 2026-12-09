import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Page } from "@playwright/test";
import { loadWorld } from "./world";

const world = loadWorld();

async function signIn(page: Page, creds: { email: string; password: string }) {
  await page.goto("/auth/login");
  await page.getByLabel("Email").fill(creds.email);
  await page.getByLabel("Password").fill(creds.password);
  await page.getByRole("button", { name: "Sign in" }).click();
  await expect(page.getByRole("heading", { name: "Overview" })).toBeVisible();
}

async function expectNoSeriousA11yViolations(page: Page) {
  const results = await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa", "wcag21aa", "wcag22aa"]).analyze();
  const serious = results.violations.filter((v) => v.impact === "serious" || v.impact === "critical");
  expect(serious.map((v) => `${v.id}: ${v.nodes.length} node(s)`)).toEqual([]);
}

test("unauthenticated visitors are sent to sign in", async ({ page }) => {
  await page.goto("/calls");
  await expect(page).toHaveURL(/\/auth\/login$/);
  await expect(page.getByRole("heading", { name: "Sign in" })).toBeVisible();
  await expectNoSeriousA11yViolations(page);
});

test("owner sees own calls, transcript, and can set follow-up", async ({ page }, info) => {
  const callId = world.aCallIds[info.project.name as "desktop" | "mobile"];
  await signIn(page, world.ownerA);
  await expectNoSeriousA11yViolations(page);

  await page.goto("/calls");
  await expect(page.getByRole("heading", { name: "Calls" })).toBeVisible();
  const main = page.locator("main");
  await expect(main.getByRole("link", { name: /\(555\) 010-0100/ }).filter({ visible: true }).first()).toBeVisible();
  await expect(main.getByText("(555) 010-0777")).toHaveCount(0);
  await expectNoSeriousA11yViolations(page);

  await page.goto(`/calls/${callId}`);
  const transcript = page.getByRole("list", { name: "Transcript" });
  await expect(transcript.getByText("Hi, my roof is leaking.")).toBeVisible();
  await expect(transcript.getByText("Caller")).toBeVisible();
  await expect(page.getByText("The recording has not been stored yet.", { exact: false })).toBeVisible();
  await expectNoSeriousA11yViolations(page);

  await page.getByRole("button", { name: "Needs follow-up" }).click();
  await expect(page.getByRole("status")).toHaveText("Marked as needing follow-up.");
  await page.goto("/");
  await expect(page.getByText(/needs? follow-up\./)).toBeVisible();
  await page.goto(`/calls/${callId}`);
  await page.getByRole("button", { name: "Mark followed up" }).click();
  await expect(page.getByRole("status")).toHaveText("Marked as done.");
});

test("another tenant's owner cannot see or open tenant A calls", async ({ page }, info) => {
  await signIn(page, world.ownerB);
  await page.goto("/calls");
  await expect(page.locator("main").getByRole("link", { name: /\(555\) 010-0777/ }).filter({ visible: true }).first()).toBeVisible();
  await expect(page.locator("main").getByText("(555) 010-0100")).toHaveCount(0);
  // Streaming (PPR) responses commit 200 before notFound() resolves; the guarantee tested is
  // that no tenant A data is rendered and the page does not confirm the call exists.
  await page.goto(`/calls/${world.aCallIds[info.project.name as "desktop" | "mobile"]}`);
  await expect(page.getByRole("heading", { name: "Call not found" })).toBeVisible();
  await expect(page.getByText("Hi, my roof is leaking.")).toHaveCount(0);
  await expect(page.locator('meta[name="robots"][content*="noindex"]').first()).toHaveCount(1);
});
