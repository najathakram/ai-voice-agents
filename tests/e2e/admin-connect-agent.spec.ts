import { randomUUID } from "node:crypto";
import { mkdirSync } from "node:fs";
import { expect, test, type BrowserContext, type Page } from "@playwright/test";
import { createPlatformAdmin, nextTotpCode, type AdminPerson } from "../support/platform";
import { expectNoSeriousA11yViolations } from "./helpers";
import { serviceClient } from "./world";

/**
 * P51: "Phone and agent" on /admin/tenants/[id]. Two businesses per Playwright project: one with the demo seed's draft
 * placeholder agent (not connected), one connected through the database function with FAKE provider ids. The web server has a
 * synthetic Phonic key (playwright.config.ts), so the missing-key sentence is covered by tests/unit/connect-section.test.ts.
 * Connect and Change number are NEVER confirmed here: that would call api.phonic.ai. The dialog is opened and cancelled, and
 * the database is checked to be unchanged. Needs the same local stack as admin.spec.ts (TOTP on). Synthetic data only.
 */
test.describe.configure({ mode: "serial" });

type Cookies = Parameters<BrowserContext["addCookies"]>[0];
const world: { admin: AdminPerson | null; aal1: Cookies; aal2: Cookies; suffix: string; fresh: { id: string; name: string; agentId: string }; live: { id: string; name: string; number: string } } = {
  admin: null,
  aal1: [],
  aal2: [],
  suffix: "",
  fresh: { id: "", name: "", agentId: "" },
  live: { id: "", name: "", number: "" },
};

function db() {
  if (!process.env.NEXT_PUBLIC_SUPABASE_URL) process.loadEnvFile(".env.local");
  return serviceClient();
}

async function formReady(page: Page) {
  await page.waitForFunction(() =>
    [...document.querySelectorAll("form")].some(
      (form) => (form as HTMLElement).offsetParent !== null && Object.keys(form).some((k) => k.startsWith("__reactProps$")),
    ),
  );
}

async function open(page: Page, tenantId: string) {
  await page.context().addCookies(world.aal2);
  await page.goto(`/admin/tenants/${tenantId}`);
  await formReady(page);
}

async function seedTenant(label: string, project: string) {
  const { data, error } = await db()
    .from("tenants")
    .insert({ slug: `${label}-${project}-${world.suffix}`, name: `Connect ${label} ${project} ${world.suffix}`, status: "active", timezone: "America/New_York" })
    .select("id, name")
    .single();
  if (error) throw new Error(`could not seed the business: ${error.message}`);
  return { id: data.id as string, name: data.name as string };
}

test.beforeAll(async ({ browser }) => {
  test.setTimeout(120_000);
  const info = test.info();
  world.suffix = randomUUID().slice(0, 8);
  world.admin = await createPlatformAdmin(db());
  const fresh = await seedTenant("fresh", info.project.name);
  // The demo seed's shape: a draft agent with placeholder ids, and the business's own public number.
  const agent = await db()
    .from("agents")
    .insert({ tenant_id: fresh.id, provider_agent_id: `agent_placeholder_${world.suffix}`, provider_project_id: "proj_placeholder", name: "placeholder", status: "draft" })
    .select("id")
    .single();
  if (agent.error) throw new Error(agent.error.message);
  world.fresh = { ...fresh, agentId: agent.data.id as string };
  const live = await seedTenant("live", info.project.name);
  const number = `+1555${String(Math.floor(Math.random() * 9000) + 1000)}${info.project.name === "mobile" ? "02" : "01"}`.slice(0, 12);
  world.live = { ...live, number };
  const connected = await db().rpc("agent_connect_service", {
    p_tenant_id: live.id,
    p_agent_id: randomUUID(),
    p_provider_project: `proj_e2e_${world.suffix}`,
    p_provider_project_name: "main",
    p_provider_agent_id: `agent_e2e_${world.suffix}`,
    p_number: number,
    p_secret_hash: "e".repeat(64),
    p_actor: null,
  });
  if (connected.error) throw new Error(connected.error.message);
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
  for (const id of [world.fresh.id, world.live.id]) if (id) await db().from("tenants").delete().eq("id", id);
});

