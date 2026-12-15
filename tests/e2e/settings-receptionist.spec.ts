import { createHash, randomBytes, randomUUID } from "node:crypto";
import { expect, test, type BrowserContext, type Page } from "@playwright/test";
import { expectNoSeriousA11yViolations, signInWithForm } from "./helpers";
import { createMemberSessionCreds, serviceClient } from "./world";

/**
 * P49: the Receptionist settings section. Each Playwright project owns its own business and three people
 * (L-006, L-026); sign-in happens once per person per project (L-021).
 */
type Role = "owner" | "manager" | "staff";
type Cookies = Parameters<BrowserContext["addCookies"]>[0];
const world: { tenantId: string; suffix: string; ownerId: string; cookies: Record<Role, Cookies> } = { tenantId: "", suffix: "", ownerId: "", cookies: { owner: [], manager: [], staff: [] } };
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
    if (role === "owner") world.ownerId = creds.userId;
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
  await expect(page.getByText(/Enter a phone number with area code/)).toBeVisible();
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
  await expect(row.getByText("Only an owner can approve or delete it.")).toBeVisible();
});

test("staff: sees the permission state, not the screen", async ({ page }) => {
  await open(page, "staff");
  await expect(page.getByTestId("settings-permission-state").filter(vis)).toBeVisible();
  await expect(page.getByRole("button", { name: "Add a question" })).toHaveCount(0);
});

const owner = (page: Page) => open(page, "owner");

test("Q63: saving, removing and publishing a question keeps what is typed in the other forms, and the message stays", async ({ page }) => {
  await owner(page);
  await page.getByLabel("Name", { exact: true }).fill("Typed office");
  await page.getByLabel("Phone number", { exact: true }).fill("(512) 555-0190");
  await page.getByRole("button", { name: "Add a price" }).click();
  await page.getByLabel("Service", { exact: true }).fill(`Typed price ${world.suffix}`);
  const q = `Keep my text ${world.suffix}?`;
  await page.getByRole("button", { name: "Add a question" }).click();
  await page.getByLabel("Question", { exact: true }).fill(q);
  await page.getByLabel("Answer", { exact: true }).fill("Yes.");
  await page.getByRole("button", { name: "Save draft" }).first().click();
  await expect(page.getByText("Saved as a draft.")).toBeVisible();
  await expect(page.getByText(q)).toBeVisible();
  const keeps = async () => {
    await expect(page.getByLabel("Name", { exact: true })).toHaveValue("Typed office");
    await expect(page.getByLabel("Phone number", { exact: true })).toHaveValue("(512) 555-0190");
    await expect(page.getByLabel("Service", { exact: true })).toHaveValue(`Typed price ${world.suffix}`);
  };
  await keeps();
  await page.getByRole("button", { name: `Remove: ${q}` }).click();
  await expect(page.getByText("Question removed from the draft.")).toBeVisible();
  await expect(page.getByText(q)).toHaveCount(0); // the page holds the new revision before the next save
  await keeps();
  await page.getByRole("button", { name: "Add a question" }).click();
  await page.getByLabel("Question", { exact: true }).fill(q);
  await page.getByLabel("Answer", { exact: true }).fill("Yes.");
  await page.getByRole("button", { name: "Save draft" }).first().click();
  await expect(page.getByText("Saved as a draft.")).toBeVisible();
  await page.getByRole("button", { name: "Publish", exact: true }).first().click();
  await expect(page.getByText("Published.", { exact: true })).toBeVisible();
  await keeps();
});

test("Q64: an owner withdraws an approved price and deletes a draft one; the pricing tool stops quoting it", async ({ page, request }) => {
  const db_ = db();
  const { data: agent, error } = await db_.from("agents").insert({ tenant_id: world.tenantId, provider_agent_id: `agent_${world.suffix}_w`, provider_project_id: `proj_${world.suffix}`, name: "walk", status: "active" }).select("id").single();
  if (error) throw error;
  const secret = randomBytes(24).toString("base64url");
  const rot = await db_.rpc("tool_credential_rotate_service", { p_tenant_id: world.tenantId, p_agent_id: agent.id, p_secret_hash: createHash("sha256").update(secret).digest("hex"), p_actor: world.ownerId });
  if (rot.error) throw rot.error;
  await owner(page);
  const name = `Withdraw me ${world.suffix}`;
  await page.getByRole("button", { name: "Add a price" }).click();
  await page.getByLabel("Service", { exact: true }).fill(name);
  await page.getByLabel("From ($)", { exact: true }).fill("1,200");
  await page.getByLabel("To ($)", { exact: true }).fill("$1,500");
  await page.getByRole("button", { name: "Save draft" }).last().click();
  const row = page.getByTestId("price-row").filter({ hasText: name });
  await expect(row.getByText("$1200.00 to $1500.00 per job")).toBeVisible();
  await row.getByRole("button", { name: /^Approve/ }).click();
  await expect(row.getByText("Approved: can be quoted")).toBeVisible();
  const { data: rule } = await db_.from("pricing_rules").select("service_key").eq("tenant_id", world.tenantId).eq("label", name).single();
  const ask = async () => {
    const res = await request.post("/api/tools/pricing", {
      headers: { authorization: `Bearer ${agent.id}.${secret}` },
      data: { service_key: rule!.service_key, lang: "en", call_info: { conversation_id: `e2e-${randomUUID().slice(0, 10)}` } },
    });
    return (await res.json()) as { status: string; say: string };
  };
  expect((await ask()).status).toBe("ok");

  await row.getByRole("button", { name: `Withdraw: ${name}` }).click();
  const dialog = page.getByRole("dialog");
  await expect(dialog).toContainText("stops quoting this price from the next call");
  await dialog.getByRole("button", { name: "Keep it" }).click();
  await expect(row).toBeVisible();
  await row.getByRole("button", { name: `Withdraw: ${name}` }).click();
  await page.getByRole("dialog").getByRole("button", { name: "Withdraw", exact: true }).click();
  await expect(page.getByText("Price withdrawn. Your receptionist no longer quotes it.")).toBeVisible();
  await expect(page.getByTestId("price-row").filter({ hasText: name })).toHaveCount(0);
  expect((await ask()).status).toBe("unavailable");

  const draft = `Delete me ${world.suffix}`;
  await page.getByRole("button", { name: "Add a price" }).click();
  await page.getByLabel("Service", { exact: true }).fill(draft);
  await page.getByLabel("From ($)", { exact: true }).fill("10");
  await page.getByLabel("To ($)", { exact: true }).fill("20");
  await page.getByRole("button", { name: "Save draft" }).last().click();
  await page.getByRole("button", { name: `Delete: ${draft}` }).click();
  await page.getByRole("dialog").getByRole("button", { name: "Delete", exact: true }).click();
  await expect(page.getByText("Draft deleted.")).toBeVisible();
  await expect(page.getByTestId("price-row").filter({ hasText: draft })).toHaveCount(0);
});

