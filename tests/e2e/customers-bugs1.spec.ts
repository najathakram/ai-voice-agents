import { expect, test, type Page } from "@playwright/test";
import { memberClient, resetCustomers, signIn } from "./helpers";
import { bugs1Project, customerFacts, loadWorld, type Project } from "./world";

/**
 * Audit batch 1, customers half (SYNTHETIC data): no silent overwrite (A9), merge undone later and every number
 * kept (A6), who wrote the text (A4), search keeps apostrophes (A5). Each Playwright project owns its customers (L-006).
 */
const world = loadWorld();
const projectOf = (info: { project: { name: string } }) => info.project.name as Project;
const ids = (info: { project: { name: string } }) => world.customers[bugs1Project(projectOf(info))];
const facts = (info: { project: { name: string } }) => customerFacts(bugs1Project(projectOf(info)));

const visible = { visible: true } as const;
const toast = (page: Page) => page.getByRole("status");
const details = (page: Page) => page.getByRole("region", { name: "Customer details" });
const wants = (page: Page) => details(page).getByRole("group", { name: "What they want" });
const history = (page: Page) => page.getByRole("list", { name: "History, newest first" });
const CONFLICT = "Someone else changed this while you were editing. Your text is still here.";

async function openCustomer(page: Page, id: string) {
  await page.goto(`/customers?filter=all&c=${id}`);
  await expect(details(page)).toBeVisible();
}

async function dismissToast(page: Page) {
  const button = toast(page).getByRole("button", { name: "Dismiss" });
  if ((await button.count()) > 0) await button.click();
  await expect(toast(page)).toBeEmpty();
}

/** The job of a customer, found as a member (RLS applies), for a change "made by someone else". */
async function jobOf(contactId: string) {
  const staff = await memberClient(world.staffA);
  const { data, error } = await staff.from("leads").select("id").eq("contact_id", contactId).order("created_at").limit(1).single();
  if (error) throw new Error(error.message);
  return { staff, leadId: data.id as string };
}

test.beforeEach(async ({}, info) => {
  await resetCustomers(bugs1Project(projectOf(info)));
});

test("A9: a next step saved by someone else is not overwritten; the typed text stays and the saved text is shown", async ({ page }, info) => {
  const c = ids(info);
  await signIn(page, world.ownerA);
  await openCustomer(page, c.needs);
  const step = details(page).getByLabel("Change the next step");
  await step.fill("My typed step");
  const { staff, leadId } = await jobOf(c.needs);
  const other = await staff.rpc("lead_set_next_step", { p_tenant_id: world.alpha.tenantId, p_lead_id: leadId, p_text: "Someone else's step", p_due: null });
  expect(other.error).toBeNull();

  await details(page).getByRole("button", { name: "Save next step" }).click();
  await expect(details(page).getByRole("alert").filter({ hasText: CONFLICT })).toBeVisible();
  await expect(details(page).getByTestId("saved-now").filter(visible)).toContainText("Someone else's step");
  await expect(step).toHaveValue("My typed step");
  // The failure also stays: nothing was saved, so it does not fade.
  await page.screenshot({ path: `factory/evidence/screenshots/BUGS-1/A9-next-step-conflict-${projectOf(info)}.png`, fullPage: false });

  // Having seen what is saved, saving again is on purpose.
  await details(page).getByRole("button", { name: "Save next step" }).click();
  await expect(toast(page)).toContainText("Next step saved.");
  await expect(details(page).getByRole("alert").filter({ hasText: CONFLICT })).toHaveCount(0);
});

