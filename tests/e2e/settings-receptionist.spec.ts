import { randomUUID } from "node:crypto";
import { expect, test, type BrowserContext, type Page } from "@playwright/test";
import { expectNoSeriousA11yViolations, signInWithForm } from "./helpers";
import { createMemberSessionCreds, serviceClient } from "./world";

/**
 * P49: the Receptionist settings section. Each Playwright project owns its own business and three people
 * (L-006, L-026); sign-in happens once per person per project (L-021).
 */
type Role = "owner" | "manager" | "staff";
type Cookies = Parameters<BrowserContext["addCookies"]>[0];
const world: { tenantId: string; suffix: string; cookies: Record<Role, Cookies> } = { tenantId: "", suffix: "", cookies: { owner: [], manager: [], staff: [] } };
const vis = { visible: true } as const; // L-034

function db() {
  if (!process.env.NEXT_PUBLIC_SUPABASE_URL) process.loadEnvFile(".env.local");
  return serviceClient();
}

test.beforeAll(async ({ browser }) => {
  const info = test.info();
  world.suffix = randomUUID().slice(0, 8);
  const client = db();
  const { data, error } = await client
    .from("tenants")
    .insert({ slug: `agent-${info.project.name}-${world.suffix}`, name: `Agent ${info.project.name} ${world.suffix} (synthetic)`, status: "active", timezone: "America/New_York" })
    .select("id")
    .single();
  if (error) throw new Error(`could not seed the business: ${error.message}`);
  world.tenantId = data.id as string;
  for (const role of ["owner", "manager", "staff"] as const) {
    const creds = await createMemberSessionCreds(client, world.tenantId, role, `${role} ${world.suffix}`);
    const context = await browser.newContext({ baseURL: info.project.use.baseURL });
    await signInWithForm(await context.newPage(), creds);
    world.cookies[role] = (await context.storageState()).cookies;
    await context.close();
  }
});

/** L-050: the forms are controlled; act only once the section carries React's props. */
async function open(page: Page, role: Role) {
  await page.context().addCookies(world.cookies[role]);
  await page.goto("/settings/receptionist");
  if (role === "staff") return;
  await page.waitForFunction(() =>
    [...document.querySelectorAll('[data-testid="faq-section"] button')].some((b) => Object.keys(b).some((k) => k.startsWith("__reactProps$"))),
  );
}

test("owner: adds a question as a draft, publishes it, adds a price as a draft and approves it, saves the transfer number", async ({ page }) => {
  await open(page, "owner");
  await expect(page.getByRole("heading", { level: 1, name: "Receptionist" })).toBeVisible();
  await expectNoSeriousA11yViolations(page);

  const q = `Free estimates ${world.suffix}?`;
  await page.getByRole("button", { name: "Add a question" }).click();
  await page.getByLabel("Question", { exact: true }).fill(q);
  await page.getByLabel("Answer", { exact: true }).fill("Yes, estimates are free.");
  await page.getByRole("button", { name: "Save draft" }).click();
  await expect(page.getByText("Saved as a draft.")).toBeVisible();
  await expect(page.getByTestId("faq-state")).toHaveText("Draft: not published");
  await expect(page.getByText(q)).toBeVisible();

  await page.getByRole("button", { name: "Publish" }).click();
  await expect(page.getByTestId("faq-state")).toHaveText("Published");
  await expect(page.getByRole("button", { name: "Publish" })).toBeDisabled();

  await page.getByRole("button", { name: "Add a price" }).click();
  await page.getByLabel("Service", { exact: true }).fill(`Drain clearing ${world.suffix}`);
  await page.getByLabel("From ($)", { exact: true }).fill("100");
  await page.getByLabel("To ($)", { exact: true }).fill("250");
  await page.getByRole("button", { name: "Save draft" }).last().click();
  const row = page.getByTestId("price-row").filter({ hasText: `Drain clearing ${world.suffix}` });
  await expect(row.getByText("Draft: not quoted")).toBeVisible();
  await expect(row.getByText("$100.00 to $250.00 per job")).toBeVisible();
  await row.getByRole("button", { name: /^Approve/ }).click();
  await expect(row.getByText("Approved: can be quoted")).toBeVisible();

  await page.getByLabel("Name", { exact: true }).fill("Office");
  await page.getByLabel("Phone number", { exact: true }).fill("not a number");
  await page.getByRole("button", { name: "Save number" }).click();
  await expect(page.getByText("Check the highlighted details and try again.")).toBeVisible();
  await expect(page.getByLabel("Phone number", { exact: true })).toHaveAttribute("aria-invalid", "true");
  await page.getByLabel("Phone number", { exact: true }).fill("+15550100123");
  await page.getByRole("button", { name: "Save number" }).click();
  await expect(page.getByText("Transfer number saved.")).toBeVisible();
  const { data } = await db().from("transfer_destinations").select("phone_e164, active").eq("tenant_id", world.tenantId);
  expect(data).toEqual([{ phone_e164: "+15550100123", active: true }]);
});

test("manager: can write drafts but sees why Publish, Approve and the transfer form are off", async ({ page }) => {
  await open(page, "manager");
  await expect(page.getByRole("button", { name: "Publish" })).toBeDisabled();
  await expect(page.getByText("Only an owner can publish.")).toBeVisible();
  await expect(page.getByTestId("transfer-readonly")).toContainText("Only an owner can change it.");
  await expect(page.getByRole("button", { name: "Save number" })).toHaveCount(0);
  await page.getByRole("button", { name: "Add a price" }).click();
  await page.getByLabel("Service", { exact: true }).fill(`Water heater ${world.suffix}`);
  await page.getByLabel("From ($)", { exact: true }).fill("50");
  await page.getByLabel("To ($)", { exact: true }).fill("60");
  await page.getByRole("button", { name: "Save draft" }).last().click();
  const row = page.getByTestId("price-row").filter({ hasText: `Water heater ${world.suffix}` });
  await expect(row.getByText("Draft: not quoted")).toBeVisible();
  await expect(row.getByRole("button", { name: /^Approve/ })).toBeDisabled();
  await expect(row.getByText("Only an owner can approve.")).toBeVisible();
});

test("staff: sees the permission state, not the screen", async ({ page }) => {
  await open(page, "staff");
  await expect(page.getByTestId("settings-permission-state").filter(vis)).toBeVisible();
  await expect(page.getByRole("button", { name: "Add a question" })).toHaveCount(0);
});
