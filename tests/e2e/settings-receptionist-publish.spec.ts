import { randomBytes, randomUUID } from "node:crypto";
import { expect, test, type BrowserContext, type Page } from "@playwright/test";
import { expectNoSeriousA11yViolations, signInWithForm } from "./helpers";
import { createMemberSessionCreds, serviceClient } from "./world";

/**
 * P50: the Publish section on the Receptionist screen: not connected, connected, and an unfinished update. No spec confirms a
 * publish (that would call Phonic, and the server's Phonic address goes nowhere); rolling back an old release is refused on its
 * safety wording before any call. Each Playwright project owns its own business (L-006, L-026). The section is found by its
 * region role: a streamed page also holds a hidden copy, which role locators skip (L-034).
 */
const publishSection = (page: Page) => page.getByRole("region", { name: "What callers hear" });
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

test("not connected: a plain sentence says it is ready once the number is connected, links to setup, and there is no button", async ({ page }) => {
  await open(page, "owner");
  const section = publishSection(page);
  await expect(section.getByTestId("publish-missing")).toContainText("once your oiee number is connected");
  await expect(section.getByTestId("publish-missing").getByRole("link", { name: "See setup" })).toHaveAttribute("href", "/setup");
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
  const section = publishSection(page);
  await expect(section.getByTestId("publish-missing")).toContainText("once your oiee number is connected");
  await expect(section.getByRole("button")).toHaveCount(0);
  // An update that did not finish is still shown while the key or credential is missing.
  const marked = await client.from("agents").update({ publishing_release_id: randomUUID() }).eq("id", world.agentId);
  if (marked.error) throw new Error(marked.error.message);
  await open(page, "owner");
  await expect(publishSection(page).getByTestId("publish-summary")).toHaveText("The last update did not finish. Callers may hear either version.");
  await expect(publishSection(page).getByRole("button")).toHaveCount(0);
  await client.from("agents").update({ publishing_release_id: null }).eq("id", world.agentId);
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
      content: { companyName: "Publish", greeting: "Thanks for calling.", recordingNotice: "This call may be recorded.", about: "", services: [], serviceArea: { summary: "", zips: [] }, faqs: [{ id: "free", question: "Free estimates?", answer: "Yes." }], policies: [], emergency: { script: "", escalateTo: "callback" }, neverSay: [] },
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
  const section = publishSection(page);
  await expect(section.getByTestId("publish-state")).toHaveText("Live: version 1");
  await expect(section).toContainText("You have changes to publish.");
  await expect(section).toContainText("Live transfer is off: you have not set a transfer number.");
  // Q143: the words callers will hear. The seeded release carries none, so they are "approved", never "live".
  const opening = "Thanks for calling. This call may be recorded.";
  await expect(section.getByTestId("opening")).toHaveText(`Opening (approved): “${opening}”`);
  await expectNoSeriousA11yViolations(page);

  // Keyboard: the button opens the confirm step, which says what callers will hear; Escape closes it and focus comes back.
  const publish = section.getByRole("button", { name: "Publish", exact: true });
  await publish.focus();
  await page.keyboard.press("Enter");
  const dialog = page.getByRole("dialog", { name: "Publish to callers?" });
  await expect(dialog).toContainText("replacing version 1");
  await expect(dialog).toContainText(`The call opens with: “${opening}”`);
  await expect(dialog).toContainText("Live transfer stays off.");
  await page.keyboard.press("Escape");
  await expect(dialog).toBeHidden();
  await expect(publish).toBeFocused();
  // Cancel works too. Confirming would call Phonic, so no spec does.
  await publish.click();
  await page.getByRole("dialog").getByRole("button", { name: "Cancel" }).click();
  await expect(page.getByRole("dialog")).toBeHidden();

  // Focus returns to the Roll back button when its own dialog closes (not to Publish).
  const rollBack = section.getByRole("button", { name: "Roll back to the previous version" });
  await rollBack.click();
  await page.keyboard.press("Escape");
  await expect(page.getByRole("dialog")).toBeHidden();
  await expect(rollBack).toBeFocused();
  await rollBack.click();
  await expect(page.getByRole("dialog", { name: "Roll back to the previous version?" })).toContainText("Changes you published since then stop reaching callers");
  await page.getByRole("dialog").getByRole("button", { name: "Roll back", exact: true }).click();
  await expect(section.getByRole("status")).toContainText("safety wording has changed");

  await open(page, "manager");
  const managerSection = publishSection(page);
  await expect(managerSection.getByTestId("publish-state")).toHaveText("Live: version 1");
  await expect(managerSection).toContainText("Only an owner can publish or roll back.");
  // Q143: a manager cannot publish but can save a draft, so the one button here is the standard notice.
  await expect(managerSection.getByRole("button")).toHaveText(["Use the standard notice"]);
  const standard = managerSection.getByRole("button", { name: "Use the standard notice" });
  await page.getByRole("button", { name: "Add a question" }).click();
  await page.getByLabel("Question", { exact: true }).fill("Half typed?");
  // Q180: a half typed question does not hold the button, and stays after the save.
  await standard.click();
  await expect(managerSection.getByRole("status")).toHaveText("Saved as a draft with the standard notice. Approve it, then publish.");
  await expect(managerSection.getByTestId("opening")).toContainText("Opening (draft, not approved yet):");
  await expect(managerSection.getByTestId("opening")).toContainText("This call is recorded.");
  await expect(managerSection.getByRole("button")).toHaveCount(0);
  await expect(page.getByTestId("faq-state")).toHaveText("Draft: not approved");
  await expect(page.getByLabel("Question", { exact: true })).toHaveValue("Half typed?");
});

test("an update that did not finish says so, makes no claim about what is live, and keeps Publish available", async ({ page }) => {
  const client = db();
  const live = await client.from("agent_releases").select("id").eq("tenant_id", world.tenantId).eq("status", "published").single();
  if (live.error) throw new Error(live.error.message);
  const marked = await client.from("agents").update({ publishing_release_id: live.data.id }).eq("id", world.agentId);
  if (marked.error) throw new Error(marked.error.message);
  await open(page, "owner");
  const section = publishSection(page);
  await expect(section.getByTestId("publish-state")).toHaveText("Update not finished");
  await expect(section.getByTestId("publish-summary")).toHaveText("The last update did not finish. Callers may hear either version.");
  await expect(section.getByRole("button", { name: "Publish", exact: true })).toBeEnabled();
  await expect(section).not.toContainText("Callers hear version");
  // The marked release is the live one, so this is an unfinished publish: Roll back sends the live version again.
  await expect(section.getByRole("button", { name: "Send the last published version again" })).toBeVisible();
});

test("an update that was a roll back says so and offers Roll back again; Publish is never described as finishing it", async ({ page }) => {
  const client = db();
  const older = await client.from("agent_releases").select("id").eq("tenant_id", world.tenantId).eq("status", "superseded").limit(1).single();
  if (older.error) throw new Error(older.error.message);
  const marked = await client.from("agents").update({ publishing_release_id: older.data.id }).eq("id", world.agentId);
  if (marked.error) throw new Error(marked.error.message);
  await open(page, "owner");
  const section = publishSection(page);
  await expect(section.getByTestId("publish-summary")).toHaveText("The roll back did not finish. Callers may hear either version. Roll back again to finish it, or publish to send your latest version.");
  await expect(section.getByRole("button", { name: "Roll back again" })).toBeVisible();
  await expect(section).not.toContainText("Finishes the update that did not complete");
});