test("A9: job details and customer details are refused the same way, and nothing is saved", async ({ page }, info) => {
  const c = ids(info);
  await signIn(page, world.ownerA);
  await openCustomer(page, c.needs);
  const { staff, leadId } = await jobOf(c.needs);

  await details(page).getByRole("button", { name: /^Edit/ }).filter({ hasText: "what they want" }).click();
  const work = details(page).getByLabel("Work", { exact: true });
  await work.fill("My typed work");
  expect((await staff.rpc("lead_save_details", { p_tenant_id: world.alpha.tenantId, p_lead_id: leadId, p_scope: "Their work", p_site_address: null, p_timeline: null, p_budget_note: null })).error).toBeNull();
  await wants(page).getByRole("button", { name: "Save", exact: true }).click();
  await expect(details(page).getByRole("alert").filter({ hasText: CONFLICT })).toBeVisible();
  await expect(details(page).getByTestId("saved-now").filter(visible)).toContainText("Their work");
  await expect(work).toHaveValue("My typed work");
  await page.screenshot({ path: `factory/evidence/screenshots/BUGS-1/A9-job-details-conflict-${projectOf(info)}.png`, fullPage: false });
  await details(page).getByRole("button", { name: "Cancel" }).click();

  await details(page).getByRole("button", { name: "Edit details" }).click();
  const dialog = page.getByRole("dialog", { name: "Edit details" });
  await dialog.getByLabel("Address").fill("1 My Typed Road");
  const contact = await staff.rpc("contact_save", {
    p_tenant_id: world.alpha.tenantId, p_contact_id: c.needs, p_name: facts(info).names.needs, p_phone_e164: facts(info).phones.needs, p_email: null, p_address: "9 Their Road",
  });
  expect(contact.error).toBeNull();
  await dialog.getByRole("button", { name: "Save", exact: true }).click();
  await expect(dialog.getByRole("alert").filter({ hasText: CONFLICT })).toBeVisible();
  await expect(dialog.getByTestId("saved-now")).toContainText("9 Their Road");
  await expect(dialog.getByLabel("Address")).toHaveValue("1 My Typed Road");
  await page.screenshot({ path: `factory/evidence/screenshots/BUGS-1/A9-customer-details-conflict-${projectOf(info)}.png`, fullPage: false });
});

test("C1: Bob saves a step, Alice changes the stage, Alice saves: Bob's step is not overwritten", async ({ page }, info) => {
  const c = ids(info);
  await signIn(page, world.ownerA);
  await openCustomer(page, c.needs);
  const step = details(page).getByLabel("Change the next step");
  await step.fill("Alice typed step");
  // Bob saves another next step (version moves on).
  const { staff, leadId } = await jobOf(c.needs);
  expect((await staff.rpc("lead_set_next_step", { p_tenant_id: world.alpha.tenantId, p_lead_id: leadId, p_text: "Bob's step", p_due: null })).error).toBeNull();
  // Alice's own change on the screen (the page refreshes and shows Bob's step as saved).
  await details(page).getByRole("group", { name: "Stage" }).getByRole("button", { name: "Contacted", exact: true }).click();
  await expect(toast(page)).toContainText("Moved to Contacted.");
  await expect(details(page).getByText("Contacted", { exact: true })).toHaveCount(2);
  await dismissToast(page);
  await details(page).getByRole("button", { name: "Save next step" }).click();
  await expect(details(page).getByRole("alert").filter({ hasText: CONFLICT })).toBeVisible();
  await expect(details(page).getByTestId("saved-now").filter(visible)).toContainText("Bob's step");
  await expect(step).toHaveValue("Alice typed step");
});

test("C1: two saves in a row from one form both succeed, also after a change to another field", async ({ page }, info) => {
  const c = ids(info);
  await signIn(page, world.ownerA);
  await openCustomer(page, c.needs);
  const step = details(page).getByLabel("Change the next step");
  await step.fill("First save");
  await details(page).getByRole("button", { name: "Save next step" }).click();
  await expect(toast(page)).toContainText("Next step saved.");
  await step.fill("Second save");
  await details(page).getByRole("button", { name: "Save next step" }).click();
  await expect(toast(page)).toContainText("Next step saved.");
  await expect(details(page).getByRole("alert").filter({ hasText: CONFLICT })).toHaveCount(0);

  // A change to another field (the stage) refreshes the page: Alice's next save is still hers to make.
  await dismissToast(page);
  await details(page).getByRole("group", { name: "Stage" }).getByRole("button", { name: "Quoted", exact: true }).click();
  await expect(toast(page)).toContainText("Moved to Quoted.");
  await expect(details(page).getByText("Quoted", { exact: true })).toHaveCount(2);
  await dismissToast(page);
  await step.fill("Third save");
  await details(page).getByRole("button", { name: "Save next step" }).click();
  await expect(toast(page)).toContainText("Next step saved.");
  await expect(details(page).getByRole("alert").filter({ hasText: CONFLICT })).toHaveCount(0);
});