test("Q73: each refused field says what to fix next to it", async ({ page }) => {
  await owner(page);
  await page.getByRole("button", { name: "Add a price" }).click();
  await page.getByLabel("Service", { exact: true }).fill(`Bad numbers ${world.suffix}`);
  await page.getByLabel("From ($)", { exact: true }).fill("500");
  await page.getByLabel("To ($)", { exact: true }).fill("100");
  await page.getByRole("button", { name: "Save draft" }).last().click();
  await expect(page.getByText("The highest price cannot be lower than the lowest price.")).toBeVisible();
  await expect(page.getByLabel("To ($)", { exact: true })).toHaveAttribute("aria-invalid", "true");
  await page.getByLabel("From ($)", { exact: true }).fill("1.200");
  await page.getByRole("button", { name: "Save draft" }).last().click();
  await expect(page.getByText(/Enter the lowest price in dollars/)).toBeVisible();
  await page.getByLabel("Name", { exact: true }).fill("Office");
  await page.getByLabel("Phone number", { exact: true }).fill("(512) 555-0190");
  await page.getByRole("button", { name: "Save number" }).click();
  await expect(page.getByText("Transfer number saved.")).toBeVisible();
  const { data } = await db().from("transfer_destinations").select("phone_e164").eq("tenant_id", world.tenantId).eq("active", true);
  expect(data).toEqual([{ phone_e164: "+15125550190" }]);
});

test("Q71: Edit on another question asks before dropping typed text", async ({ page }) => {
  await owner(page);
  const qs = [`First ${world.suffix}?`, `Second ${world.suffix}?`] as [string, string];
  for (const q of qs) {
    await page.getByRole("button", { name: "Add a question" }).click();
    await page.getByLabel("Question", { exact: true }).fill(q);
    await page.getByLabel("Answer", { exact: true }).fill("Answer.");
    await page.getByRole("button", { name: "Save draft" }).first().click();
    await expect(page.getByRole("button", { name: `Edit: ${q}` })).toBeVisible();
  }
  await page.getByRole("button", { name: `Edit: ${qs[0]}` }).click();
  await page.getByLabel("Answer", { exact: true }).fill("Typed and not saved");
  await page.getByRole("button", { name: `Edit: ${qs[1]}` }).click();
  await expect(page.getByRole("dialog")).toContainText("not saved");
  await page.getByRole("button", { name: "Keep editing" }).click();
  await expect(page.getByLabel("Answer", { exact: true })).toHaveValue("Typed and not saved");
  await page.getByRole("button", { name: `Edit: ${qs[1]}` }).click();
  await page.getByRole("button", { name: /Drop it and open/ }).click();
  await expect(page.getByLabel("Question", { exact: true })).toHaveValue(qs[1]);
  await expect(page.getByLabel("Answer", { exact: true })).toHaveValue("Answer.");
  // A switch with nothing typed does not ask.
  await page.getByRole("button", { name: `Edit: ${qs[0]}` }).click();
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await expect(page.getByLabel("Question", { exact: true })).toHaveValue(qs[0]);
});

test("Q65: after the session ends a save says so, offers sign-in and keeps the typed text", async ({ page }) => {
  await owner(page);
  await page.getByRole("button", { name: "Add a question" }).click();
  await page.getByLabel("Question", { exact: true }).fill(`Kept ${world.suffix}?`);
  await page.getByLabel("Answer", { exact: true }).fill("Still here.");
  await page.context().clearCookies();
  await page.getByRole("button", { name: "Save draft" }).first().click();
  await expect(page.getByRole("alert").filter({ hasText: "You have been signed out." }).filter(vis)).toBeVisible();
  await expect(page.getByRole("link", { name: "Sign in" }).filter(vis)).toBeVisible();
  await expect(page.getByLabel("Answer", { exact: true })).toHaveValue("Still here.");
});
