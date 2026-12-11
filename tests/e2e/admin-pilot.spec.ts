import { randomUUID } from "node:crypto";
import { expect, test, type BrowserContext, type Page } from "@playwright/test";
import { createPlatformAdmin, nextTotpCode, probeTotpVerify, type AdminPerson } from "../support/platform";
import { expectNoSeriousA11yViolations, signInWithForm } from "./helpers";
import { createMemberSessionCreds, serviceClient } from "./world";

/**
 * S6 B7: the pilot review page of one business (/admin/tenants/[id]/pilot). Each Playwright project owns its own admin and
 * its own business. The tests that need an aal2 session are skipped, with the reason, while local Auth has TOTP verify off
 * (docs/09-operations.md, "Platform admin and MFA"); the redirect and not-found tests need no code. Synthetic data only.
 *
 * The business has 2 answered calls (one with a callback) in the LAST full week, 1 answered call this week, ONE person who
 * flagged one call and failed four saves in the last full week. So the page must show "2 of 2" for the last week, "1 of 1"
 * for this week, and "Fewer than 3 people" instead of the flag and the failed-save counts.
 */
test.describe.configure({ mode: "serial" });

type Cookies = Parameters<BrowserContext["addCookies"]>[0];
const world: {
  admin: AdminPerson | null;
  totpVerify: boolean;
  aal1: Cookies;
  aal2: Cookies;
  suffix: string;
  tenantId: string;
  tenantName: string;
  ownerEmail: string;
} = { admin: null, totpVerify: false, aal1: [], aal2: [], suffix: "", tenantId: "", tenantName: "", ownerEmail: "" };
const NEEDS_VERIFY = "TOTP verify is off in supabase/config.jsonc; runs after the lead enables it (docs/09-operations.md, Platform admin and MFA)";

function db() {
  if (!process.env.NEXT_PUBLIC_SUPABASE_URL) process.loadEnvFile(".env.local");
  return serviceClient();
}

async function signInNoBusiness(page: Page, creds: { email: string; password: string }) {
  await page.goto("/auth/login");
  await page.waitForFunction(() => {
    const form = document.querySelector("form");
    return form !== null && Object.keys(form).some((k) => k.startsWith("__reactProps$"));
  });
  await page.getByLabel("Email").fill(creds.email);
  await page.getByLabel("Password").fill(creds.password);
  await page.getByRole("button", { name: "Sign in" }).click();
  await page.waitForURL((url) => !url.pathname.startsWith("/auth/login"), { timeout: 15_000 });
}

const pilotPath = () => `/admin/tenants/${world.tenantId}/pilot`;
const value = (page: Page, key: string) => page.getByTestId(`pilot-value-${key}`).filter({ visible: true });

