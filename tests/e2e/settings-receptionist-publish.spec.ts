import { randomBytes, randomUUID } from "node:crypto";
import { expect, test, type BrowserContext, type Page } from "@playwright/test";
import { expectNoSeriousA11yViolations, signInWithForm } from "./helpers";
import { createMemberSessionCreds, serviceClient } from "./world";

/**
 * P50: the Publish section on the Receptionist screen, in its not-connected and connected states. Nothing here reaches
 * Phonic: publishing refuses before any call (the tool secret is not wired), and rolling back an old release is refused
 * on its safety wording. Each Playwright project owns its own business (L-006, L-026).
 */
type Role = "owner" | "manager";
type Cookies = Parameters<BrowserContext["addCookies"]>[0];
const world: { tenantId: string; agentId: string; suffix: string; cookies: Record<Role, Cookies> } = { tenantId: "", agentId: "", suffix: "", cookies: { owner: [], manager: [] } };

function db() {
  if (!process.env.NEXT_PUBLIC_SUPABASE_URL) process.loadEnvFile(".env.local");
  return serviceClient();
}

test.describe.configure({ mode: "serial" });

test.beforeAll(async ({ browser }) => {
  const info = test.info();
  world.suffix = randomUUID().slice(0, 8);
  const client = db();
  const { data, error } = await client
    .from("tenants")
    .insert({ slug: `pub-${info.project.name}-${world.suffix}`, name: `Publish ${info.project.name} ${world.suffix} (synthetic)`, status: "active", timezone: "America/New_York" })
    .select("id")
    .single();
  if (error) throw new Error(`could not seed the business: ${error.message}`);
  world.tenantId = data.id as string;
  for (const role of ["owner", "manager"] as const) {
    const creds = await createMemberSessionCreds(client, world.tenantId, role, `${role} ${world.suffix}`);
    const context = await browser.newContext({ baseURL: info.project.use.baseURL });
    await signInWithForm(await context.newPage(), creds);
    world.cookies[role] = (await context.storageState()).cookies;
    await context.close();
  }
});

async function open(page: Page, role: Role) {
  await page.context().addCookies(world.cookies[role]);
  await page.goto("/settings/receptionist");
  await page.waitForFunction(() => [...document.querySelectorAll('[data-testid="faq-section"] button')].some((b) => Object.keys(b).some((k) => k.startsWith("__reactProps$"))));
}

test("not connected: a plain sentence says the platform admin connects it, and there is no button", async ({ page }) => {
  await open(page, "owner");
  const section = page.getByTestId("publish-section");
  await expect(section.getByTestId("publish-missing")).toContainText("not connected to the phone service yet");
  await expect(section.getByTestId("publish-missing")).toContainText("platform admin");
  await expect(section.getByRole("button")).toHaveCount(0);
  await expectNoSeriousA11yViolations(page);
});

test("an agent without a tool credential reads as not connected, with the same sentence and no button", async ({ page }) => {
  const client = db();
  const agent = await client
    .from("agents")
    .insert({ tenant_id: world.tenantId, provider_agent_id: `agent_pub_${world.suffix}`, provider_project_id: "main", name: `pub-${world.suffix}`, status: "active", published_version: 1 })
    .select("id")
    .single();
  if (agent.error) throw new Error(agent.error.message);
  world.agentId = agent.data.id as string;
  await open(page, "owner");
  const section = page.getByTestId("publish-section");
  await expect(section.getByTestId("publish-missing")).toContainText("not connected to the phone service yet");
  await expect(section.getByRole("button")).toHaveCount(0);
});

test("connected: the owner sees what is live and a plain confirm step; roll back is refused on changed safety wording; a manager sees status only", async ({ page }) => {
  const client = db();
  const agent = { data: { id: world.agentId } };
  const cred = await client.rpc("tool_credential_rotate_service", { p_tenant_id: world.tenantId, p_agent_id: world.agentId, p_secret_hash: randomBytes(32).toString("hex"), p_actor: null });
  if (cred.error) throw new Error(cred.error.message);
  const kv = await client
    .from("knowledge_versions")
    .insert({
      tenant_id: world.tenantId,
      version: 1,
      status: "published",
      published_at: new Date().toISOString(),
      content: { companyName: "Publish", greeting: "Thanks for calling.", recordingNotice: null, about: "", services: [], serviceArea: { summary: "", zips: [] }, faqs: [{ id: "free", question: "Free estimates?", answer: "Yes." }], policies: [], emergency: { script: "", escalateTo: "callback" }, neverSay: [] },
    })
    .select("id")
    .single();
  if (kv.error) throw new Error(kv.error.message);
  const rel = (status: string) => ({
    tenant_id: world.tenantId,
    agent_id: agent.data.id,
    knowledge_version_id: kv.data.id,
    status,
    config: {},
    fixed_lines_sha256: "a".repeat(64),
    fixed_lines: {},
    spanish_coverage: {},
    approved_at: new Date().toISOString(),
  });
  const seeded = await client.from("agent_releases").insert([rel("published"), rel("superseded")]);
  if (seeded.error) throw new Error(seeded.error.message);

  await open(page, "owner");
  const section = page.getByTestId("publish-section");
  await expect(section.getByTestId("publish-state")).toHaveText("Live: version 1");
  await expect(section).toContainText("You have published changes that callers do not hear yet.");
  await expect(section).toContainText("Live transfer to a person is not on yet");
  await expectNoSeriousA11yViolations(page);

  // Keyboard: the button opens the confirm step, which says what callers will hear; Escape closes it and focus comes back.
  const publish = section.getByRole("button", { name: "Publish", exact: true });
  await publish.focus();
  await page.keyboard.press("Enter");
  const dialog = page.getByRole("dialog", { name: "Publish to callers?" });
  await expect(dialog).toContainText("replacing version 1");
  await expect(dialog).toContainText("Live transfer stays off.");
  await page.keyboard.press("Escape");
  await expect(dialog).toBeHidden();
  await expect(publish).toBeFocused();
  // Cancel works too. Confirming would call Phonic, so no spec does.
  await publish.click();
  await page.getByRole("dialog").getByRole("button", { name: "Cancel" }).click();
  await expect(page.getByRole("dialog")).toBeHidden();

  await section.getByRole("button", { name: "Roll back to the previous version" }).click();
  await expect(page.getByRole("dialog", { name: "Roll back to the previous version?" })).toContainText("Your later changes stop reaching callers");
  await page.getByRole("dialog").getByRole("button", { name: "Roll back", exact: true }).click();
  await expect(section.getByRole("status")).toContainText("safety wording has changed");

  await open(page, "manager");
  const managerSection = page.getByTestId("publish-section");
  await expect(managerSection.getByTestId("publish-state")).toHaveText("Live: version 1");
  await expect(managerSection.getByRole("button")).toHaveCount(0);
  await expect(managerSection).toContainText("Only an owner can publish or roll back.");
});
