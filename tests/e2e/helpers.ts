import AxeBuilder from "@axe-core/playwright";
import { expect, type Page } from "@playwright/test";
import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { loadWorld, seedCustomers, serviceClient, type Project } from "./world";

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
  expect(serious.map((v) => `${v.id}: ${v.nodes.length} node(s), first: ${v.nodes[0]?.html.slice(0, 160)}`)).toEqual([]);
}

/** Puts a project's own seeded call back to "not sorted, not followed up" (L-006: own rows only). */
export async function resetFollowUp(callId: string) {
  if (!process.env.NEXT_PUBLIC_SUPABASE_URL) process.loadEnvFile(".env.local");
  const { error } = await serviceClient().from("calls").update({ follow_up_status: "none" }).eq("id", callId);
  if (error) throw new Error(`could not reset call: ${error.message}`);
}

/** Puts a project's own seeded customers back exactly as seeded (history, extra jobs and merges removed). */
export async function resetCustomers(project: string) {
  if (!process.env.NEXT_PUBLIC_SUPABASE_URL) process.loadEnvFile(".env.local");
  const world = loadWorld();
  await seedCustomers(serviceClient(), world.alpha.tenantId, project as Project, world.customers[project as Project]);
}

/** A signed-in database client for a member: for changes made "by someone else" while a page is open. */
export async function memberClient(creds: { email: string; password: string }): Promise<SupabaseClient> {
  if (!process.env.NEXT_PUBLIC_SUPABASE_URL) process.loadEnvFile(".env.local");
  const client = createClient(process.env.NEXT_PUBLIC_SUPABASE_URL!, process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY!, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
  const { error } = await client.auth.signInWithPassword(creds);
  if (error) throw new Error(`member sign-in failed: ${error.message}`);
  return client;
}

/** Puts a measurement call back to "no feedback, no follow-up" (L-006: own rows only). */
export async function resetFeedback(callId: string) {
  if (!process.env.NEXT_PUBLIC_SUPABASE_URL) process.loadEnvFile(".env.local");
  const db = serviceClient();
  const gone = await db.from("call_feedback").delete().eq("call_id", callId);
  if (gone.error) throw new Error(`could not reset feedback: ${gone.error.message}`);
  const { error } = await db.from("calls").update({ follow_up_status: "none" }).eq("id", callId);
  if (error) throw new Error(`could not reset call: ${error.message}`);
}

/** Signals one member recorded since `since` (service client: members cannot read the table). */
export async function signalsSince(userId: string, since: Date) {
  if (!process.env.NEXT_PUBLIC_SUPABASE_URL) process.loadEnvFile(".env.local");
  const { data, error } = await serviceClient()
    .from("usage_signals")
    .select("signal, area, action")
    .eq("user_id", userId)
    .gte("created_at", since.toISOString());
  if (error) throw new Error(`could not read signals: ${error.message}`);
  return data ?? [];
}
