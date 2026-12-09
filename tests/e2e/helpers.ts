import AxeBuilder from "@axe-core/playwright";
import { expect, type Page } from "@playwright/test";
import { serviceClient } from "./world";

/** Signs in and waits for the Today page (level 1 heading, URL "/"), whatever its wording. */
export async function signIn(page: Page, creds: { email: string; password: string }) {
  await page.goto("/auth/login");
  await page.getByLabel("Email").fill(creds.email);
  await page.getByLabel("Password").fill(creds.password);
  await page.getByRole("button", { name: "Sign in" }).click();
  await expect(page).toHaveURL(/\/$/);
  await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
}

export async function expectNoSeriousA11yViolations(page: Page) {
  const results = await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa", "wcag21aa", "wcag22aa"]).analyze();
  const serious = results.violations.filter((v) => v.impact === "serious" || v.impact === "critical");
  expect(serious.map((v) => `${v.id}: ${v.nodes.length} node(s)`)).toEqual([]);
}

/** Puts a project's own seeded call back to "not sorted, not followed up" (L-006: own rows only). */
export async function resetFollowUp(callId: string) {
  if (!process.env.NEXT_PUBLIC_SUPABASE_URL) process.loadEnvFile(".env.local");
  const { error } = await serviceClient().from("calls").update({ follow_up_status: "none" }).eq("id", callId);
  if (error) throw new Error(`could not reset call: ${error.message}`);
}
