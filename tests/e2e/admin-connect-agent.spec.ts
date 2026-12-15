import { randomUUID } from "node:crypto";
import { mkdirSync } from "node:fs";
import { expect, test, type BrowserContext, type Page } from "@playwright/test";
import { createPlatformAdmin, nextTotpCode, type AdminPerson } from "../support/platform";
import { expectNoSeriousA11yViolations } from "./helpers";
import { serviceClient } from "./world";

/**
 * P51: "Phone and agent" on /admin/tenants/[id]. Four businesses per Playwright project, all seeded with plain inserts (so no
 * audit row is written by the seed): one with the demo seed's draft placeholder agent (not connected), one connected with FAKE
 * provider ids and a live credential, one connected whose credential is revoked (the connection did not finish), one switched
 * off. The web server has a synthetic Phonic key (playwright.config.ts), so the missing-key sentence is covered by
 * tests/unit/connect-section.test.ts. Connect, Change number and Repair are NEVER confirmed here: that would call the Phonic
 * address, which goes nowhere. The dialog is opened and cancelled, and the database is checked to be unchanged. Needs the same local stack as admin.spec.ts (TOTP on). Synthetic data only.
 */
test.describe.configure({ mode: "serial" });

type Cookies = Parameters<BrowserContext["addCookies"]>[0];
const world: { admin: AdminPerson | null; aal1: Cookies; aal2: Cookies; suffix: string; fresh: { id: string; name: string; agentId: string }; live: { id: string; name: string; number: string }; broken: { id: string; name: string }; off: { id: string; name: string } } = {
  admin: null,
  aal1: [],
  aal2: [],
  suffix: "",
  fresh: { id: "", name: "", agentId: "" },
  live: { id: "", name: "", number: "" },
  broken: { id: "", name: "" },
  off: { id: "", name: "" },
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
  // Active agents with fake provider ids, written straight into the tables (the database function would write an audit row).
  const connect = async (t: { id: string }, label: string, number: string | null, credential: boolean) => {
    const agent = await db().from("agents").insert({ tenant_id: t.id, provider_agent_id: `agent_e2e_${label}_${world.suffix}`, provider_project_id: `proj_e2e_${world.suffix}`, provider_project_name: "main", name: "receptionist", status: "active" }).select("id").single();
    if (agent.error) throw new Error(agent.error.message);
    if (number) {
      const row = await db().from("phone_numbers").insert({ tenant_id: t.id, public_number: null, forwarding_did: number, agent_id: agent.data.id });
      if (row.error) throw new Error(row.error.message);
    }
    const cred = await db().from("tool_credentials").insert({ tenant_id: t.id, agent_id: agent.data.id, secret_hash: "e".repeat(64), revoked: !credential });
    if (cred.error) throw new Error(cred.error.message);
    return agent.data.id as string;
  };
  await connect(live, "live", number, true);
  const broken = await seedTenant("broken", info.project.name);
  world.broken = broken;
  await connect(broken, "broken", `+1555${String(Math.floor(Math.random() * 9000) + 1000)}${info.project.name === "mobile" ? "04" : "03"}`.slice(0, 12), false);
  const off = await seedTenant("off", info.project.name);
  world.off = off;
  const offAgent = await connect(off, "off", null, true);
  const disabled = await db().from("agents").update({ status: "disabled" }).eq("id", offAgent);
  if (disabled.error) throw new Error(disabled.error.message);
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
  for (const id of [world.fresh.id, world.live.id, world.broken.id, world.off.id]) {
    if (!id) continue;
    // Opening a business page writes an audit row, and the audit trail is append-only (as in the other admin specs): that one
    // refusal is expected and the business stays; any other error is a real failure.
    const { error } = await db().from("tenants").delete().eq("id", id);
    if (error && !/append-only/.test(error.message)) throw new Error(`cleanup failed: ${error.message}`);
  }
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

test("connected: Repair connection has its own confirm step that says what it does, and cancelling changes nothing", async ({ page }) => {
  await open(page, world.live.id);
  const section = page.getByTestId("connect-section");
  await expect(section.getByTestId("connect-unfinished")).toHaveCount(0);
  await section.getByRole("button", { name: "Repair connection" }).click();
  const dialog = page.getByRole("dialog");
  await expect(dialog).toContainText(`Repair the connection for ${world.live.name}?`);
  await expect(dialog).toContainText("Calls in progress may lose their tools for a moment");
  await expect(dialog).toContainText("The live prompt, greeting and tool list are not touched");
  await dialog.getByRole("button", { name: "Cancel" }).click();
  await expect(dialog).toHaveCount(0);
  expect((await db().from("tool_credentials").select("revoked").eq("tenant_id", world.live.id)).data).toEqual([{ revoked: false }]);
  await expectNoSeriousA11yViolations(page);
});

test("connected without a live credential: says the connection did not finish and offers Repair", async ({ page }) => {
  await open(page, world.broken.id);
  const section = page.getByTestId("connect-section");
  await expect(section.getByTestId("connect-state")).toHaveText("Connected, but the connection did not finish.");
  await expect(section.getByTestId("connect-unfinished")).toContainText("the owner cannot publish");
  await expect(section.getByRole("button", { name: "Repair connection" })).toBeVisible();
  await expectNoSeriousA11yViolations(page);
});

test("a switched-off agent says so and shows no form and no button", async ({ page }) => {
  await open(page, world.off.id);
  const section = page.getByTestId("connect-section");
  await expect(section.getByTestId("connect-state")).toHaveText("Switched off.");
  await expect(section.getByTestId("connect-off")).toBeVisible();
  await expect(section.getByRole("button")).toHaveCount(0);
  await expect(section.locator("input")).toHaveCount(0);
  await expectNoSeriousA11yViolations(page);
});