test.beforeAll(async ({ browser }) => {
  test.setTimeout(120_000);
  const info = test.info();
  world.suffix = randomUUID().slice(0, 8);
  world.admin = await createPlatformAdmin(db());
  world.totpVerify = await probeTotpVerify(world.admin);
  const { data, error } = await db()
    .from("tenants")
    .insert({ slug: `pil-${info.project.name}-${world.suffix}`, name: `Pilot ${info.project.name} ${world.suffix}`, status: "active", timezone: "America/New_York" })
    .select("id, name")
    .single();
  if (error) throw new Error(`could not seed the business: ${error.message}`);
  world.tenantId = data.id as string;
  world.tenantName = data.name as string;
  const owner = await createMemberSessionCreds(db(), world.tenantId, "owner", `owner ${world.suffix}`);
  world.ownerEmail = owner.email;

  // A week ago is always inside the last full week; now is always inside this week.
  const lastWeek = new Date(Date.now() - 7 * 86_400_000);
  const lastWeek2 = new Date(lastWeek.getTime() + 60_000);
  const call = (n: number, disposition: string, at: Date) => ({
    tenant_id: world.tenantId,
    provider_conversation_id: `conv_pil-${world.suffix}-${info.project.name}-${n}`,
    status: "completed",
    disposition,
    duration_seconds: 90,
    started_at: at.toISOString(),
  });
  const { data: calls, error: cError } = await db()
    .from("calls")
    .insert([call(1, "info_only", lastWeek), call(2, "callback_requested", lastWeek2), call(3, "info_only", new Date())])
    .select("id, provider_conversation_id");
  if (cError) throw new Error(`could not seed calls: ${cError.message}`);
  const first = calls!.find((c) => String(c.provider_conversation_id).endsWith("-1"))!;
  // One person flagged one call and failed four saves: both cells are built from fewer than 3 people.
  const { error: fError } = await db().from("call_feedback").insert({ tenant_id: world.tenantId, call_id: first.id, user_id: owner.userId, reason: "wrong_price", created_at: lastWeek.toISOString() });
  if (fError) throw new Error(`could not seed feedback: ${fError.message}`);
  const { error: sError } = await db()
    .from("usage_signals")
    .insert(Array.from({ length: 4 }, () => ({ tenant_id: world.tenantId, user_id: owner.userId, signal: "save_failed", area: "calls", action: "call.follow_up", created_at: lastWeek.toISOString() })));
  if (sError) throw new Error(`could not seed signals: ${sError.message}`);

  const context = await browser.newContext({ baseURL: info.project.use.baseURL });
  const page = await context.newPage();
  await signInNoBusiness(page, world.admin);
  world.aal1 = (await context.storageState()).cookies;
  await context.close();
});

async function open(page: Page, which: "aal1" | "aal2", path: string) {
  if (which === "aal2" && world.aal2.length === 0) throw new Error("the code check test has not saved an admin session");
  await page.context().addCookies(world[which]);
  await page.goto(path);
}

test("an admin without aal2 is sent to the code check and sees no review", async ({ page }) => {
  await open(page, "aal1", pilotPath());
  await expect(page).toHaveURL(/\/admin\/verify$/);
  await expect(page.getByRole("heading", { level: 1, name: "Check your code" })).toBeVisible();
  await expect(page.getByTestId("pilot-not-measured")).toHaveCount(0);
  await expect(page.getByText(world.tenantName)).toHaveCount(0);
});

test("a person who is not an admin gets the ordinary not found page", async ({ page }) => {
  const staff = await createMemberSessionCreds(db(), world.tenantId, "staff", `staff ${world.suffix}`);
  await signInWithForm(page, staff);
  await page.goto(pilotPath());
  await expect(page.getByRole("heading", { level: 1, name: "Page not found" })).toBeVisible();
  await expect(page.getByText("Pilot review", { exact: true })).toHaveCount(0);
});

test("the code check opens the console", async ({ page }) => {
  test.skip(!world.totpVerify, NEEDS_VERIFY);
  test.setTimeout(120_000);
  await open(page, "aal1", "/admin/verify");
  await page.getByLabel("Code from your authenticator app").filter({ visible: true }).fill(await nextTotpCode(world.admin!));
  await page.getByRole("button", { name: "Check code" }).click();
  await expect(page).toHaveURL(/\/admin$/, { timeout: 15_000 });
  world.aal2 = (await page.context().storageState()).cookies;
});

test("the last full week shows counts, definitions and what is not measured yet", async ({ page }) => {
  test.skip(!world.totpVerify, NEEDS_VERIFY);
  await open(page, "aal2", pilotPath());
  await expect(page.getByRole("heading", { level: 1, name: "Pilot review" })).toBeVisible();
  await expect(page.getByText(world.tenantName).filter({ visible: true }).first()).toBeVisible();
  // Two answered calls, below 20 cases: a count, never a percentage.
  await expect(value(page, "calls_answered")).toHaveText("2 of 2");
  await expect(value(page, "callbacks_recorded")).toHaveText("1");
  await expect(page.getByTestId("pilot-metric-calls_answered").filter({ visible: true })).toContainText("Calls that finished and were not spam");
  await expect(page.getByTestId("pilot-group-results").filter({ visible: true })).not.toContainText("%");
  // Metrics with no source say what they need.
  const missing = page.getByTestId("pilot-not-measured-knowledge_answered").filter({ visible: true });
  await expect(missing).toContainText("Not measured yet (needs S3)");
  await expect(page.getByTestId("pilot-not-measured-subscriptions").filter({ visible: true })).toContainText("Not measured yet (needs S5)");
  await expectNoSeriousA11yViolations(page);
});

