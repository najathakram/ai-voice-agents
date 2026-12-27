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

test("owner: adds a question as a draft, approves it, adds a price as a draft and approves it, saves the transfer number", async ({ page }) => {
  await open(page, "owner");
  await expect(page.getByRole("heading", { level: 1, name: "Receptionist" })).toBeVisible();
  await expectNoSeriousA11yViolations(page);

  const q = `Free estimates ${world.suffix}?`;
  await page.getByRole("button", { name: "Add a question" }).click();
  await page.getByLabel("Question", { exact: true }).fill(q);
  await page.getByLabel("Answer", { exact: true }).fill("Yes, estimates are free.");
  await page.getByRole("button", { name: "Save draft" }).click();
  await expect(page.getByText("Saved as a draft.")).toBeVisible();
  await expect(page.getByTestId("faq-state")).toHaveText("Draft: not approved");
  await expect(page.getByText(q)).toBeVisible();

  await page.getByRole("button", { name: "Approve", exact: true }).click();
  await expect(page.getByTestId("faq-state")).toHaveText("Approved");
  await expect(page.getByRole("button", { name: "Approve", exact: true })).toBeDisabled();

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
  await expect(page.getByText(/Enter a US or Canada phone number/)).toBeVisible();
  await expect(page.getByLabel("Phone number", { exact: true })).toHaveAttribute("aria-invalid", "true");
  await page.getByLabel("Phone number", { exact: true }).fill("+15550100123");
  await page.getByRole("button", { name: "Save number" }).click();
  await expect(page.getByText("Transfer number saved.")).toBeVisible();
  const { data } = await db().from("transfer_destinations").select("phone_e164, active").eq("tenant_id", world.tenantId);
  expect(data).toEqual([{ phone_e164: "+15550100123", active: true }]);
});