test("the code check saves the admin session the later tests reuse", async ({ page }) => {
  test.setTimeout(120_000);
  await page.context().addCookies(world.aal1);
  await page.goto("/admin/verify");
  await formReady(page);
  await page.getByLabel("Code from your authenticator app").filter({ visible: true }).fill(await nextTotpCode(world.admin!));
  await page.getByRole("button", { name: "Check code" }).click();
  await expect(page).toHaveURL(/\/admin$/, { timeout: 15_000 });
  world.aal2 = (await page.context().storageState()).cookies;
});

test("not connected: one number field, a plain confirm step, and cancelling changes nothing", async ({ page }, info) => {
  await open(page, world.fresh.id);
  const section = page.getByTestId("connect-section");
  await expect(section.getByRole("heading", { name: "Phone and agent" })).toBeVisible();
  await expect(section.getByTestId("connect-state")).toHaveText("Not connected.");
  await expect(section.getByTestId("connect-steps")).toHaveCount(0);
  // A number that is not E.164 is said in words and nothing is asked.
  await section.getByLabel("Phone number to connect").fill("5125550100");
  await section.getByRole("button", { name: "Connect" }).click();
  await expect(section.getByTestId("connect-status")).toContainText("plus sign and the country code");
  await expect(page.getByRole("dialog")).toHaveCount(0);
  // A good number opens the confirm step, which says what it does and does not do.
  await section.getByLabel("Phone number to connect").fill("+15125550142");
  await section.getByRole("button", { name: "Connect" }).click();
  const dialog = page.getByRole("dialog");
  await expect(dialog).toContainText(`Connect ${world.fresh.name}?`);
  await expect(dialog).toContainText("cannot take the call right now");
  await expect(dialog).toContainText("does not touch Twilio, buy a number or change any routing");
  mkdirSync("test-results/connect", { recursive: true });
  await page.screenshot({ path: `test-results/connect/confirm-${info.project.name}.png` });
  await dialog.getByRole("button", { name: "Cancel" }).click();
  await expect(dialog).toHaveCount(0);
  await expect(section.getByLabel("Phone number to connect")).toBeFocused();
  const row = await db().from("agents").select("status, provider_agent_id").eq("id", world.fresh.agentId).single();
  expect(row.data).toEqual({ status: "draft", provider_agent_id: `agent_placeholder_${world.suffix}` });
  expect((await db().from("tool_credentials").select("id").eq("tenant_id", world.fresh.id)).data).toEqual([]);
  await expectNoSeriousA11yViolations(page);
});

test("connected: the number, the agent state and the steps left; changing the number has its own confirm step", async ({ page }, info) => {
  await open(page, world.live.id);
  const section = page.getByTestId("connect-section");
  await expect(section.getByTestId("connect-state")).toHaveText("Connected.");
  await expect(section.getByTestId("connect-number")).not.toHaveText("None linked");
  await expect(section.getByTestId("connect-number")).toContainText(world.live.number.slice(-4));
  await expect(section.getByTestId("connect-agent")).toContainText("not published yet");
  const steps = section.getByTestId("connect-steps");
  await expect(steps).toContainText("point the number at Phonic");
  await expect(steps).toContainText("The owner opens Settings, Receptionist, and publishes");
  // The same field changes the number; its confirm step says nothing else changes.
  await section.getByLabel("Change the number").fill("+15125550143");
  await section.getByRole("button", { name: "Change number" }).click();
  const dialog = page.getByRole("dialog");
  await expect(dialog).toContainText(`Change the number for ${world.live.name}?`);
  await expect(dialog).toContainText("Nothing is changed in Twilio");
  await dialog.getByRole("button", { name: "Cancel" }).click();
  const row = await db().from("phone_numbers").select("forwarding_did").eq("tenant_id", world.live.id).single();
  expect(row.data).toEqual({ forwarding_did: world.live.number });
  // The secret is nowhere on the page.
  expect(await page.content()).not.toContain("tool_secret");
  await expectNoSeriousA11yViolations(page);
  mkdirSync("test-results/connect", { recursive: true });
  await page.screenshot({ path: `test-results/connect/connected-${info.project.name}.png`, fullPage: true });
});
