import { randomUUID } from "node:crypto";
import { expect, test, type BrowserContext, type Page } from "@playwright/test";
import { expectNoSeriousA11yViolations, signInWithForm } from "./helpers";
import { createMemberSessionCreds, serviceClient } from "./world";

/**
 * S6 B1: the Settings area, the Business section, the nav item and the phone More sheet.
 * Each Playwright project owns its own business and three people (L-006, L-026): the owner edits the name here, and
 * no other spec may see that. Sign-in happens once per person per project (L-021); the tests reuse the cookies.
 */
type Role = "owner" | "manager" | "staff";
type Cookies = Parameters<BrowserContext["addCookies"]>[0];

const START = { name: "", timezone: "America/New_York", voicemail: null as string | null };
const world: { tenantId: string; cookies: Record<Role, Cookies> } = { tenantId: "", cookies: { owner: [], manager: [], staff: [] } };

function db() {
  if (!process.env.NEXT_PUBLIC_SUPABASE_URL) process.loadEnvFile(".env.local");
  return serviceClient();
}

test.beforeAll(async ({ browser }) => {
  const info = test.info();
  const suffix = randomUUID().slice(0, 8);
  START.name = `Settings ${info.project.name} ${suffix}`;
  const client = db();
  const { data, error } = await client
    .from("tenants")
    .insert({ slug: `settings-${info.project.name}-${suffix}`, name: START.name, status: "active", timezone: START.timezone })
    .select("id")
    .single();
  if (error) throw new Error(`could not seed the business: ${error.message}`);
  world.tenantId = data.id as string;
  for (const role of ["owner", "manager", "staff"] as const) {
    const creds = await createMemberSessionCreds(client, world.tenantId, role, `${role} ${suffix}`);
    const context = await browser.newContext({ baseURL: info.project.use.baseURL });
    const page = await context.newPage();
    await signInWithForm(page, creds);
    world.cookies[role] = (await context.storageState()).cookies;
    await context.close();
  }
});

async function resetBusiness() {
  const { error } = await db().from("tenants").update({ name: START.name, timezone: START.timezone, voicemail_number: null }).eq("id", world.tenantId);
  if (error) throw new Error(`could not reset the business: ${error.message}`);
}

async function businessRow() {
  const { data, error } = await db().from("tenants").select("name, timezone, voicemail_number").eq("id", world.tenantId).single();
  if (error) throw new Error(error.message);
  return data;
}

/** L-034: on a streamed page a text locator can also match the hidden copy; only the visible one counts. */
const vis = { visible: true } as const;

/**
 * L-050: the business form is controlled, so typing before hydration is wiped when React takes over. The owner's form
 * is waited for until the visible copy carries React's props.
 */
async function open(page: Page, role: Role, path: string) {
  await page.context().addCookies(world.cookies[role]);
  await page.goto(path);
  if (role !== "owner" || !/^\/settings(\/business)?$/.test(path)) return;
  await page.waitForFunction(() =>
    [...document.querySelectorAll('section[aria-labelledby="business-heading"] form')].some(
      (form) => (form as HTMLElement).offsetParent !== null && Object.keys(form).some((k) => k.startsWith("__reactProps$")),
    ),
  );
}

const isMobile = () => test.info().project.name === "mobile";