test("manager: can write drafts but sees why Approve and the transfer form are off", async ({ page }) => {
  await open(page, "manager");
  await expect(page.getByRole("button", { name: "Approve", exact: true })).toBeDisabled();
  await expect(page.getByText("Only an owner can approve.")).toBeVisible();
  await expect(page.getByTestId("transfer-readonly")).toContainText("Only an owner can change it.");
  await expect(page.getByRole("button", { name: "Save number" })).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Turn off" })).toHaveCount(0);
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

test("Q63: saving, removing and approving a question keeps what is typed in the other forms, and the message stays", async ({ page }) => {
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
  await expect(page.getByText(q)).toBeVisible(); // the list is the new revision; the message shows a moment before it, and Approve sends the revision on screen
  await page.getByRole("button", { name: "Approve", exact: true }).first().click();
  await expect(page.getByText("Approved. Now publish below so callers hear it.", { exact: true })).toBeVisible();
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
  await expect(row.getByText("$1,200.00 to $1,500.00 per job")).toBeVisible();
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
    // P59: the form opens under the list, so it takes the focus (which scrolls it into view).
    await expect(page.getByLabel("Question", { exact: true })).toBeFocused();
    await page.getByLabel("Question", { exact: true }).fill(q);
    await page.getByLabel("Answer", { exact: true }).fill("Answer.");
    await page.getByRole("button", { name: "Save draft" }).first().click();
    await expect(page.getByRole("button", { name: `Edit: ${q}` })).toBeVisible();
  }
  await page.getByRole("button", { name: `Edit: ${qs[0]}` }).click();
  await expect(page.getByLabel("Question", { exact: true })).toBeFocused();
  await page.getByLabel("Answer", { exact: true }).fill("Typed and not saved");
  await page.getByRole("button", { name: `Edit: ${qs[1]}` }).click();
  await expect(page.getByRole("dialog")).toContainText("not saved");
  await page.getByRole("button", { name: "Keep editing" }).click();
  await expect(page.getByLabel("Answer", { exact: true })).toHaveValue("Typed and not saved");
  await page.getByRole("button", { name: `Edit: ${qs[1]}` }).click();
  await page.getByRole("button", { name: /Drop it and go on/ }).click();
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

async function addPrice(page: Page, name: string, from: string, to: string, validFrom?: string) {
  await page.getByRole("button", { name: "Add a price" }).click();
  await page.getByLabel("Service", { exact: true }).fill(name);
  await page.getByLabel("From ($)", { exact: true }).fill(from);
  await page.getByLabel("To ($)", { exact: true }).fill(to);
  if (validFrom) await page.getByLabel("Starts on", { exact: true }).fill(validFrom);
  await page.getByRole("button", { name: "Save draft" }).last().click();
}

test("Q64 follow-up: the withdraw dialog names the other approved price for the same service, earlier or later start", async ({ page }) => {
  await owner(page);
  const name = `Two prices ${world.suffix}`;
  await addPrice(page, name, "100", "200", "2026-01-01");
  const older = page.getByTestId("price-row").filter({ hasText: "$100.00 to $200.00" }).filter({ hasText: name });
  await older.getByRole("button", { name: /^Approve/ }).click();
  await expect(older.getByText("Approved: can be quoted")).toBeVisible();
  await addPrice(page, `  ${name.toUpperCase()} `, "300", "400", "2099-01-01");
  const newer = page.getByTestId("price-row").filter({ hasText: "$300.00 to $400.00" });
  await newer.getByRole("button", { name: /^Approve/ }).click();
  await expect(newer.getByText("Approved: can be quoted")).toBeVisible();
  // Withdrawing the older one: the later-dated price is the one callers will hear once its date comes.
  await older.getByRole("button", { name: `Withdraw: ${name}` }).click();
  await expect(page.getByRole("dialog")).toContainText("$300.00 to $400.00");
  await expect(page.getByRole("dialog")).toContainText("2099-01-01");
  await expect(page.getByRole("dialog")).toContainText("withdraw it too");
  await page.getByRole("dialog").getByRole("button", { name: "Keep it" }).click();
  // Withdrawing the newer one: callers hear the earlier price.
  await newer.getByRole("button", { name: /^Withdraw:/ }).click();
  await expect(page.getByRole("dialog")).toContainText("$100.00 to $200.00");
  await page.getByRole("dialog").getByRole("button", { name: "Keep it" }).click();
});

test("transfer form: a normal save leaves no false leave-site prompt, and an untouched form follows another owner's change", async ({ page }) => {
  await owner(page);
  await page.getByLabel("Name", { exact: true }).filter(vis).fill("Front desk");
  await page.getByLabel("Phone number", { exact: true }).filter(vis).fill("(512) 555-0190");
  await page.getByRole("button", { name: "Save number" }).click();
  await expect(page.getByText("Transfer number saved.")).toBeVisible();
  await expect(page.getByLabel("Phone number", { exact: true }).filter(vis)).toHaveValue("+15125550190");
  // Another owner changes the number; this form is untouched, so it shows the new one after the next refresh.
  const { error } = await db().from("transfer_destinations").update({ phone_e164: "+15550100456" }).eq("tenant_id", world.tenantId).eq("active", true);
  if (error) throw error;
  await page.getByRole("button", { name: "Add a question" }).click();
  await page.getByLabel("Question", { exact: true }).fill(`Refresh ${world.suffix}?`);
  await page.getByLabel("Answer", { exact: true }).fill("Yes.");
  await page.getByRole("button", { name: "Save draft" }).first().click();
  await expect(page.getByText("Saved as a draft.")).toBeVisible();
  await expect(page.getByLabel("Phone number", { exact: true }).filter(vis)).toHaveValue("+15550100456");
  const seen: string[] = [];
  page.on("dialog", (d) => {
    seen.push(d.type());
    void d.accept();
  });
  await page.close({ runBeforeUnload: true });
  expect(seen).toEqual([]);
});

test("Q63 follow-up: Remove and Approve ask before dropping unsaved text, and a stale save keeps it", async ({ page, context }) => {
  await owner(page);
  const q = `Ask first ${world.suffix}?`;
  await page.getByRole("button", { name: "Add a question" }).click();
  await page.getByLabel("Question", { exact: true }).fill(q);
  await page.getByLabel("Answer", { exact: true }).fill("Saved.");
  await page.getByRole("button", { name: "Save draft" }).first().click();
  await expect(page.getByRole("button", { name: `Remove: ${q}` })).toBeVisible();
  await page.getByRole("button", { name: "Add a question" }).click();
  await page.getByLabel("Question", { exact: true }).fill("Unsaved typing");
  await page.getByRole("button", { name: `Remove: ${q}` }).click();
  await expect(page.getByRole("dialog")).toContainText("not saved");
  await page.getByRole("button", { name: "Keep editing" }).click();
  await expect(page.getByLabel("Question", { exact: true })).toHaveValue("Unsaved typing");
  await page.getByRole("button", { name: "Approve", exact: true }).first().click();
  await expect(page.getByRole("dialog")).toContainText("not saved");
  await page.getByRole("button", { name: "Keep editing" }).click();
  await expect(page.getByLabel("Question", { exact: true })).toHaveValue("Unsaved typing");
  // Stale: another tab saves first. This save is refused, the typed text stays, nothing refreshes by itself.
  const other = await context.newPage();
  await open(other, "owner");
  await other.getByRole("button", { name: "Add a question" }).click();
  await other.getByLabel("Question", { exact: true }).fill(`Other tab ${world.suffix}?`);
  await other.getByLabel("Answer", { exact: true }).fill("Yes.");
  await other.getByRole("button", { name: "Save draft" }).first().click();
  await expect(other.getByText("Saved as a draft.")).toBeVisible();
  await other.close();
  await page.getByLabel("Answer", { exact: true }).fill("My unsaved answer");
  await page.getByRole("button", { name: "Save draft" }).first().click();
  await expect(page.getByText(/Someone else changed this/)).toBeVisible();
  await expect(page.getByText(/copy/i).filter(vis)).toBeVisible();
  await expect(page.getByLabel("Question", { exact: true })).toHaveValue("Unsaved typing");
  await expect(page.getByLabel("Answer", { exact: true })).toHaveValue("My unsaved answer");
});

test("Q73 follow-up: a refused field is announced once, premium and foreign numbers are refused, and the error clears on Cancel", async ({ page }) => {
  await owner(page);
  await page.getByRole("button", { name: "Add a price" }).click();
  await page.getByLabel("Service", { exact: true }).fill(`Alert ${world.suffix}`);
  await page.getByLabel("From ($)", { exact: true }).fill("0,125");
  await page.getByLabel("To ($)", { exact: true }).fill("200");
  await page.getByRole("button", { name: "Save draft" }).last().click();
  const msg = /Enter the lowest price in dollars/;
  await expect(page.getByRole("alert").filter({ hasText: msg })).toHaveCount(1);
  await page.getByRole("button", { name: "Cancel" }).click();
  await page.getByRole("button", { name: "Add a price" }).click();
  await expect(page.getByText(msg)).toHaveCount(0);
  await expect(page.getByLabel("From ($)", { exact: true })).not.toHaveAttribute("aria-invalid", "true");
  await page.getByRole("button", { name: "Cancel" }).click();
  await page.getByLabel("Name", { exact: true }).fill("Premium");
  for (const bad of ["(900) 555-0190", "+44 20 7183 8750"]) {
    await page.getByLabel("Phone number", { exact: true }).fill(bad);
    await page.getByRole("button", { name: "Save number" }).click();
    await expect(page.getByText(/Premium-rate numbers/)).toBeVisible();
  }
});

test("two tabs: approving a deleted draft says it is gone; deleting a draft someone approved says it is live", async ({ page, context }) => {
  await owner(page);
  const gone = `Gone ${world.suffix}`;
  const live = `Live ${world.suffix}`;
  await addPrice(page, gone, "10", "20");
  await expect(page.getByTestId("price-row").filter({ hasText: gone })).toBeVisible();
  await addPrice(page, live, "30", "40");
  await expect(page.getByTestId("price-row").filter({ hasText: live })).toBeVisible();
  // A refused action refreshes its own tab, so the stale Delete needs a tab of its own.
  const stale = await context.newPage();
  await open(stale, "owner");
  await expect(stale.getByRole("button", { name: `Delete: ${live}` })).toBeVisible();
  const other = await context.newPage();
  await open(other, "owner");
  await other.getByRole("button", { name: `Delete: ${gone}` }).click();
  await other.getByRole("dialog").getByRole("button", { name: "Delete", exact: true }).click();
  await expect(other.getByText("Draft deleted.")).toBeVisible();
  await other.getByTestId("price-row").filter({ hasText: live }).getByRole("button", { name: /^Approve/ }).click();
  await expect(other.getByText("Approved. Your receptionist can quote it.")).toBeVisible();
  await other.close();
  await page.getByTestId("price-row").filter({ hasText: gone }).getByRole("button", { name: /^Approve/ }).click();
  await expect(page.getByText("That item is gone. Reload the page.")).toBeVisible();
  await stale.getByRole("button", { name: `Delete: ${live}` }).click();
  await stale.getByRole("dialog").getByRole("button", { name: "Delete", exact: true }).click();
  await expect(stale.getByText(/now live/)).toBeVisible();
  const { data } = await db().from("pricing_rules").select("status").eq("tenant_id", world.tenantId).eq("label", live);
  expect(data).toEqual([{ status: "approved" }]);
});

test("the intro does not promise that prices wait for a publish", async ({ page }) => {
  await owner(page);
  await expect(page.getByText(/Approved prices are quoted from the next call/).filter(vis)).toBeVisible();
});

// Q96 F17: the Transfer section says whether a number is set, and the field carries no example number.
test("Q96 F17: the transfer section says whether a number is set, and the field has no example in it", async ({ page }) => {
  await db().from("transfer_destinations").delete().eq("tenant_id", world.tenantId);
  await owner(page);
  const state = page.getByTestId("transfer-state");
  await expect(state).toHaveText("No transfer number set.");
  const phone = page.getByLabel("Phone number", { exact: true }).filter(vis);
  await expect(phone).not.toHaveAttribute("placeholder", /.+/);
  await page.getByLabel("Name", { exact: true }).filter(vis).fill("Office");
  await phone.fill("+15550100123");
  await page.getByRole("button", { name: "Save number" }).click();
  await expect(page.getByText("Transfer number saved.")).toBeVisible();
  await expect(state).toHaveText("Calls transfer to Office, +15550100123.");
  // Q179: Turn off, then the same number can be saved again.
  await page.getByRole("button", { name: "Turn off" }).click();
  await expect(page.getByText("Transfer number turned off. If your receptionist transfers calls now, it keeps doing so until you publish.")).toBeFocused();
  await expect(state).toHaveText("No transfer number set.");
  await expect(page.getByRole("button", { name: "Turn off" })).toHaveCount(0);
  await page.getByLabel("Name", { exact: true }).filter(vis).fill("Office");
  await phone.fill("+15550100123");
  await page.getByRole("button", { name: "Save number" }).click();
  await expect(state).toHaveText("Calls transfer to Office, +15550100123.");
});

// Q96 F14: keyboard focus never falls to the top of the page. A form that opens takes it, a saved draft passes it to its Approve,
// and an approval passes it to the status line (the Approve button is gone by then).
test("Q96 F14: focus follows Add a price, Save draft and Approve", async ({ page }) => {
  await owner(page);
  const name = `Focus walk ${world.suffix}`;
  await page.getByRole("button", { name: "Add a price" }).click();
  await expect(page.getByLabel("Service", { exact: true })).toBeFocused();
  await page.keyboard.type(name);
  await page.getByLabel("From ($)", { exact: true }).fill("10");
  await page.getByLabel("To ($)", { exact: true }).fill("20");
  await page.getByRole("button", { name: "Save draft" }).last().focus();
  await page.keyboard.press("Enter");
  const row = page.getByTestId("price-row").filter({ hasText: name });
  await expect(row.getByText("Draft: not quoted")).toBeVisible();
  await expect(row.getByRole("button", { name: `Approve: ${name}` })).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(row.getByText("Approved: can be quoted")).toBeVisible();
  await expect(page.locator("p[role=status]").filter({ hasText: "Approved. Your receptionist can quote it." })).toBeFocused();
});

test("Q96 POL24: the draft-then-approve sentence is said once under Prices, not in every approved card", async ({ page }) => {
  await owner(page);
  const section = page.getByTestId("price-section");
  await expect(section.getByText("A change is saved as a new draft", { exact: false })).toHaveCount(1);
});

test("Q131 Q150: a refused greeting and notice are fixed on screen and approved, and the greeting can be changed again", async ({ page }) => {
  // Its own business (L-026): the others' facts must stay as they are.
  const client = db();
  const suffix = randomUUID().slice(0, 8);
  const tenant = await client
    .from("tenants")
    .insert({ slug: `wording-${test.info().project.name}-${suffix}`, name: `Wording ${suffix} (synthetic)`, status: "active", timezone: "America/New_York" })
    .select("id")
    .single();
  if (tenant.error) throw new Error(`could not seed the business: ${tenant.error.message}`);
  const tenantId = tenant.data.id as string;
  const greeting = "This call is not recorded.";
  const notice = "Recording is off.";
  const seeded = await client.from("knowledge_versions").insert({
    tenant_id: tenantId,
    version: 1,
    status: "published",
    published_at: new Date().toISOString(),
    content: { companyName: "Wording", greeting, recordingNotice: notice, about: "", services: [], serviceArea: { summary: "", zips: [] }, faqs: [{ id: "free", question: `Free estimates ${suffix}?`, answer: "Yes." }], policies: [], emergency: { script: "", escalateTo: "callback" }, neverSay: [] },
  });
  if (seeded.error) throw new Error(seeded.error.message);
  await signInWithForm(page, await createMemberSessionCreds(client, tenantId, "owner", `owner ${suffix}`));
  await page.goto("/settings/receptionist");
  await page.waitForFunction(() =>
    [...document.querySelectorAll('[data-testid="wording-section"] input')].some((b) => Object.keys(b).some((k) => k.startsWith("__reactProps$"))),
  );

  // The rest of the screen loads, and the card shows both texts with their messages.
  await expect(page.getByText(`Free estimates ${suffix}?`)).toBeVisible();
  await expect(page.getByRole("button", { name: "Add a price" })).toBeVisible();
  const card = page.getByTestId("wording-section");
  const greetingField = card.getByLabel("Greeting", { exact: true });
  const noticeField = card.getByLabel(/^Recording notice/);
  await expect(greetingField).toHaveValue(greeting);
  await expect(greetingField).toHaveAccessibleDescription(/Leave recording out of your greeting/);
  await expect(noticeField).toHaveValue(notice);
  await expect(noticeField).toHaveAccessibleDescription(/must say plainly that the call is recorded/);
  await expectNoSeriousA11yViolations(page);

  const stillBad = "Calls here are recorded sometimes.";
  await greetingField.fill(stillBad);
  await card.getByRole("button", { name: "Save as draft" }).click();
  await expect(card.getByRole("status")).toContainText("Leave recording out of your greeting.");
  await expect(greetingField).toHaveValue(stillBad);

  await greetingField.fill("Thanks for calling.");
  await noticeField.fill("");
  await card.getByRole("button", { name: "Save as draft" }).click();
  await expect(page.getByTestId("faq-state")).toHaveText("Draft: not approved");
  await expect(card.getByRole("status")).toHaveText("Saved as a draft. Approve it below, then publish.");
  // Q150: the greeting stays; the accepted notice has no field, and there is no Save button.
  await expect(card.getByRole("textbox")).toHaveCount(1);
  await expect(greetingField).toHaveValue("Thanks for calling.");
  await expect(card.getByRole("button")).toHaveCount(0);
  await expect(card.getByRole("status")).toBeFocused();

  await page.getByRole("button", { name: "Approve", exact: true }).click();
  await expect(page.getByTestId("faq-state")).toHaveText("Approved");
  const { data } = await client.from("knowledge_versions").select("content").eq("tenant_id", tenantId).eq("status", "published").single();
  expect(data?.content).toMatchObject({ greeting: "Thanks for calling.", recordingNotice: null });

  // Q150: a later change of the greeting is a draft again.
  await greetingField.fill("Hello, thanks for calling.");
  await card.getByRole("button", { name: "Save as draft" }).click();
  await expect(page.getByTestId("faq-state")).toHaveText("Draft: not approved");
  await expect(page.getByTestId("opening")).toContainText("Opening (draft, not approved yet):");
  await expect(page.getByTestId("opening")).toContainText("Hello, thanks for calling.");
  await expectNoSeriousA11yViolations(page);
});
