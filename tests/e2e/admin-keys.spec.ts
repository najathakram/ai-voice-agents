import { randomUUID } from "node:crypto";
import { mkdirSync } from "node:fs";
import { expect, test, type BrowserContext, type Page } from "@playwright/test";
import { createPlatformAdmin, nextTotpCode, type AdminPerson } from "../support/platform";
import { expectNoSeriousA11yViolations, signInWithForm } from "./helpers";
import { createMemberSessionCreds, serviceClient } from "./world";

/**
 * H02 PR-B: /admin/keys. An admin types a provider key, sees only "ends 1234", and the value is never in the page or the
 * database as plaintext; a member gets the ordinary not-found page. FAKE values only, and Test connection is never pressed
 * (that would call a real provider). Each Playwright project saves a DIFFERENT name that no other spec reads (L-026, L-042):
 * with no Account SID in this environment a stored Auth token or Messaging Service SID changes nothing (texts also need
 * TEXTS_LIVE). The rows are deleted when the file ends. Needs the same local stack as admin.spec.ts (TOTP on).
 */
test.describe.configure({ mode: "serial" });

type Cookies = Parameters<BrowserContext["addCookies"]>[0];
const world: { admin: AdminPerson | null; aal1: Cookies; aal2: Cookies; tenantId: string; suffix: string } = { admin: null, aal1: [], aal2: [], tenantId: "", suffix: "" };

function db() {
  if (!process.env.NEXT_PUBLIC_SUPABASE_URL) process.loadEnvFile(".env.local");
  return serviceClient();
}

/** The name and field this project saves, how many Tab presses reach Save from it, and a fake value ending 1234. */
function target(project: string) {
  return project === "mobile"
    ? { name: "TWILIO_PLATFORM_MESSAGING_SERVICE_SID", label: "Messaging Service SID", tabs: 1, value: "MGfake-e2e-synthetic-1234" }
    : { name: "TWILIO_AUTH_TOKEN", label: "Auth token", tabs: 2, value: "fake-e2e-synthetic-token-1234" };
}

async function formReady(page: Page) {
  await page.waitForFunction(() =>
    [...document.querySelectorAll("form")].some(
      (form) => (form as HTMLElement).offsetParent !== null && Object.keys(form).some((k) => k.startsWith("__reactProps$")),
    ),
  );
}

async function open(page: Page, which: "aal1" | "aal2", path: string) {
  if (which === "aal2" && world.aal2.length === 0) throw new Error("the code check test has not saved an admin session");
  await page.context().addCookies(world[which]);
  await page.goto(path);
}

test.beforeAll(async ({ browser }) => {
  test.setTimeout(120_000);
  const info = test.info();
  world.suffix = randomUUID().slice(0, 8);
  world.admin = await createPlatformAdmin(db());
  const { data, error } = await db()
    .from("tenants")
    .insert({ slug: `key-${info.project.name}-${world.suffix}`, name: `Keys ${info.project.name} ${world.suffix}`, status: "active", timezone: "America/New_York" })
    .select("id")
    .single();
  if (error) throw new Error(`could not seed the business: ${error.message}`);
  world.tenantId = data.id as string;
  await db().from("platform_secrets").delete().eq("name", target(info.project.name).name);
  const context = await browser.newContext({ baseURL: info.project.use.baseURL });
  const page = await context.newPage();
  await page.goto("/auth/login");
  await page.waitForFunction(() => {
    const form = document.querySelector("form");
    return form !== null && Object.keys(form).some((k) => k.startsWith("__reactProps$"));
  });
  await page.getByLabel("Email").fill(world.admin.email);
  await page.getByLabel("Password").fill(world.admin.password);
  await page.getByRole("button", { name: "Sign in" }).click();
  await page.waitForURL((url) => !url.pathname.startsWith("/auth/login"), { timeout: 15_000 });
  world.aal1 = (await context.storageState()).cookies;
  await context.close();
});

test.afterAll(async () => {
  await db().from("platform_secrets").delete().eq("name", target(test.info().project.name).name);
});