test("C1: Bob saves job details, Alice presses Done on the next step, Alice saves her details: Bob's details are not overwritten", async ({ page }, info) => {
  const c = ids(info);
  await signIn(page, world.ownerA);
  await openCustomer(page, c.needs);
  const { staff, leadId } = await jobOf(c.needs);
  await details(page).getByRole("button", { name: /^Edit/ }).filter({ hasText: "what they want" }).click();
  const work = details(page).getByLabel("Work", { exact: true });
  await work.fill("Alice typed work");
  expect((await staff.rpc("lead_save_details", { p_tenant_id: world.alpha.tenantId, p_lead_id: leadId, p_scope: "Bob's work", p_site_address: null, p_timeline: null, p_budget_note: null })).error).toBeNull();
  // Alice's own change to the same job (the version moves on again, and is hers).
  await details(page).getByRole("button", { name: /^Done/ }).click();
  await expect(toast(page)).toContainText("Next step done.");
  await dismissToast(page);
  await wants(page).getByRole("button", { name: "Save", exact: true }).click();
  await expect(details(page).getByRole("alert").filter({ hasText: CONFLICT })).toBeVisible();
  await expect(details(page).getByTestId("saved-now").filter(visible)).toContainText("Bob's work");
  await expect(work).toHaveValue("Alice typed work");
});

test("A9: a failure message stays until it is dismissed; a success message still fades", async ({ page }, info) => {
  const c = ids(info);
  await signIn(page, world.ownerA);
  await openCustomer(page, c.needs);
  const blocked = (url: URL) => url.pathname === "/customers";
  await page.route(blocked, (route) => (route.request().method() === "POST" ? route.abort() : route.continue()));
  await details(page).getByRole("group", { name: "Stage" }).getByRole("button", { name: "Contacted", exact: true }).click();
  await expect(toast(page)).toContainText("That did not save. Try again.");
  // C5: a failure is announced assertively, once: one alert holds the words, inside the always-mounted status region.
  await expect(toast(page).getByRole("alert")).toHaveCount(1);
  await expect(toast(page).getByRole("alert")).toContainText("That did not save. Try again.");
  await page.waitForTimeout(9_500);
  await expect(toast(page)).toContainText("That did not save. Try again.");
  await page.screenshot({ path: `factory/evidence/screenshots/BUGS-1/A9-failure-toast-after-9s-${projectOf(info)}.png`, fullPage: false });
  await dismissToast(page);

  await page.unroute(blocked);
  await details(page).getByRole("group", { name: "Stage" }).getByRole("button", { name: "Contacted", exact: true }).click();
  await expect(toast(page)).toContainText("Moved to Contacted.");
  await expect(toast(page).getByRole("alert")).toHaveCount(0);
  // A resting pointer holds a toast open, so move it away; a success message then leaves by itself.
  await page.mouse.move(0, 0);
  await expect(toast(page)).toBeEmpty({ timeout: 14_000 });
});

test("A6: Undo merge is on the history row, every number shows, and undoing separates them again", async ({ page }, info) => {
  const c = ids(info);
  const f = facts(info);
  await signIn(page, world.ownerA);
  await openCustomer(page, c.dupA);
  await details(page).getByRole("button", { name: "Merge with another customer" }).click();
  const dialog = page.getByRole("dialog", { name: "Merge with another customer" });
  await dialog.getByLabel("Name or number").fill(f.names.dupB);
  await dialog.getByRole("button", { name: new RegExp(f.names.dupB) }).click();
  await dialog.getByRole("button", { name: "Merge customers" }).click();
  await expect(toast(page)).toContainText("Merged. You can undo this.");
  await dismissToast(page);

  // Later: the toast is long gone, the history row still offers the way back.
  await openCustomer(page, c.dupA);
  const phones = details(page).getByRole("list", { name: "Phone numbers" });
  await expect(phones.getByRole("listitem")).toHaveCount(2);
  await expect(phones.getByRole("listitem").first()).toContainText(f.phones.dupA.slice(-4));
  await expect(phones.getByRole("listitem").nth(1)).toContainText(f.phones.dupB.slice(-4));
  await expect(phones.getByRole("listitem").nth(1)).toContainText("From a merged customer");
  await expect(history(page)).toContainText(`Merged with ${f.names.dupB}`);
  // Either number finds the customer.
  await page.goto(`/customers?filter=all&q=${f.phones.dupB.slice(-7)}`);
  await expect(page.locator(`[data-customer-row="${c.dupA}"]`).filter(visible)).toBeVisible();
  await expect(page.getByText(`1 customer matching "${f.phones.dupB.slice(-7)}"`).filter(visible)).toBeVisible();
  await openCustomer(page, c.dupA);
  await page.screenshot({ path: `factory/evidence/screenshots/BUGS-1/A6-merged-numbers-and-undo-${projectOf(info)}.png`, fullPage: false });

  await details(page).getByRole("button", { name: /^Undo merge/ }).click();
  await expect(toast(page)).toContainText("Merge undone.");
  await expect(details(page).getByRole("button", { name: /^Undo merge/ })).toHaveCount(0);
  await expect(history(page)).toContainText("undone");
  await expect(details(page).getByRole("list", { name: "Phone numbers" }).getByRole("listitem")).toHaveCount(1);
  await dismissToast(page);
  await openCustomer(page, c.dupB);
  await expect(details(page).getByRole("heading", { level: 2, name: f.names.dupB })).toBeVisible();
});

