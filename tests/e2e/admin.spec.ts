import { randomUUID } from "node:crypto";
import { expect, test, type BrowserContext, type Locator, type Page } from "@playwright/test";
import { createPlatformAdmin, nextTotpCode, type AdminPerson } from "../support/platform";
import { expectNoSeriousA11yViolations, signInWithForm } from "./helpers";
import { createMemberSessionCreds, serviceClient } from "./world";

/**
 * S6 B4: the platform admin console and MFA. Each Playwright project owns its own admin, with a verified TOTP factor made
 * through the real Auth API, so it needs `auth.mfa.totp.enroll_enabled` and `verify_enabled` on the local stack
 * (docs/09-operations.md, Platform admin and MFA). The tests run in order: the code check test saves the aal2 session the
 * later ones reuse (local Auth allows 30 sign-ins per 5 minutes, L-021). The one business created through the form sends
 * one invitation email, so it runs on the desktop project and on the first attempt only (the local mail allowance is 2 an
 * hour and team.spec uses it too).
 */
test.describe.configure({ mode: "serial" });

type Cookies = Parameters<BrowserContext["addCookies"]>[0];
const world: { admin: AdminPerson | null; aal1: Cookies; aal2: Cookies; suffix: string; tenantId: string; tenantName: string } = {
  admin: null,
  aal1: [],
  aal2: [],
  suffix: "",
  tenantId: "",
  tenantName: "",
};

function db() {
  if (!process.env.NEXT_PUBLIC_SUPABASE_URL) process.loadEnvFile(".env.local");
  return serviceClient();
}

/** Signs in through the form. An admin has no business, so the landing page is not Today: wait for the form to leave. */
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

/**
 * A client `type="button"` control does nothing until React has attached its handlers, the same race as the form above (L-050).
 * Wait until the button carries React's props before the first click or key press.
 */
async function controlReady(control: Locator) {
  await expect
    .poll(() => control.evaluate((el) => Object.keys(el).some((k) => k.startsWith("__reactProps$"))), { message: "the control is hydrated" })
    .toBe(true);
}