test.describe("owner", () => {
  test.beforeEach(resetBusiness);

  test("/settings opens Business, the owner edits, sees Saved with Undo, and Undo puts it back", async ({ page }) => {
    await open(page, "owner", "/settings");
    await expect(page).toHaveURL(/\/settings\/business$/);
    await expect(page.getByRole("heading", { level: 1, name: "Business" })).toBeVisible();
    const name = page.getByLabel("Business name").filter(vis);
    await expect(name).toHaveValue(START.name);

    await name.fill(`${START.name} renamed`);
    await page.getByLabel("Voicemail number").filter(vis).fill("(555) 010-0142");
    await page.getByRole("button", { name: "Save changes" }).click();

    await expect(page.getByText("Business settings saved.").filter(vis)).toBeVisible();
    await expect.poll(async () => (await businessRow()).name).toBe(`${START.name} renamed`);
    expect((await businessRow()).voicemail_number).toBe("+15550100142");
    await expect(page.getByLabel("Voicemail number").filter(vis)).toHaveValue("(555) 010-0142");

    await page.getByRole("button", { name: "Undo" }).click();
    await expect(page.getByText("Business settings put back.").filter(vis)).toBeVisible();
    await expect.poll(async () => (await businessRow()).name).toBe(START.name);
    expect((await businessRow()).voicemail_number).toBeNull();
    await expect(name).toHaveValue(START.name);
    await expect(page.getByLabel("Voicemail number").filter(vis)).toHaveValue("");
  });

  test("a voicemail value that is not a phone number is explained and nothing is saved", async ({ page }) => {
    await open(page, "owner", "/settings/business");
    await page.getByLabel("Voicemail number").filter(vis).fill("call me");
    await page.getByRole("button", { name: "Save changes" }).click();
    await expect(page.getByText("Enter a phone number with area code, like (512) 555-0142.").filter(vis)).toBeVisible();
    expect((await businessRow()).voicemail_number).toBeNull();
  });

  test("Save says why it is off until something changes", async ({ page }) => {
    await open(page, "owner", "/settings/business");
    await expect(page.getByRole("button", { name: "Save changes" })).toBeDisabled();
    await expect(page.getByText("Nothing to save yet.").filter(vis)).toBeVisible();
    await page.getByLabel("Business name").filter(vis).fill(`${START.name} x`);
    await expect(page.getByRole("button", { name: "Save changes" })).toBeEnabled();
  });

  test("a save over someone else's newer change is refused with Load latest", async ({ page }) => {
    await open(page, "owner", "/settings/business");
    await expect(page.getByLabel("Business name").filter(vis)).toHaveValue(START.name);
    const { error } = await db().from("tenants").update({ name: `${START.name} by someone else` }).eq("id", world.tenantId);
    if (error) throw new Error(error.message);

    await page.getByLabel("Business name").filter(vis).fill(`${START.name} mine`);
    await page.getByRole("button", { name: "Save changes" }).click();
    await expect(page.getByText("Someone else changed these settings. Load the latest and try again.").filter(vis)).toBeVisible();
    expect((await businessRow()).name).toBe(`${START.name} by someone else`);

    await page.getByRole("button", { name: "Load latest" }).click();
    await expect(page.getByLabel("Business name").filter(vis)).toHaveValue(`${START.name} by someone else`);
    await expect(page.getByText("Someone else changed these settings.")).toBeHidden();
  });

  test("keyboard path: name, time zone, voicemail and Save are reached with Tab and saved with Enter", async ({ page }) => {
    await open(page, "owner", "/settings/business");
    const name = page.getByLabel("Business name").filter(vis);
    await name.focus();
    await page.keyboard.press("ControlOrMeta+A");
    await page.keyboard.type(`${START.name} keys`);
    await page.keyboard.press("Tab");
    await expect(page.getByLabel("Time zone").filter(vis)).toBeFocused();
    await page.keyboard.press("Tab");
    await expect(page.getByLabel("Voicemail number").filter(vis)).toBeFocused();
    await page.keyboard.press("Tab");
    await expect(page.getByRole("button", { name: "Save changes" })).toBeFocused();
    await page.keyboard.press("Enter");
    await expect(page.getByText("Business settings saved.").filter(vis)).toBeVisible();
    await expect.poll(async () => (await businessRow()).name).toBe(`${START.name} keys`);
  });

  test("no serious accessibility problems on the Business screen", async ({ page }) => {
    await open(page, "owner", "/settings/business");
    await expect(page.getByLabel("Business name").filter(vis)).toBeVisible();
    await expectNoSeriousA11yViolations(page);
  });

  test("Settings is in the sidebar on a desktop", async ({ page }) => {
    test.skip(isMobile(), "the sidebar is a phone sheet; the phone path is the More test");
    await open(page, "owner", "/");
    await page.getByRole("link", { name: "Settings", exact: true }).click();
    await expect(page).toHaveURL(/\/settings\/business$/);
    await expect(page.getByRole("link", { name: "Settings", exact: true })).toHaveAttribute("aria-current", "page");
  });

  test("on a phone, Settings is in the More sheet, which also has Sign out", async ({ page }) => {
    test.skip(!isMobile(), "phone only");
    await open(page, "owner", "/");
    await page.getByRole("button", { name: "More" }).click();
    const sheet = page.getByRole("dialog", { name: "More" });
    await expect(sheet).toBeVisible();
    await expect(sheet.getByRole("button", { name: "Sign out" })).toBeVisible();
    await sheet.getByRole("link", { name: "Settings", exact: true }).click();
    await expect(page).toHaveURL(/\/settings\/business$/);
    await expect(sheet).toBeHidden();
    await expect(page.getByLabel("Business name").filter(vis)).toBeVisible();
  });
});