test("A6: staff do not see Undo merge", async ({ page }, info) => {
  const c = ids(info);
  const f = facts(info);
  const owner = await memberClient(world.ownerA);
  expect((await owner.rpc("contact_merge", { p_tenant_id: world.alpha.tenantId, p_from_id: c.dupB, p_into_id: c.dupA })).data).toBe(true);
  await signIn(page, world.staffA);
  await openCustomer(page, c.dupA);
  await expect(history(page)).toContainText(`Merged with ${f.names.dupB}`);
  await expect(details(page).getByRole("button", { name: /^Undo merge/ })).toHaveCount(0);
});

test("A4: text a person edited says who, never the caller", async ({ page }, info) => {
  const c = ids(info);
  await signIn(page, world.ownerA);
  await openCustomer(page, c.needs);
  // Seeded by hand with no call and no person on record: no source line, and never a false one.
  await expect(details(page).getByText("Written as the caller said it.")).toHaveCount(0);
  await details(page).getByRole("button", { name: /^Edit/ }).filter({ hasText: "what they want" }).click();
  await details(page).getByLabel("Timeline").fill("Next week");
  await wants(page).getByRole("button", { name: "Save", exact: true }).click();
  await expect(toast(page)).toContainText("Job details saved.");
  await expect(details(page).getByText(/^Edited by .+\. Started /)).toBeVisible();
  await expect(details(page).getByText("Written as the caller said it.")).toHaveCount(0);
  await page.screenshot({ path: `factory/evidence/screenshots/BUGS-1/A4-edited-by-${projectOf(info)}.png`, fullPage: false });
});

test("A4: a job opened from a call, untouched, says the caller said it", async ({ page }, info) => {
  const c = ids(info);
  const staff = await memberClient(world.staffA);
  const { leadId } = await jobOf(c.calm);
  // Mark the job as coming from a call the way the database does (service role only), by reading a real call of this business.
  const { serviceClient } = await import("./world");
  const db = serviceClient();
  const call = await db.from("calls").select("id").eq("tenant_id", world.alpha.tenantId).limit(1).single();
  expect(call.error).toBeNull();
  const set = await db.from("leads").update({ source_call_id: call.data!.id }).eq("id", leadId);
  expect(set.error).toBeNull();
  void staff;
  await signIn(page, world.ownerA);
  await openCustomer(page, c.calm);
  await expect(details(page).getByText(/^Written as the caller said it\. Started /)).toBeVisible();
});

test("A5: a search keeps the apostrophe and the heading says what was searched", async ({ page }, info) => {
  const c = ids(info);
  const f = facts(info);
  const owner = await memberClient(world.ownerA);
  const named = await owner.rpc("contact_save", { p_tenant_id: world.alpha.tenantId, p_contact_id: c.calm, p_name: `Rory O'Brien ${projectOf(info)}`, p_phone_e164: f.phones.calm, p_email: null, p_address: null });
  expect(named.error).toBeNull();
  await signIn(page, world.ownerA);
  await page.goto("/customers");
  const box = page.getByLabel("Name or number", { exact: true });
  await box.fill(`o'brien ${projectOf(info)}`);
  await page.getByRole("button", { name: "Search" }).click();
  await expect(page.locator(`[data-customer-row="${c.calm}"]`).filter(visible)).toBeVisible();
  await expect(page.getByText(`1 customer matching "o'brien ${projectOf(info)}"`).filter(visible)).toBeVisible();
  await page.screenshot({ path: `factory/evidence/screenshots/BUGS-1/A5-search-heading-${projectOf(info)}.png`, fullPage: false });
});
