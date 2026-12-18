import { randomUUID } from "node:crypto";
import { expect, test, type BrowserContext, type Page } from "@playwright/test";
import { createPlatformAdmin, nextTotpCode, type AdminPerson } from "../support/platform";
import { expectNoSeriousA11yViolations, signInWithForm } from "./helpers";
import { createMemberSessionCreds, serviceClient } from "./world";

/**
 * S6 B7: the pilot review page of one business (/admin/tenants/[id]/pilot). Each Playwright project owns its own admin, with
 * a verified TOTP factor made through the real Auth API, and its own business. Nothing here is skipped: the code check test
 * saves the aal2 session the later tests reuse (local Auth allows 30 sign-ins per 5 minutes, L-021). It needs
 * `auth.mfa.totp.enroll_enabled` and `verify_enabled` on the local stack, which supabase/config.jsonc turns on. Synthetic data only.
 *
 * The business has 2 answered calls (one with a callback) in the LAST full week, 1 answered call this week, ONE person who
 * flagged one call and failed four saves in the last full week. So the page must show "2 of 2" for the last week, "1 of 1"
 * for this week, the real flag counts (they count calls, not people), and "Hidden so no one person's answers can be worked out."
 * instead of the failed-save count. A business with fewer than 3 people who raised any signal in the week hides every signal
 * cell, zeros included: a plain 0 would say what that one person did not do
 * (supabase/tests/database/012_s6_pilot_review.test.sql proves the rule against the database).
 */
test.describe.configure({ mode: "serial" });

type Cookies = Parameters<BrowserContext["addCookies"]>[0];
const world: {
  admin: AdminPerson | null;
  aal1: Cookies;
  aal2: Cookies;
  suffix: string;
  tenantId: string;
  tenantName: string;
  ownerEmail: string;
} = { admin: null, aal1: [], aal2: [], suffix: "", tenantId: "", tenantName: "", ownerEmail: "" };

/**
 * Noon-ish on the Wednesday of the LAST full week in the business zone (America/New_York), so a seeded call stays inside that
 * week whatever moment the run starts (a plain "now minus 7 days" sits on the edge of a week near a Monday midnight).
 * 17:00 UTC is 12:00 or 13:00 in New York.
 */
function lastWeekWednesday(): Date {
  const ny = new Intl.DateTimeFormat("en-CA", { timeZone: "America/New_York", year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date());
  const [y, m, d] = ny.split("-").map(Number) as [number, number, number];
  const today = new Date(Date.UTC(y, m - 1, d));
  const isoDow = today.getUTCDay() === 0 ? 7 : today.getUTCDay();
  return new Date(Date.UTC(y, m - 1, d - (isoDow - 1) - 7 + 2, 17, 0, 0));
}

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

/**
 * L-050: the forms here are controlled client forms on streamed pages. Typing before React has attached is wiped (or the
 * click becomes a plain browser submit that reloads the page), so wait until the VISIBLE form carries React's props.
 */
async function formReady(page: Page) {
  await page.waitForFunction(() =>
    [...document.querySelectorAll("form")].some(
      (form) => (form as HTMLElement).offsetParent !== null && Object.keys(form).some((k) => k.startsWith("__reactProps$")),
    ),
  );
}

const pilotPath = () => `/admin/tenants/${world.tenantId}/pilot`;
const value = (page: Page, key: string) => page.getByTestId(`pilot-value-${key}`).filter({ visible: true });

test.beforeAll(async ({ browser }) => {
  test.setTimeout(120_000);
  const info = test.info();
  world.suffix = randomUUID().slice(0, 8);
  world.admin = await createPlatformAdmin(db());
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

  // Last Wednesday is always inside the last full week; now is always inside this week.
  const lastWeek = lastWeekWednesday();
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
  // One person flagged one call and failed four saves: the flag counts calls and shows; the save count is about one person.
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
  const response = await page.goto(pilotPath());
  expect(response?.status()).toBe(404);
  await expect(page.getByRole("heading", { level: 1, name: "Page not found" })).toBeVisible();
  await expect(page.getByText("Pilot review", { exact: true })).toHaveCount(0);
});

test("the code check opens the console", async ({ page }) => {
  test.setTimeout(120_000);
  await open(page, "aal1", "/admin/verify");
  await formReady(page);
  await page.getByLabel("Code from your authenticator app").filter({ visible: true }).fill(await nextTotpCode(world.admin!));
  await page.getByRole("button", { name: "Check code" }).click();
  await expect(page).toHaveURL(/\/admin$/, { timeout: 15_000 });
  world.aal2 = (await page.context().storageState()).cookies;
});

test("the last full week shows counts, definitions and what is not measured yet", async ({ page }) => {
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
  await expect(page.getByTestId("pilot-not-measured-subscriptions")).toHaveCount(0);
  await expectNoSeriousA11yViolations(page);
});

test("a one-person business shows its flag counts and hides the cells about that person", async ({ page }) => {
  await open(page, "aal2", pilotPath());
  // One call flagged by one person: the real counts show (2 calls recorded, below 20 cases, so a count).
  await expect(value(page, "feedback_wrong_price")).toHaveText("1");
  await expect(value(page, "false_commitments")).toHaveText("1");
  await expect(value(page, "correction_rate")).toHaveText("1 of 2");
  await expect(value(page, "signal_save_failed")).toHaveText(/hidden so no one person.s answers can be worked out/i);
  // One person raised everything this week, so even a signal nobody raised is hidden: a plain 0 would say what that person did not do.
  await expect(value(page, "signal_undo_used")).toHaveText(/hidden so no one person.s answers can be worked out/i);
  // Nobody is named anywhere on the page.
  const body = await page.locator("main").filter({ visible: true }).innerText();
  expect(body).not.toContain(world.ownerEmail);
  expect(body).not.toMatch(/user_id/);
});

test("switching the week through the address changes the numbers", async ({ page }) => {
  await open(page, "aal2", pilotPath());
  const picker = page.getByRole("navigation", { name: "Week" }).filter({ visible: true });
  const thisWeek = picker.getByRole("link", { name: /this week so far/ });
  await expect(thisWeek).not.toHaveAttribute("aria-current", "page");
  await thisWeek.click();
  await expect(page).toHaveURL(/\/pilot\?week=\d{4}-\d{2}-\d{2}$/);
  await expect(page.getByRole("navigation", { name: "Week" }).filter({ visible: true }).getByRole("link", { name: /this week so far/ })).toHaveAttribute("aria-current", "page");
  await expect(value(page, "calls_answered")).toHaveText("1 of 1");
  // Nobody raised anything this week: the flag cells are plain zeros, the signal cells are hidden, not shown as 0.
  await expect(value(page, "feedback_wrong_price")).toHaveText("0");
  await expect(value(page, "signal_save_failed")).toHaveText(/hidden so no one person.s answers can be worked out/i);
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