test("a member gets the ordinary not found page, and an admin below aal2 goes to the code check", async ({ page }) => {
  const staff = await createMemberSessionCreds(db(), world.tenantId, "staff", `staff ${world.suffix}`);
  await signInWithForm(page, staff);
  const response = await page.goto("/admin/keys");
  expect(response?.status()).toBe(404);
  await expect(page).toHaveTitle(/Page not found/);
  await expect(page.getByRole("heading", { level: 1, name: "Page not found" })).toBeVisible();
  await expect(page.getByText("Provider keys")).toHaveCount(0);
  await page.context().clearCookies();
  await open(page, "aal1", "/admin/keys");
  await expect(page).toHaveURL(/\/admin\/verify$/);
});

test("the code check opens the keys page with its checklist and one card per provider", async ({ page }, info) => {
  test.setTimeout(120_000);
  await open(page, "aal1", "/admin/verify");
  await formReady(page);
  await page.getByLabel("Code from your authenticator app").filter({ visible: true }).fill(await nextTotpCode(world.admin!));
  await page.getByRole("button", { name: "Check code" }).click();
  await expect(page).toHaveURL(/\/admin$/, { timeout: 15_000 });
  world.aal2 = (await page.context().storageState()).cookies;
  // Linked from /admin.
  await page.getByRole("navigation", { name: "Platform admin" }).getByRole("link", { name: "Provider keys" }).click();
  await expect(page).toHaveURL(/\/admin\/keys$/);
  await expect(page.getByRole("heading", { level: 1, name: "Provider keys" })).toBeVisible();
  const list = page.getByTestId("keys-checklist");
  await expect(list).toContainText("Go-live checklist");
  await expect(list).toContainText("Apply all database migrations before deploying this code");
  await expect(list).toContainText("Supabase Auth, custom SMTP");
  await expect(list).toContainText("Vault job secrets");
  await expect(list).toContainText("APP_ENV");
  await expect(list).toContainText("TEXTS_LIVE");
  // The pasted addresses are built from APP_BASE_URL (the e2e server's own origin) and point at the real routes.
  const base = info.project.use.baseURL!;
  for (const path of ["/api/webhooks/stripe", "/api/webhooks/phonic", "/api/webhooks/twilio/inbound", "/api/integrations/google/callback"]) {
    await expect(list.getByText(`${base}${path}`, { exact: true })).toBeVisible();
  }
  for (const id of ["stripe", "twilio", "phonic", "google", "resend", "webpush"]) await expect(page.getByTestId(`keys-card-${id}`)).toBeVisible();
  // Six always-mounted status regions, empty until something happens.
  await expect(page.getByTestId(/^keys-status-/)).toHaveCount(6);
  await expectNoSeriousA11yViolations(page);
  mkdirSync("test-results/keys", { recursive: true });
  await page.screenshot({ path: `test-results/keys/keys-${info.project.name}.png`, fullPage: true });
});