test.describe("manager", () => {
  test.beforeEach(resetBusiness);

  test("reads the Business section and cannot change it", async ({ page }) => {
    await open(page, "manager", "/settings");
    await expect(page).toHaveURL(/\/settings\/business$/);
    await expect(page.getByRole("heading", { level: 1, name: "Business" })).toBeVisible();
    await expect(page.getByTestId("business-name-value").filter(vis)).toHaveText(START.name);
    await expect(page.getByText("Only an owner can change business settings.").filter(vis)).toBeVisible();
    await expect(page.getByLabel("Business name")).toHaveCount(0);
    await expect(page.getByRole("button", { name: "Save changes" })).toHaveCount(0);
    await expectNoSeriousA11yViolations(page);
  });
});

test.describe("staff", () => {
  test("sees the permission state at /settings and at /settings/business, and no Settings link", async ({ page }) => {
    for (const path of ["/settings", "/settings/business"]) {
      await open(page, "staff", path);
      await expect(page.getByTestId("settings-permission-state").first()).toBeVisible();
      await expect(page.getByText("Only owners and managers can change settings.").filter(vis)).toBeVisible();
      await expect(page.getByLabel("Business name")).toHaveCount(0);
    }
    await expectNoSeriousA11yViolations(page);
    await page.getByRole("link", { name: "Go to Today" }).click();
    await expect(page).toHaveURL(/\/(\?pane=[0-9a-f-]{36})?$/);
    await expect(page.getByRole("link", { name: "Settings", exact: true })).toHaveCount(0);
    if (isMobile()) {
      await page.getByRole("button", { name: "More" }).click();
      const sheet = page.getByRole("dialog", { name: "More" });
      await expect(sheet.getByRole("button", { name: "Sign out" })).toBeVisible();
      await expect(sheet.getByRole("link", { name: "Settings", exact: true })).toHaveCount(0);
    }
  });
});

test("an owner sees Alerts in the Settings list, opens it, and goes back to a section with focus in the page", async ({ page }) => {
  await open(page, "owner", "/settings/business");
  const list = page.getByRole("navigation", { name: "Settings sections" });
  await expect(list.getByRole("link").last()).toHaveText("Alert settings");
  await list.getByRole("link", { name: "Alert settings" }).click();
  await expect(page).toHaveURL(/\/settings\/notifications$/);
  await expect(page.getByRole("heading", { level: 1, name: "Alert settings" })).toBeVisible();
  await expect(list.getByRole("link", { name: "Alert settings" })).toHaveAttribute("aria-current", "page");
  await expect(list.getByRole("link", { name: "Business" })).not.toHaveAttribute("aria-current", "page");
  await expect.poll(() => page.evaluate(() => document.activeElement?.id)).toBe("settings-content");
  await list.getByRole("link", { name: "Business" }).click();
  await expect(page).toHaveURL(/\/settings\/business$/);
  await expect.poll(() => page.evaluate(() => document.activeElement?.id)).toBe("settings-content");
});

test("staff still reach Alerts, with no Settings list", async ({ page }) => {
  await open(page, "staff", "/settings/notifications");
  await expect(page.getByRole("heading", { level: 1, name: "Alert settings" })).toBeVisible();
  await expect(page.getByRole("navigation", { name: "Settings sections" })).toHaveCount(0);
});