test("a cell built from one person is shown as fewer than 3 people", async ({ page }) => {
  test.skip(!world.totpVerify, NEEDS_VERIFY);
  await open(page, "aal2", pilotPath());
  await expect(value(page, "feedback_wrong_price")).toHaveText(/fewer than 3 people/i);
  await expect(value(page, "signal_save_failed")).toHaveText(/fewer than 3 people/i);
  await expect(value(page, "correction_rate")).toHaveText(/fewer than 3 people/i);
  // A signal nobody raised is a plain zero, not a hidden cell.
  await expect(value(page, "signal_undo_used")).toHaveText("0");
  // Nobody is named anywhere on the page.
  const body = await page.locator("main").innerText();
  expect(body).not.toContain(world.ownerEmail);
  expect(body).not.toMatch(/user_id/);
});

test("switching the week through the address changes the numbers", async ({ page }) => {
  test.skip(!world.totpVerify, NEEDS_VERIFY);
  await open(page, "aal2", pilotPath());
  const picker = page.getByRole("navigation", { name: "Week" }).filter({ visible: true });
  const thisWeek = picker.getByRole("link", { name: /this week so far/ });
  await expect(thisWeek).not.toHaveAttribute("aria-current", "page");
  await thisWeek.click();
  await expect(page).toHaveURL(/\/pilot\?week=\d{4}-\d{2}-\d{2}$/);
  await expect(page.getByRole("navigation", { name: "Week" }).filter({ visible: true }).getByRole("link", { name: /this week so far/ })).toHaveAttribute("aria-current", "page");
  await expect(value(page, "calls_answered")).toHaveText("1 of 1");
  await expect(value(page, "signal_save_failed")).toHaveText("0");
  // The address alone selects the same week, and an unusable value falls back to the last full week instead of an error.
  const url = page.url();
  await page.goto(url);
  await expect(value(page, "calls_answered")).toHaveText("1 of 1");
  await page.goto(`${pilotPath()}?week=not-a-date`);
  await expect(value(page, "calls_answered")).toHaveText("2 of 2");
  await page.goto(`${pilotPath()}?week=2999-01-04`);
  await expect(page.getByRole("heading", { level: 1, name: "Pilot review" })).toBeVisible();
  await expect(value(page, "calls_answered")).toHaveText("2 of 2");
});

test("the keyboard reaches the week links and the visit is recorded", async ({ page }) => {
  test.skip(!world.totpVerify, NEEDS_VERIFY);
  await open(page, "aal2", pilotPath());
  const link = page.getByRole("navigation", { name: "Week" }).filter({ visible: true }).getByRole("link").nth(2);
  await link.focus();
  await page.keyboard.press("Enter");
  await expect(page).toHaveURL(/\/pilot\?week=\d{4}-\d{2}-\d{2}$/);
  await expect(page.getByRole("heading", { level: 1, name: "Pilot review" })).toBeVisible();
  const { data } = await db().from("audit_log").select("actor_kind, metadata").eq("tenant_id", world.tenantId).eq("action", "platform.pilot_viewed");
  expect((data ?? []).length).toBeGreaterThan(0);
  for (const row of data ?? []) {
    expect(row.actor_kind).toBe("platform_admin");
    expect(Object.keys(row.metadata as object)).toEqual(["week_start"]);
  }
});
