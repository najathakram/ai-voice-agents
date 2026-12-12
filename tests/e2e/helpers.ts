import AxeBuilder from "@axe-core/playwright";
import { readFileSync } from "node:fs";
import { expect, test, type BrowserContext, type Locator, type Page } from "@playwright/test";
import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { loadWorld, seedCustomers, serviceClient, type Project } from "./world";

/** Who the tests sign in as. Each role is signed in once per Playwright project by `auth.setup.ts`. */
export const ROLES = ["ownerA", "staffA", "ownerB", "ownerC", "ownerBrokenClock"] as const;
export type Role = (typeof ROLES)[number];
export const PROJECTS = ["desktop", "mobile"] as const;

/** Where `auth.setup.ts` saves the signed-in browser state (cookies) for one role in one project. Ignored by git. */
export function authFile(project: string, role: Role): string {
  return `local-data/auth/${project}-${role}.json`;
}

/**
 * Signs in through the form and waits for the Today page (level 1 heading, URL "/"), whatever its wording.
 * Only the setup step and the sign-in test use this: every other test reuses the saved state through `signIn`,
 * because local Supabase Auth allows only 30 sign-ins per 5 minutes per IP.
 */
export async function signInWithForm(page: Page, creds: { email: string; password: string }) {
  await page.goto("/auth/login");
  // A submit before React has attached to the form is a plain browser submit: the page reloads and the
  // fields are empty again. On a busy machine hydration can lag, so wait for it before typing.
  await page.waitForFunction(() => {
    const form = document.querySelector("form");
    return form !== null && Object.keys(form).some((k) => k.startsWith("__reactProps$"));
  });
  await page.getByLabel("Email").fill(creds.email);
  await page.getByLabel("Password").fill(creds.password);
  await page.getByRole("button", { name: "Sign in" }).click();
  await expect(page).toHaveURL(/\/(\?pane=[0-9a-f-]{36})?$/, { timeout: 15_000 });
  await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
}

/**
 * Opens Today as the given person without touching the sign-in form: loads the browser state that
 * `auth.setup.ts` saved for this role and this project (Playwright's storageState), then waits for Today.
 */
export async function signIn(page: Page, creds: { email: string; password: string }) {
  const world = loadWorld();
  const role = ROLES.find((r) => world[r].email === creds.email);
  // A user a spec seeds for itself (not one of the shared roles) has no saved state: sign in through the form.
  if (!role) return signInWithForm(page, creds);
  const state = JSON.parse(readFileSync(authFile(test.info().project.name, role), "utf8")) as { cookies: Parameters<BrowserContext["addCookies"]>[0] };
  await page.context().addCookies(state.cookies);
  await page.goto("/");
  // Today records the call its pane shows in the URL (?pane=, R1), so under load the check can run after that replace.
  await expect(page).toHaveURL(/\/(\?pane=[0-9a-f-]{36})?$/);
  await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
}

/**
 * Waits until the page has a title and the same title has stayed for 250 ms. A screen that refreshes itself (or changes
 * its URL) removes the old <title> and adds the new one in a later commit, so document.title is empty for a moment
 * (measured 1 to 120 ms, L-043); axe reads it once. Fails the test if no title ever appears within `timeout`.
 */
export async function waitForSettledTitle(page: Page, timeout = 10_000) {
  let seen = "";
  let since = 0;
  await expect
    .poll(
      async () => {
        const title = (await page.title()).trim();
        if (title === "" || title !== seen) {
          seen = title;
          since = Date.now();
          return false;
        }
        return Date.now() - since >= 250;
      },
      { message: "the page has no stable title", timeout, intervals: [50] },
    )
    .toBe(true);
}

export async function expectNoSeriousA11yViolations(page: Page, opts: { titleTimeout?: number } = {}) {
  // The page title streams in after the first content; check the finished document, not a half-streamed one.
  await waitForSettledTitle(page, opts.titleTimeout);
  // A message that is still fading in has half its contrast for a moment; check the settled screen.
  await page.evaluate(() =>
    Promise.all(
      document
        .getAnimations()
        .filter((a) => a.effect?.getComputedTiming().iterations !== Infinity)
        .map((a) => a.finished.catch(() => undefined)),
    ),
  );
  // The title can be moved while the page settles: it must still be the settled one at the moment of the check.
  await waitForSettledTitle(page, opts.titleTimeout);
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

/**
 * Waits until React has attached to an element (a selector, or a locator's first match). A key pressed or a value typed
 * before that is lost: the Pause form wipes a date typed early (its field is controlled) and an Enter on a visit button
 * opens nothing (L-050). `fill` and `press` fire before hydration and the screen state never sees them.
 */
export async function hydrated(page: Page, target: string | Locator) {
  if (typeof target === "string") {
    await page.waitForFunction((sel) => {
      const el = document.querySelector(sel);
      return el !== null && Object.keys(el).some((k) => k.startsWith("__reactProps$"));
    }, target);
    return;
  }
  await expect
    .poll(() => target.first().evaluate((el) => Object.keys(el).some((k) => k.startsWith("__reactProps$"))))
    .toBe(true);
}