test("a key typed by keyboard is stored, shown only as its last four, and never comes back", async ({ page }, info) => {
  const t = target(info.project.name);
  const card = page.getByTestId("keys-card-twilio");
  await open(page, "aal2", "/admin/keys");
  await formReady(page);
  const field = card.getByLabel(t.label, { exact: true });
  await expect(page.getByTestId(`state-${t.name}`)).toHaveText("Not set");
  // Nothing typed: Save and Test are off, with the reason in words.
  await expect(card.getByRole("button", { name: "Save" })).toBeDisabled();
  await expect(card.getByRole("button", { name: "Test connection" })).toBeDisabled();
  await expect(card).toContainText("Type a value to save.");

  // Keyboard only: type in the field, Tab to Save, Enter.
  await field.focus();
  await page.keyboard.type(t.value);
  await expect(card.getByRole("button", { name: "Test connection" })).toBeDisabled();
  await expect(card).toContainText("Save first");
  for (let i = 0; i < t.tabs; i++) await page.keyboard.press("Tab");
  await expect(card.getByRole("button", { name: "Save" })).toBeFocused();
  await page.keyboard.press("Enter");

  const status = page.getByTestId("keys-status-twilio");
  await expect(status).toContainText("Saved:");
  await expect(page.getByTestId(`state-${t.name}`)).toContainText("ends 1234");
  await expect(page.getByTestId(`state-${t.name}`)).toContainText(world.admin!.email);
  await expect(field).toHaveValue("");
  // The other values are still unset, so Test says why it is off. It is never pressed.
  await expect(card.getByRole("button", { name: "Test connection" })).toBeDisabled();
  await expect(card).toContainText("Set the values above first.");

  // The value is nowhere in the page, even after a reload; the database holds ciphertext and the last four only.
  for (const html of [await page.content(), (await page.reload(), await page.content())]) expect(html).not.toContain(t.value);
  await expect(page.getByTestId(`state-${t.name}`)).toContainText("ends 1234");
  const { data: row } = await db().from("platform_secrets").select("ciphertext, last4, iv, auth_tag").eq("name", t.name).single();
  expect(row?.last4).toBe("1234");
  expect(JSON.stringify(row)).not.toContain(t.value);
  const { data: audit } = await db().from("audit_log").select("metadata").eq("action", "platform.secret_set").eq("actor_user_id", world.admin!.userId);
  expect(audit?.map((a) => a.metadata)).toEqual([{ name: t.name }]);
  // The checklist now counts Twilio as partly set.
  await expect(page.getByTestId("keys-checklist")).toContainText("Twilio");
  await expectNoSeriousA11yViolations(page);
});

test("a value the form refuses is said in words and nothing is saved", async ({ page }) => {
  await open(page, "aal2", "/admin/keys");
  await formReady(page);
  const card = page.getByTestId("keys-card-stripe");
  await card.getByLabel("Webhook signing secret").fill("not-a-webhook-secret");
  await card.getByRole("button", { name: "Save" }).click();
  await expect(page.getByTestId("keys-status-stripe")).toContainText("does not look right");
  await expect(card.getByLabel("Webhook signing secret")).toHaveValue("not-a-webhook-secret");
  const { count } = await db().from("platform_secrets").select("name", { count: "exact", head: true }).eq("name", "STRIPE_WEBHOOK_SECRET");
  expect(count).toBe(0);
});

test("a stored value can be cleared by keyboard, after a confirmation, and only its name is audited (Q95 B3)", async ({ page }, info) => {
  const t = target(info.project.name);
  await db().from("platform_secrets").delete().eq("name", t.name);
  const seeded = await db().from("platform_secrets").insert({ name: t.name, ciphertext: "FAKECIPHERTEXT", iv: "FAKEIV", auth_tag: "FAKETAG", last4: "1234", updated_by: world.admin!.userId });
  expect(seeded.error).toBeNull();
  await open(page, "aal2", "/admin/keys");
  await formReady(page);
  const card = page.getByTestId("keys-card-twilio");
  await expect(page.getByTestId(`state-${t.name}`)).toContainText("ends 1234");
  const clear = card.getByRole("button", { name: `Clear ${t.label}` });
  await clear.focus();
  await page.keyboard.press("Enter");
  const dialog = page.getByRole("dialog", { name: `Clear ${t.label}?` });
  await expect(dialog).toBeVisible();
  // Keeping it changes nothing.
  await dialog.getByRole("button", { name: "Keep it" }).click();
  await expect(dialog).toBeHidden();
  await expect(page.getByTestId(`state-${t.name}`)).toContainText("ends 1234");
  await clear.click();
  await dialog.getByRole("button", { name: "Clear it" }).click();
  await expect(page.getByTestId("keys-status-twilio")).toContainText(`Cleared: ${t.label}.`);
  await expect(page.getByTestId(`state-${t.name}`)).toHaveText(/Not set/);
  await expect(clear).toHaveCount(0);
  const { count } = await db().from("platform_secrets").select("name", { count: "exact", head: true }).eq("name", t.name);
  expect(count).toBe(0);
  const { data: audit } = await db().from("audit_log").select("metadata").eq("action", "platform.secret_cleared").eq("actor_user_id", world.admin!.userId);
  expect(audit?.map((a) => a.metadata)).toEqual([{ name: t.name }]);
});