test.beforeAll(async ({ browser }) => {
  test.setTimeout(120_000);
  const info = test.info();
  world.suffix = randomUUID().slice(0, 8);
  world.admin = await createPlatformAdmin(db());
  const { data, error } = await db()
    .from("tenants")
    .insert({ slug: `adm-${info.project.name}-${world.suffix}`, name: `Admin ${info.project.name} ${world.suffix}`, status: "active", timezone: "America/New_York" })
    .select("id, name")
    .single();
  if (error) throw new Error(`could not seed the business: ${error.message}`);
  world.tenantId = data.id as string;
  world.tenantName = data.name as string;
  // An owner, so the tenant page offers no first owner invitation.
  await createMemberSessionCreds(db(), world.tenantId, "owner", `owner ${world.suffix}`);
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

test("an admin without aal2 is sent to the code check and sees no tenant list", async ({ page }) => {
  await open(page, "aal1", "/admin");
  await expect(page).toHaveURL(/\/admin\/verify$/);
  await expect(page.getByRole("heading", { level: 1, name: "Check your code" })).toBeVisible();
  await expect(page.getByLabel("Code from your authenticator app").filter({ visible: true })).toBeVisible();
  await expect(page.getByTestId("admin-tenants")).toHaveCount(0);
  await expect(page.getByText("Everything you open here is recorded.").filter({ visible: true })).toBeVisible();
  for (const path of ["/admin/operations", "/admin/tenants/new", `/admin/tenants/${world.tenantId}`]) {
    await open(page, "aal1", path);
    await expect(page).toHaveURL(/\/admin\/verify$/);
  }
  await expectNoSeriousA11yViolations(page);
});

test("the code check refuses a wrong code and opens the console with the right one", async ({ page }) => {
  test.setTimeout(120_000);
  await open(page, "aal1", "/admin/verify");
  await formReady(page);
  const code = page.getByLabel("Code from your authenticator app").filter({ visible: true });
  await code.fill("000000");
  await page.getByRole("button", { name: "Check code" }).click();
  await expect(page.getByRole("status").filter({ visible: true }).filter({ hasText: "That code is not right" })).toBeVisible();
  await code.fill(await nextTotpCode(world.admin!));
  await page.getByRole("button", { name: "Check code" }).click();
  await expect(page).toHaveURL(/\/admin$/, { timeout: 15_000 });
  await expect(page.getByRole("heading", { level: 1, name: "Businesses" })).toBeVisible();
  await expect(page.getByText("Platform admin", { exact: true }).filter({ visible: true })).toBeVisible();
  await expect(page.getByTestId("admin-tenants").filter({ visible: true }).getByText(world.tenantName)).toBeVisible();
  // The start page leads with the list; the numbers live on Operations.
  await expect(page.getByTestId("admin-tenants").filter({ visible: true })).toBeVisible();
  const nav = page.getByRole("navigation", { name: "Platform admin" });
  await expect(nav.getByRole("link", { name: "Businesses" })).toHaveAttribute("aria-current", "page");
  await expect(page.getByTestId("admin-metrics")).toHaveCount(0);
  await nav.getByRole("link", { name: "Operations" }).click();
  await expect(page).toHaveURL(/\/admin\/operations$/);
  // Operations also says how billing stands. The e2e server has no alert address, and says so without showing one.
  const billing = page.getByTestId("admin-billing-health").filter({ visible: true });
  await expect(billing.getByRole("heading", { name: "Billing" })).toBeVisible();
  await expect(billing).toContainText("The alert address, email key or sender address is not set, so billing alerts cannot be emailed. Set them in hosting.");
  await expect(billing).toContainText("The billing job");
  // The staff metrics panel sits on Operations, for this admin only.
  await expect(page.getByTestId("admin-metrics").filter({ visible: true }).getByRole("heading", { name: "Operations" })).toBeVisible();
  world.aal2 = (await page.context().storageState()).cookies;
  await expectNoSeriousA11yViolations(page);
  // The visit was recorded.
  const { count } = await db().from("audit_log").select("id", { count: "exact", head: true }).eq("actor_user_id", world.admin!.userId).eq("action", "platform.tenants_listed");
  expect(count ?? 0).toBeGreaterThan(0);
});

test("a person who is not an admin gets the ordinary not found page", async ({ page }) => {
  const staff = await createMemberSessionCreds(db(), world.tenantId, "staff", `staff ${world.suffix}`);
  await signInWithForm(page, staff);
  for (const path of ["/admin", "/admin/verify", "/admin/operations", `/admin/tenants/${world.tenantId}`]) {
    const response = await page.goto(path);
    // Q95 B4: a real 404 and the neutral title, not a 200 with a late not-found body.
    expect(response?.status()).toBe(404);
    await expect(page).toHaveTitle(/Page not found/);
    await expect(page.getByRole("heading", { level: 1, name: "Page not found" })).toBeVisible();
    await expect(page.getByText("Platform admin", { exact: true }).filter({ visible: true })).toHaveCount(0);
  }
});

test("the owner creates a business and invites its first owner", async ({ page }) => {
  test.skip(test.info().project.name !== "desktop", "one invitation email per run keeps inside the local mail limit"); // tamper-ok: the local mail allowance is 2 an hour; the desktop job sends the one email
  test.skip(test.info().retry > 0, "the local mail allowance is spent by the first attempt"); // tamper-ok: a retry would send a third email and fail team.spec
  const slug = `new-${world.suffix}`;
  const email = `first-owner-${world.suffix}@synthetic.test`;
  await open(page, "aal2", "/admin/tenants/new");
  await expect(page.getByRole("heading", { level: 1, name: "New business" })).toBeVisible();
  await expectNoSeriousA11yViolations(page);
  await formReady(page);
  const field = (label: string) => page.getByLabel(label).filter({ visible: true });
  await field("Business name").fill(`New Roofing ${world.suffix}`);
  await expect(field("Short name")).toHaveValue(/^new-roofing-/);
  await field("Short name").fill(slug);
  await field("Time zone").selectOption("America/Chicago");
  await field("First owner email").fill(email);
  await page.getByRole("button", { name: "Create business and invite owner" }).click();
  await expect(page).toHaveURL(/\/admin\/tenants\/[0-9a-f-]{36}\?notice=/, { timeout: 20_000 });
  await expect(page.getByTestId("admin-notice").filter({ visible: true })).toContainText("Business created");
  const { data: t } = await db().from("tenants").select("id, status, timezone, name").eq("slug", slug).single();
  expect(t?.status).toBe("onboarding");
  expect(t?.timezone).toBe("America/Chicago");
  const { data: inv } = await db().from("invitations").select("role, invited_by").eq("tenant_id", t!.id).eq("email", email).single();
  expect(inv?.role).toBe("owner");
  expect(inv?.invited_by).toBeNull();
  const { data: audit } = await db().from("audit_log").select("actor_kind").eq("tenant_id", t!.id).eq("action", "platform.tenant_created").single();
  expect(audit?.actor_kind).toBe("platform_admin");
  // A short name already in use is refused with its own words, and nothing is added.
  await page.goto("/admin/tenants/new");
  await formReady(page);
  await field("Business name").fill("Another");
  await field("Short name").fill(slug);
  await field("First owner email").fill(`other-${world.suffix}@synthetic.test`);
  await page.getByRole("button", { name: "Create business and invite owner" }).click();
  await expect(page.getByRole("status").filter({ visible: true }).filter({ hasText: "already in use" })).toBeVisible();
});

test("suspend and resume go through a confirm dialog and are recorded", async ({ page }) => {
  await open(page, "aal2", `/admin/tenants/${world.tenantId}`);
  await expect(page.getByRole("heading", { level: 1, name: world.tenantName })).toBeVisible();
  await expect(page.getByTestId("admin-go-live")).toHaveCount(0);
  await expectNoSeriousA11yViolations(page);
  const status = async () => (await db().from("tenants").select("status").eq("id", world.tenantId).single()).data?.status;
  const message = (text: string) => page.getByRole("status").filter({ visible: true }).filter({ hasText: text });

  await controlReady(page.getByRole("button", { name: "Suspend", exact: true }));
  await page.getByRole("button", { name: "Suspend", exact: true }).click();
  const dialog = page.getByRole("dialog");
  await expect(dialog).toContainText("lose access");
  await dialog.getByRole("button", { name: "Cancel" }).click();
  await expect(dialog).toHaveCount(0);
  expect(await status()).toBe("active");

  await page.getByRole("button", { name: "Suspend", exact: true }).click();
  await page.getByRole("dialog").getByRole("button", { name: "Suspend", exact: true }).click();
  await expect(message("is suspended")).toBeVisible();
  await expect.poll(status).toBe("suspended");
  await expect(page.getByRole("button", { name: "Resume", exact: true })).toBeVisible();

  await page.getByRole("button", { name: "Resume", exact: true }).click();
  await page.getByRole("dialog").getByRole("button", { name: "Resume", exact: true }).click();
  await expect(message("is active again")).toBeVisible();
  await expect.poll(status).toBe("active");

  const { data: rows } = await db().from("audit_log").select("actor_kind, metadata").eq("tenant_id", world.tenantId).eq("action", "platform.tenant_status_changed").order("id");
  expect(rows?.map((r) => `${r.actor_kind}:${(r.metadata as { to: string }).to}`)).toEqual(["platform_admin:suspended", "platform_admin:active"]);
});

test("the keyboard reaches the console actions and the dialog returns focus", async ({ page }) => {
  await open(page, "aal2", "/admin");
  await expect(page.getByRole("heading", { level: 1, name: "Businesses" })).toBeVisible();
  const newBusiness = page.getByRole("link", { name: "New business" });
  await newBusiness.focus();
  await page.keyboard.press("Enter");
  await expect(page).toHaveURL(/\/admin\/tenants\/new$/);

  await page.goto(`/admin/tenants/${world.tenantId}`);
  const suspend = page.getByRole("button", { name: "Suspend", exact: true });
  await controlReady(suspend);
  await suspend.focus();
  await page.keyboard.press("Enter");
  await expect(page.getByRole("dialog")).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await expect(suspend).toBeFocused();

  // The pilot review is reached from the business page, by keyboard.
  const pilot = page.getByRole("link", { name: "Pilot review" });
  await pilot.focus();
  await page.keyboard.press("Enter");
  await expect(page).toHaveURL(new RegExp(`/admin/tenants/${world.tenantId}/pilot$`));
  await expect(page.getByRole("heading", { level: 1, name: "Pilot review" })).toBeVisible();
});

test("account security shows the set up authenticator app and sends an admin to the console", async ({ page }) => {
  // Needs only a verified factor and a signed-in session, so it runs with the aal1 cookies.
  await open(page, "aal1", "/account/security");
  await expect(page.getByRole("heading", { level: 1, name: "Account security" })).toBeVisible();
  await expect(page.getByText("An authenticator app is set up for your account.").filter({ visible: true })).toBeVisible();
  await expect(page.getByRole("link", { name: "Go to the admin console" })).toBeVisible();
  await expectNoSeriousA11yViolations(page);
});

/** A business that is still being set up and has no owner, with the open first owner invitations given (no email is sent). */
async function seedSettingUp(emails: string[]) {
  const { data, error } = await db()
    .from("tenants")
    .insert({ slug: `up-${test.info().project.name}-${randomUUID().slice(0, 8)}`, name: `Setting up ${test.info().project.name} ${world.suffix}`, status: "onboarding", timezone: "America/New_York" })
    .select("id, name")
    .single();
  if (error) throw new Error(`could not seed the business: ${error.message}`);
  const { error: iError } = await db()
    .from("invitations")
    .insert(emails.map((email) => ({ tenant_id: data.id, email, role: "owner" })));
  if (iError) throw new Error(`could not seed the invitations: ${iError.message}`);
  return { id: data.id as string, name: data.name as string };
}

test("the admin sees the address of an open first owner invitation and withdraws the wrong one", async ({ page }) => {
  const wrong = `typo-${world.suffix}@synthetic.test`;
  const right = `right-${world.suffix}@synthetic.test`;
  const tenant = await seedSettingUp([wrong, right]);
  await open(page, "aal2", `/admin/tenants/${tenant.id}`);
  const list = page.getByRole("list").filter({ hasText: wrong });
  await expect(list.getByText(wrong)).toBeVisible();
  await expect(list.getByText(right)).toBeVisible();
  await expectNoSeriousA11yViolations(page);
  const open_ = async (email: string) => (await db().from("invitations").select("revoked_at").eq("tenant_id", tenant.id).eq("email", email).single()).data?.revoked_at === null;

  const withdraw = page.getByRole("button", { name: `Withdraw the invitation to ${wrong}` });
  await controlReady(withdraw);
  await withdraw.click();
  const dialog = page.getByRole("dialog");
  await expect(dialog).toContainText(`${wrong} will no longer be able to join`);
  await dialog.getByRole("button", { name: "Cancel" }).click();
  await expect(dialog).toHaveCount(0);
  expect(await open_(wrong)).toBe(true);

  await withdraw.click();
  await page.getByRole("dialog").getByRole("button", { name: "Withdraw", exact: true }).click();
  await expect(page.getByRole("status").filter({ visible: true }).filter({ hasText: "Invitation withdrawn." })).toBeVisible();
  await expect(list.getByText(wrong)).toHaveCount(0);
  await expect(page.getByLabel("First owner email")).toBeFocused();
  await expect(page.getByText(right)).toBeVisible();
  expect(await open_(wrong)).toBe(false);
  expect(await open_(right)).toBe(true);
  const { data: rows } = await db().from("audit_log").select("actor_kind, metadata").eq("tenant_id", tenant.id).eq("action", "platform.first_owner_invitation_revoked");
  expect(rows).toEqual([{ actor_kind: "platform_admin", metadata: {} }]);
});

test("a withdraw of an invitation already withdrawn elsewhere is stale, and focus goes to the invitation field", async ({ page }) => {
  const gone = `gone-${world.suffix}@synthetic.test`;
  const kept = `kept-${world.suffix}@synthetic.test`;
  const tenant = await seedSettingUp([gone, kept]);
  await open(page, "aal2", `/admin/tenants/${tenant.id}`);
  const withdraw = page.getByRole("button", { name: `Withdraw the invitation to ${gone}` });
  await controlReady(withdraw);
  await withdraw.click();
  await db().from("invitations").update({ revoked_at: new Date().toISOString() }).eq("tenant_id", tenant.id).eq("email", gone);
  await page.getByRole("dialog").getByRole("button", { name: "Withdraw", exact: true }).click();
  await expect(page.getByRole("status").filter({ visible: true }).filter({ hasText: "Someone changed this business" })).toBeVisible();
  await expect(page.getByText(gone)).toHaveCount(0);
  await expect(page.getByLabel("First owner email")).toBeFocused();
});

test("an owner who joined while the page was open: the withdraw is refused and the page shows the latest", async ({ page }) => {
  const email = `late-${world.suffix}@synthetic.test`;
  const tenant = await seedSettingUp([email]);
  await open(page, "aal2", `/admin/tenants/${tenant.id}`);
  const withdraw = page.getByRole("button", { name: `Withdraw the invitation to ${email}` });
  await controlReady(withdraw);
  await createMemberSessionCreds(db(), tenant.id, "owner", `joined ${world.suffix}`);
  await withdraw.click();
  await page.getByRole("dialog").getByRole("button", { name: "Withdraw", exact: true }).click();
  await expect(page.getByRole("status").filter({ visible: true }).filter({ hasText: "Someone changed this business" })).toBeVisible();
  await expect(page.getByText(email)).toHaveCount(0);
  expect((await db().from("invitations").select("revoked_at").eq("tenant_id", tenant.id).eq("email", email).single()).data?.revoked_at).toBeNull();
});

test("a business that is setting up has an Activate button behind a confirm dialog", async ({ page }) => {
  const tenant = await seedSettingUp([`first-${world.suffix}@synthetic.test`]);
  await open(page, "aal2", `/admin/tenants/${tenant.id}`);
  const status = async () => (await db().from("tenants").select("status").eq("id", tenant.id).single()).data?.status;
  const activate = page.getByRole("button", { name: "Activate", exact: true });
  await controlReady(activate);
  await expect(page.getByTestId("admin-go-live").getByRole("heading", { name: "Before going live" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Suspend", exact: true })).toBeVisible();
  await activate.click();
  const dialog = page.getByRole("dialog");
  await expect(dialog).toContainText(`Activate ${tenant.name}?`);
  await dialog.getByRole("button", { name: "Cancel" }).click();
  await expect(dialog).toHaveCount(0);
  expect(await status()).toBe("onboarding");

  await activate.click();
  await page.getByRole("dialog").getByRole("button", { name: "Activate", exact: true }).click();
  await expect(page.getByRole("status").filter({ visible: true }).filter({ hasText: "is active." })).toBeVisible();
  await expect.poll(status).toBe("active");
  await expect(page.getByRole("button", { name: "Activate", exact: true })).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Suspend", exact: true })).toBeVisible();
  await expect(page.getByTestId("admin-go-live")).toHaveCount(0);
  const { data: rows } = await db().from("audit_log").select("metadata").eq("tenant_id", tenant.id).eq("action", "platform.tenant_status_changed");
  expect(rows?.map((r) => r.metadata)).toEqual([{ from: "onboarding", to: "active" }]);
});
