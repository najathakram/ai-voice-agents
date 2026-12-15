import { randomUUID } from "node:crypto";
import { expect, test, type BrowserContext } from "@playwright/test";
import { expectNoSeriousA11yViolations, signInWithForm } from "./helpers";
import { createMemberSessionCreds, serviceClient } from "./world";

/** P52: the Call forwarding page. Each project owns its business and people (L-006, L-026); sign-in once per person (L-021). */
type Role = "owner" | "staff";
type Cookies = Parameters<BrowserContext["addCookies"]>[0];
const world: { tenantId: string; cookies: Record<Role, Cookies> } = { tenantId: "", cookies: { owner: [], staff: [] } };

function db() {
  if (!process.env.NEXT_PUBLIC_SUPABASE_URL) process.loadEnvFile(".env.local");
  return serviceClient();
}

test.beforeAll(async ({ browser }) => {
  const info = test.info();
  const suffix = randomUUID().slice(0, 8);
  const client = db();
  const { data, error } = await client
    .from("tenants")
    .insert({ slug: `fwd-${info.project.name}-${suffix}`, name: `Forwarding ${info.project.name} ${suffix}`, status: "active", timezone: "America/New_York" })
    .select("id")
    .single();
  if (error) throw new Error(`could not seed the business: ${error.message}`);
  world.tenantId = data.id as string;
  for (const role of ["owner", "staff"] as const) {
    const creds = await createMemberSessionCreds(client, world.tenantId, role, `${role} ${suffix}`);
    const context = await browser.newContext({ baseURL: info.project.use.baseURL });
    const page = await context.newPage();
    await signInWithForm(page, creds);
    world.cookies[role] = (await context.storageState()).cookies;
    await context.close();
  }
});

test("with no number mapped the page says so plainly, and the steps, test and off path are there", async ({ page }) => {
  await page.context().addCookies(world.cookies.owner);
  await page.goto("/settings/forwarding");
  await expect(page.getByRole("heading", { level: 1, name: "Call forwarding" })).toBeVisible();
  await expect(page.getByText("oiee staff connect it").first()).toBeVisible();
  await expect(page.getByRole("heading", { name: "Turn forwarding on" })).toBeVisible();
  await expect(page.getByText("**67*")).toHaveCount(0);
  await expect(page.getByText("check with yours before you rely on them")).toBeVisible();
  await expect(page.getByRole("heading", { name: "Test it" })).toBeVisible();
  await expect(page.getByRole("heading", { name: "Turn forwarding off" })).toBeVisible();
  await expect(page.getByRole("link", { name: "Pause", exact: true }).first()).toHaveAttribute("href", "/settings/pause");
  await expectNoSeriousA11yViolations(page);
});

test("a mapped number is shown and used in the codes; the nav lists the page", async ({ page }) => {
  // Synthetic numbers, unique across projects and runs (phone numbers are unique across businesses).
  const tail = () => String(Math.floor(1000 + Math.random() * 9000));
  const pub = `+1555010${tail()}`;
  const did = `+1555015${tail()}`;
  const { error } = await db().from("phone_numbers").insert({ tenant_id: world.tenantId, public_number: pub, forwarding_did: did });
  if (error) throw new Error(error.message);
  await page.context().addCookies(world.cookies.owner);
  await page.goto("/settings/forwarding");
  const national = did.slice(2);
  await expect(page.getByTestId("oiee-number")).toHaveText(`(${national.slice(0, 3)}) ${national.slice(3, 6)}-${national.slice(6)}`);
  await expect(page.getByText(`**67*${national}#`)).toBeVisible();
  await expect(page.getByText(`**61*${national}#`)).toBeVisible();
  await expect(page.getByRole("navigation", { name: "Settings sections" }).getByRole("link", { name: "Call forwarding" }).first()).toBeVisible();
});

test("staff get the permission state", async ({ page }) => {
  await page.context().addCookies(world.cookies.staff);
  await page.goto("/settings/forwarding");
  await expect(page.getByTestId("settings-permission-state")).toBeVisible();
});
