import { expect, test, type BrowserContext, type Page } from "@playwright/test";
import { expectNoSeriousA11yViolations, memberClient, resetCustomers, signIn } from "./helpers";
import { customerFacts, loadWorld, serviceClient, tenantDay, type Project } from "./world";

/**
 * Customers (SYNTHETIC data). Each Playwright project owns its customers (L-006) and puts them back before
 * every test. Nothing here asserts a headline number: both projects share the business.
 */
const world = loadWorld();

const projectOf = (info: { project: { name: string } }) => info.project.name as Project;
const ids = (info: { project: { name: string } }) => world.customers[projectOf(info)];
const facts = (info: { project: { name: string } }) => customerFacts(projectOf(info));

// Streamed (Suspense) pages briefly hold a hidden copy of the content, so match visible elements only.
const visible = { visible: true } as const;
const row = (page: Page, id: string) => page.locator(`[data-customer-row="${id}"]`).filter(visible);
// The status element is the always-mounted wrapper (L-015): empty when there is no toast.
const toast = (page: Page) => page.getByRole("status");
const details = (page: Page) => page.getByRole("region", { name: "Customer details" });
const history = (page: Page) => page.getByRole("list", { name: "History, newest first" });
const focusIsBody = (page: Page) => page.evaluate(() => document.activeElement === document.body);
const chip = (page: Page, name: RegExp) => page.getByRole("navigation", { name: "Show customers" }).getByRole("link", { name });
const stageButton = (page: Page, label: string) => details(page).getByRole("group", { name: "Stage" }).getByRole("button", { name: label, exact: true });
const MERGE_ORDER = "This customer was merged again later. Undo the later merge first.";

async function openCustomer(page: Page, id: string, name?: string) {
  await page.goto(`/customers?filter=all&c=${id}`);
  await expect(details(page)).toBeVisible();
  if (name) await expect(details(page).getByRole("heading", { level: 2, name })).toBeVisible();
}

async function dismissToast(page: Page) {
  const button = toast(page).getByRole("button", { name: "Dismiss" });
  if ((await button.count()) > 0) await button.click();
  await expect(toast(page)).toBeEmpty();
}

/** Clicks Undo, waits for "Undone." and clears the toast (it sits over the page while the pointer rests on it). */
async function undo(page: Page) {
  await toast(page).getByRole("button", { name: "Undo" }).click();
  await expect(toast(page)).toContainText("Undone.");
  expect(await focusIsBody(page)).toBe(false);
  await dismissToast(page);
}

/** Presses Tab until the focused element matches; fails (with what had focus) after `max` presses. */
async function tabTo(page: Page, want: { id?: string; tag?: string; text?: string }, max = 160) {
  let last = "";
  for (let i = 0; i < max; i += 1) {
    await page.keyboard.press("Tab");
    const state = await page.evaluate((w) => {
      const el = document.activeElement as HTMLElement | null;
      if (!el) return { hit: false, label: "nothing" };
      const label = `${el.tagName.toLowerCase()}#${el.id}:${(el.textContent ?? "").trim().slice(0, 30)}`;
      const hit =
        (w.id === undefined || el.id === w.id) &&
        (w.tag === undefined || el.tagName.toLowerCase() === w.tag) &&
        (w.text === undefined || (el.textContent ?? "").trim().startsWith(w.text));
      return { hit, label };
    }, want);
    last = state.label;
    if (state.hit) return;
  }
  throw new Error(`Tab never reached ${JSON.stringify(want)}; last focus was ${last}`);
}

test.beforeEach(async ({}, info) => {
  await resetCustomers(projectOf(info));
});

test("list: chips filter by who needs you, rows say why", async ({ page }, info) => {
  const c = ids(info);
  await signIn(page, world.ownerA);
  await page.goto("/customers");
  await expect(page.getByRole("heading", { level: 1, name: "Customers" })).toBeVisible();
  await expect(page.getByText(/^\d+ needs? you today$/).filter(visible)).toBeVisible();
  await expect(chip(page, /^Needs you today/)).toHaveAttribute("aria-current", "page");
  await expect(chip(page, /^All$/)).not.toHaveAttribute("aria-current", "page");

  // Needs you today: an overdue next step, and a new job with no next step. Not a job that is on track.
  await expect(row(page, c.needs)).toBeVisible();
  await expect(row(page, c.dupA)).toBeVisible();
  await expect(row(page, c.calm)).toHaveCount(0);
  await expect(row(page, c.dupB)).toHaveCount(0);
  const needs = row(page, c.needs);
  await expect(needs).toContainText(facts(info).names.needs);
  await expect(needs).toContainText("Needs you today");
  await expect(needs).toContainText("Call back about the roof");
  await expect(needs).toContainText(/^[\s\S]*Overdue since /);
  await expect(needs).toContainText("New");
  await expect(needs).toContainText("Nobody yet");

  await chip(page, /^All$/).click();
  await expect(page).toHaveURL(/filter=all/);
  await expect(chip(page, /^All$/)).toHaveAttribute("aria-current", "page");
  for (const id of Object.values(c)) await expect(row(page, id)).toBeVisible();
  const calm = row(page, c.calm);
  await expect(calm).toContainText("Contacted");
  await expect(calm).toContainText("Send quote");
  await expect(calm).toContainText("Due ");
  await expect(calm).not.toContainText("Needs you today");
});

test("search: by name and by number, from the Needs you today chip", async ({ page }, info) => {
  const c = ids(info);
  const f = facts(info);
  await signIn(page, world.ownerA);
  await page.goto("/customers");
  const box = page.getByLabel("Name or number", { exact: true });

  // The calm customer is not on the Needs you today chip, but a search looks through everyone.
  await expect(row(page, c.calm)).toHaveCount(0);
  await box.fill(f.names.calm.toLowerCase());
  await page.getByRole("button", { name: "Search" }).click();
  await expect(page).toHaveURL(/q=/);
  await expect(row(page, c.calm)).toBeVisible();
  await expect(row(page, c.needs)).toHaveCount(0);
  await expect(page.getByText("1 match in all customers").filter(visible)).toBeVisible();
  await expect(chip(page, /^Needs you today/)).not.toHaveAttribute("aria-current", "page");

  await page.getByRole("link", { name: "Clear search" }).click();
  await expect(page).not.toHaveURL(/q=/);
  await expect(chip(page, /^Needs you today/)).toHaveAttribute("aria-current", "page");

  // By number: seven digits typed any way a person would.
  const digits = f.phones.calm.slice(-7);
  await page.getByLabel("Name or number", { exact: true }).fill(`${digits.slice(0, 3)} ${digits.slice(3)}`);
  await page.getByLabel("Name or number", { exact: true }).press("Enter");
  await expect(page).toHaveURL(/q=/);
  await expect(row(page, c.calm)).toBeVisible();
  await expect(page.getByText("1 match in all customers").filter(visible)).toBeVisible();

  // Nothing matches: say so, and offer the way out.
  await page.getByLabel("Name or number", { exact: true }).fill("zzzz nobody");
  await page.getByRole("button", { name: "Search" }).click();
  await expect(page.getByText("No customers match.").filter(visible)).toBeVisible();
  await page.getByRole("link", { name: "Clear search" }).click();
  await expect(page).not.toHaveURL(/q=/);
});

test("open a customer: details, current job, call link", async ({ page }, info) => {
  const c = ids(info);
  const f = facts(info);
  await signIn(page, world.ownerA);
  await page.goto("/customers?filter=all");
  await page.locator(`#customer-link-${c.needs}`).filter(visible).click();
  await expect(page).toHaveURL(new RegExp(`c=${c.needs}`));
  await expect(details(page).getByRole("heading", { level: 2, name: f.names.needs })).toBeVisible();
  await expect(details(page).getByRole("link", { name: /^Call \(555\) 010-1\d01$/ })).toHaveAttribute("href", `tel:${f.phones.needs}`);
  await expect(stageButton(page, "New")).toHaveAttribute("aria-current", "step");
  await expect(details(page).getByText("Fix a leaking roof over the garage")).toBeVisible();
  await expect(details(page).getByText("12 Elm Street")).toBeVisible();
  // What the caller did not say stays "Not known yet", never a guess.
  await expect(details(page).getByText("Not known yet").first()).toBeVisible();
  await expect(details(page).getByText("Nothing here yet.")).toBeVisible();
});

test("stage: every step changes and can be undone; lost and reopen", async ({ page }, info) => {
  const c = ids(info);
  await signIn(page, world.ownerA);
  await openCustomer(page, c.needs);
  await expect(stageButton(page, "New")).toHaveAttribute("aria-current", "step");

  for (const label of ["Contacted", "Visit booked", "Quoted", "Won"]) {
    await stageButton(page, label).click();
    await expect(toast(page)).toContainText(`Moved to ${label}.`);
    await expect(stageButton(page, label)).toHaveAttribute("aria-current", "step");
    await expect(stageButton(page, "New")).not.toHaveAttribute("aria-current", "step");
    await expect(history(page)).toContainText(`Stage changed from New to ${label}`);
    await undo(page);
    await expect(stageButton(page, "New")).toHaveAttribute("aria-current", "step");
    await expect(stageButton(page, label)).not.toHaveAttribute("aria-current", "step");
  }

  await details(page).getByRole("button", { name: "Mark lost" }).click();
  await expect(toast(page)).toContainText("Marked lost.");
  await expect(details(page).getByRole("button", { name: "Reopen" })).toBeVisible();
  await expect(details(page).locator('[aria-current="step"]')).toHaveCount(0);
  await dismissToast(page);
  await details(page).getByRole("button", { name: "Reopen" }).click();
  await expect(toast(page)).toContainText("Reopened.");
  await expect(stageButton(page, "New")).toHaveAttribute("aria-current", "step");
  await undo(page);
  await expect(details(page).getByRole("button", { name: "Reopen" })).toBeVisible();
});

test("next step: set, change, Done and Undo; the form says what is missing", async ({ page }, info) => {
  const c = ids(info);
  await signIn(page, world.ownerA);

  // Done and Undo on the overdue step.
  await openCustomer(page, c.needs);
  await expect(details(page).getByText("Call back about the roof").first()).toBeVisible();
  await details(page).getByRole("button", { name: /^Done/ }).click();
  await expect(toast(page)).toContainText("Next step done.");
  await expect(details(page).getByText("No next step.")).toBeVisible();
  await expect(history(page)).toContainText("Next step done");
  await undo(page);
  await expect(details(page).getByRole("button", { name: /^Done\s*:\s*Call back about the roof$/ })).toBeVisible();

  // Change an existing step with a quick pick and a date, then take it back.
  await openCustomer(page, c.calm);
  await details(page).getByRole("button", { name: "Book a visit" }).click();
  await expect(details(page).getByLabel("Change the next step")).toHaveValue("Book a visit");
  await details(page).getByLabel("Due date").fill(tenantDay(3));
  await details(page).getByRole("button", { name: "Save next step" }).click();
  await expect(toast(page)).toContainText("Next step saved.");
  await expect(details(page).getByRole("button", { name: /^Done\s*:\s*Book a visit$/ })).toBeVisible();
  await undo(page);
  await expect(details(page).getByRole("button", { name: /^Done\s*:\s*Send quote$/ })).toBeVisible();

  // Validation, on a customer with no next step.
  await openCustomer(page, c.dupA);
  await details(page).getByRole("button", { name: "Save next step" }).click();
  await expect(details(page).getByRole("alert").filter({ hasText: "Enter the next step." })).toBeVisible();
  await details(page).getByLabel("Due date").fill(tenantDay(2));
  await details(page).getByRole("button", { name: "Save next step" }).click();
  await expect(details(page).getByRole("alert").filter({ hasText: "Add the next step first." })).toBeVisible();
});

test("assign: choose a team member and Undo", async ({ page }, info) => {
  const c = ids(info);
  await signIn(page, world.ownerA);
  await openCustomer(page, c.needs);
  const select = details(page).getByLabel("Looked after by", { exact: true });
  await expect(select).toHaveValue("");
  await select.selectOption({ label: "Sam Staff" });
  await expect(toast(page)).toContainText("Assigned.");
  await expect(select.locator("option:checked")).toHaveText("Sam Staff");
  await expect(history(page)).toContainText("Now looked after by Sam Staff");
  await undo(page);
  await expect(select).toHaveValue("");
  await expect(select.locator("option:checked")).toHaveText("Nobody yet");
});

test("notes: add, edit, delete, and each can be undone", async ({ page }, info) => {
  const c = ids(info);
  await signIn(page, world.ownerA);
  await openCustomer(page, c.calm);
  const item = (text: string) => history(page).getByRole("listitem").filter({ hasText: text });
  const first = `Asked for a quote on two gutters ${projectOf(info)}`;

  // Add, then Undo (an undone add removes the note).
  await details(page).getByLabel("Add a note").fill(first);
  await details(page).getByRole("button", { name: "Save", exact: true }).click();
  await expect(toast(page)).toContainText("Note saved.");
  await expect(item(first)).toBeVisible();
  await undo(page);
  await expect(item(first)).toHaveCount(0);

  // Add again with Ctrl+Enter.
  await details(page).getByLabel("Add a note").fill(first);
  await details(page).getByLabel("Add a note").press("Control+Enter");
  await expect(toast(page)).toContainText("Note saved.");
  await expect(item(first)).toBeVisible();
  await expect(details(page).getByLabel("Add a note")).toHaveValue("");
  await dismissToast(page);

  // Edit, Undo, edit again.
  const edited = `${first}, and one downpipe`;
  await item(first).getByRole("button", { name: /^Edit note from/ }).click();
  await item(first).getByLabel("Edit note").fill(edited);
  await item(first).getByRole("button", { name: "Save", exact: true }).click();
  await expect(toast(page)).toContainText("Note updated.");
  await expect(item(edited)).toContainText("edited");
  await undo(page);
  await expect(item(first)).toBeVisible();
  await expect(item(edited)).toHaveCount(0);
  await item(first).getByRole("button", { name: /^Edit note from/ }).click();
  // While a note is being edited its text is in the box, so find the open form by its label, not by the note text.
  const editing = history(page).getByRole("listitem").filter({ has: page.getByLabel("Edit note") });
  await editing.getByLabel("Edit note").fill("");
  await editing.getByRole("button", { name: "Save", exact: true }).click();
  await expect(editing.getByRole("alert")).toContainText("A note cannot be empty. Delete it instead.");
  await editing.getByRole("button", { name: "Cancel" }).click();

  // Delete, Undo (restore), delete for good.
  await item(first).getByRole("button", { name: /^Delete note from/ }).click();
  await expect(toast(page)).toContainText("Note deleted.");
  await expect(item(first)).toHaveCount(0);
  await undo(page);
  await expect(item(first)).toBeVisible();
  await item(first).getByRole("button", { name: /^Delete note from/ }).click();
  await expect(toast(page)).toContainText("Note deleted.");
  await expect(item(first)).toHaveCount(0);
  await dismissToast(page);
  await page.reload();
  await expect(details(page)).toBeVisible();
  await expect(item(first)).toHaveCount(0);

  // An empty note is refused in plain words.
  await details(page).getByRole("button", { name: "Save", exact: true }).click();
  await expect(details(page).getByRole("alert").filter({ hasText: "Write a note first." })).toBeVisible();
});

test("edit details: saved, undone, each validation message, number already in use", async ({ page }, info) => {
  const c = ids(info);
  const f = facts(info);
  await signIn(page, world.ownerA);
  await openCustomer(page, c.calm, f.names.calm);

  await details(page).getByRole("button", { name: "Edit details" }).click();
  const dialog = page.getByRole("dialog", { name: "Edit details" });
  await expect(dialog).toBeVisible();
  const name = dialog.getByLabel("Name", { exact: true });
  const phone = dialog.getByLabel("Phone", { exact: true });
  const email = dialog.getByLabel("Email", { exact: true });
  await expect(name).toHaveValue(f.names.calm);
  await expect(email).toHaveValue(`casey-${projectOf(info)}@example.test`);

  // Validation words.
  await name.fill("");
  await phone.fill("");
  await dialog.getByRole("button", { name: "Save" }).click();
  await expect(dialog.getByText("Enter a name")).toBeVisible();
  await name.fill("Casey Calm");
  await phone.fill("555 01");
  await dialog.getByRole("button", { name: "Save" }).click();
  await expect(dialog.getByText("That number is too short")).toBeVisible();
  await phone.fill(f.phones.calm);
  await email.fill("not an email");
  await dialog.getByRole("button", { name: "Save" }).click();
  await expect(dialog.getByText("Enter an email like name@example.com")).toBeVisible();

  // A number another customer already has points to Merge.
  await email.fill(`casey-${projectOf(info)}@example.test`);
  await phone.fill(f.phones.needs.replace(/^\+1(\d{3})(\d{3})(\d{4})$/, "($1) $2-$3"));
  await dialog.getByRole("button", { name: "Save" }).click();
  await expect(dialog.getByText("Another customer already has that number. Merge them instead.")).toBeVisible();
  await expect(dialog.getByRole("button", { name: "Merge with another customer" })).toBeVisible();
  // A dialog hides the page behind it from the accessibility tree, so look for any status, hidden or not.
  await expect(page.getByRole("status", { includeHidden: true })).toBeEmpty();

  // A good save closes the dialog, shows the toast, and Undo puts the old details back.
  await phone.fill(f.phones.calm);
  await name.fill("Casey Calmer");
  await dialog.getByRole("button", { name: "Save" }).click();
  await expect(dialog).toHaveCount(0);
  await expect(toast(page)).toContainText("Details saved.");
  await expect(details(page).getByRole("heading", { level: 2, name: "Casey Calmer" })).toBeVisible();
  await expect(history(page)).toContainText("Changed name");
  await undo(page);
  await expect(details(page).getByRole("heading", { level: 2, name: f.names.calm })).toBeVisible();
});

test("a number in use offers the merge picker, starting from that number", async ({ page }, info) => {
  const c = ids(info);
  const f = facts(info);
  await signIn(page, world.ownerA);
  await openCustomer(page, c.calm);
  await details(page).getByRole("button", { name: "Edit details" }).click();
  const dialog = page.getByRole("dialog", { name: "Edit details" });
  await dialog.getByLabel("Phone", { exact: true }).fill(f.phones.dupA);
  await dialog.getByRole("button", { name: "Save" }).click();
  await dialog.getByRole("button", { name: "Merge with another customer" }).click();
  const merge = page.getByRole("dialog", { name: "Merge with another customer" });
  await expect(merge).toBeVisible();
  await expect(merge.getByLabel("Name or number")).toHaveValue(f.phones.dupA);
  await expect(merge.getByRole("button", { name: new RegExp(f.names.dupA) })).toBeVisible();
});

test("new job: added, and Undo removes it unless it has changed", async ({ page }, info) => {
  const c = ids(info);
  const db = serviceClient();
  await signIn(page, world.ownerA);
  await openCustomer(page, c.needs);
  await expect(details(page).getByText(/^Older jobs/)).toHaveCount(0);

  await details(page).getByRole("button", { name: "New job" }).click();
  await expect(toast(page)).toContainText("New job added.");
  await expect(details(page).getByText("Older jobs (1)")).toBeVisible();
  await undo(page);
  await expect(details(page).getByText(/^Older jobs/)).toHaveCount(0);

  // Same again, but the job gets a next step from someone else before Undo: it is kept, and the toast says so.
  await details(page).getByRole("button", { name: "New job" }).click();
  await expect(toast(page)).toContainText("New job added.");
  const { data: newest, error } = await db.from("leads").select("id").eq("contact_id", c.needs).order("created_at", { ascending: false }).limit(1).single();
  if (error) throw error;
  const changed = await db.from("leads").update({ next_step: "Walk the roof", next_step_due: tenantDay(4) }).eq("id", newest.id);
  if (changed.error) throw changed.error;
  await toast(page).getByRole("button", { name: "Undo" }).click();
  await expect(toast(page)).toContainText("That job has changed, so it was kept.");
  await expect(toast(page).getByRole("button", { name: "Undo" })).toHaveCount(0);
  await page.reload();
  await expect(details(page).getByText("Older jobs (1)")).toBeVisible();
});

test("a save that fails puts the old value back and says so", async ({ page }, info) => {
  const c = ids(info);
  await signIn(page, world.ownerA);
  await openCustomer(page, c.needs);
  const blocked = (url: URL) => url.pathname === "/customers";
  // Server actions are POSTs carrying a Next-Action header; cut every one of them.
  await page.route(blocked, (route) => (route.request().method() === "POST" ? route.abort() : route.continue()));

  await stageButton(page, "Contacted").click();
  await expect(toast(page)).toContainText("That did not save. Try again.");
  await expect(stageButton(page, "New")).toHaveAttribute("aria-current", "step");
  await expect(stageButton(page, "Contacted")).not.toHaveAttribute("aria-current", "step");
  await expect(toast(page).getByRole("button", { name: "Undo" })).toHaveCount(0);

  const select = details(page).getByLabel("Looked after by", { exact: true });
  await select.selectOption({ label: "Sam Staff" });
  await expect(toast(page)).toContainText("That did not save. Try again.");
  await expect(select.locator("option:checked")).toHaveText("Nobody yet");

  // A note that cannot be saved keeps what was typed and says so beside the box.
  await details(page).getByLabel("Add a note").fill("This should survive");
  await details(page).getByRole("button", { name: "Save", exact: true }).click();
  await expect(details(page).getByRole("alert").filter({ hasText: "That did not save. Try again." })).toBeVisible();
  await expect(details(page).getByLabel("Add a note")).toHaveValue("This should survive");

  // Once the connection is back the same click works.
  await page.unroute(blocked);
  await stageButton(page, "Contacted").click();
  await expect(toast(page)).toContainText("Moved to Contacted.");
});

test("merge as owner: pick, confirm in plain words, Undo", async ({ page }, info) => {
  const c = ids(info);
  const f = facts(info);
  await signIn(page, world.ownerA);
  await openCustomer(page, c.dupA, f.names.dupA);
  await details(page).getByRole("button", { name: "Merge with another customer" }).click();
  const dialog = page.getByRole("dialog", { name: "Merge with another customer" });
  await expect(dialog).toBeVisible();
  await dialog.getByLabel("Name or number").fill(f.names.dupB);
  await dialog.getByRole("button", { name: new RegExp(f.names.dupB) }).click();
  await expect(dialog.getByText(`Their calls, jobs and notes move to ${f.names.dupA}. You can undo this.`)).toBeVisible();
  await dialog.getByRole("button", { name: "Merge customers" }).click();
  await expect(dialog).toHaveCount(0);
  await expect(toast(page)).toContainText("Merged. You can undo this.");
  await expect(history(page)).toContainText(`Merged with ${f.names.dupB}`);
  await expect(details(page).getByText("Older jobs (1)")).toBeVisible();

  await undo(page);
  await expect(details(page).getByText(/^Older jobs/)).toHaveCount(0);
  await page.goto(`/customers?filter=all&c=${c.dupB}`);
  await expect(details(page).getByRole("heading", { level: 2, name: f.names.dupB })).toBeVisible();
  await expect(page).toHaveURL(new RegExp(`c=${c.dupB}`));
});

test("undo a merge that was merged again later: refused in order, works in reverse order", async ({ page }, info) => {
  const c = ids(info);
  const f = facts(info);
  const owner = await memberClient(world.ownerA);
  const tenantId = world.alpha.tenantId;
  await signIn(page, world.ownerA);
  await openCustomer(page, c.dupA, f.names.dupA);
  await details(page).getByRole("button", { name: "Merge with another customer" }).click();
  const dialog = page.getByRole("dialog", { name: "Merge with another customer" });
  await dialog.getByLabel("Name or number").fill(f.names.dupB);
  await dialog.getByRole("button", { name: new RegExp(f.names.dupB) }).click();
  await dialog.getByRole("button", { name: "Merge customers" }).click();
  await expect(toast(page)).toContainText("Merged. You can undo this.");

  // Someone else merges the surviving customer into a third one while the toast is still up.
  const later = await owner.rpc("contact_merge", { p_tenant_id: tenantId, p_from_id: c.dupA, p_into_id: c.dupC });
  expect(later.error).toBeNull();
  await toast(page).getByRole("button", { name: "Undo" }).click();
  await expect(toast(page)).toContainText(MERGE_ORDER);
  await expect(toast(page).getByRole("button", { name: "Undo" })).toHaveCount(0);
  const db = serviceClient();
  const still = await db.from("contacts").select("merged_into_id").eq("id", c.dupB).single();
  expect(still.data?.merged_into_id).toBe(c.dupA);

  // Reverse order is allowed.
  const second = await owner.rpc("contact_unmerge", { p_tenant_id: tenantId, p_from_id: c.dupA });
  expect(second.error).toBeNull();
  const first = await owner.rpc("contact_unmerge", { p_tenant_id: tenantId, p_from_id: c.dupB });
  expect(first.error).toBeNull();
  const after = await db.from("contacts").select("id, merged_into_id").in("id", [c.dupA, c.dupB, c.dupC]);
  expect(after.data?.every((r) => r.merged_into_id === null)).toBe(true);
});

test("a merged-away customer link goes to the customer it was merged into", async ({ page }, info) => {
  const c = ids(info);
  const f = facts(info);
  const owner = await memberClient(world.ownerA);
  const merged = await owner.rpc("contact_merge", { p_tenant_id: world.alpha.tenantId, p_from_id: c.dupB, p_into_id: c.dupA });
  expect(merged.error).toBeNull();
  await signIn(page, world.ownerA);
  await page.goto(`/customers?filter=all&c=${c.dupB}`);
  await expect(page).toHaveURL(new RegExp(`c=${c.dupA}`));
  await expect(details(page).getByRole("heading", { level: 2, name: f.names.dupA })).toBeVisible();
  await expect(history(page)).toContainText(`Merged with ${f.names.dupB}`);
  // The merged-away customer is gone from the list.
  await expect(row(page, c.dupB)).toHaveCount(0);
});

test("staff cannot merge: no control, and the database refuses too", async ({ page }, info) => {
  const c = ids(info);
  const f = facts(info);
  await signIn(page, world.staffA);
  await openCustomer(page, c.dupA, f.names.dupA);
  await expect(details(page).getByRole("button", { name: "Edit details" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Merge with another customer" })).toHaveCount(0);

  // A taken number says who can fix it, without a merge button.
  await details(page).getByRole("button", { name: "Edit details" }).click();
  const dialog = page.getByRole("dialog", { name: "Edit details" });
  await dialog.getByLabel("Phone", { exact: true }).fill(f.phones.needs);
  await dialog.getByRole("button", { name: "Save" }).click();
  await expect(dialog.getByText("Another customer already has that number. Ask an owner or manager to merge them.")).toBeVisible();
  await expect(dialog.getByRole("button", { name: "Merge with another customer" })).toHaveCount(0);

  const staff = await memberClient(world.staffA);
  const refused = await staff.rpc("contact_merge", { p_tenant_id: world.alpha.tenantId, p_from_id: c.dupB, p_into_id: c.dupA });
  // The function answers false (not allowed) rather than raising, the same answer as for an unknown id.
  expect(refused.error).toBeNull();
  expect(refused.data).toBe(false);
  const after = await serviceClient().from("contacts").select("merged_into_id").eq("id", c.dupB).single();
  expect(after.data?.merged_into_id).toBeNull();
});

test("a call links to its customer and the history links back to the call", async ({ page }) => {
  await signIn(page, world.ownerA);
  await page.goto(`/calls/${world.linkedCallId}`);
  const link = page.getByRole("link", { name: "Lena Linked" }).filter(visible);
  await expect(link).toHaveAttribute("href", `/customers?c=${world.linkedContactId}`);
  await link.click();
  await expect(page).toHaveURL(new RegExp(`c=${world.linkedContactId}`));
  await expect(details(page).getByRole("heading", { level: 2, name: "Lena Linked" })).toBeVisible();
  const callLink = history(page).getByRole("link", { name: /^Call on / });
  await expect(callLink).toHaveAttribute("href", `/calls/${world.linkedCallId}`);
  await callLink.click();
  await expect(page).toHaveURL(new RegExp(`/calls/${world.linkedCallId}`));
  await expect(page.getByRole("link", { name: "Lena Linked" }).filter(visible)).toBeVisible();
});

test("another business sees none of these customers, not even by URL", async ({ page }, info) => {
  const c = ids(info);
  const f = facts(info);
  await signIn(page, world.ownerB);
  await page.goto("/customers?filter=all");
  await expect(page.getByText("Bruno Bravo").filter(visible).first()).toBeVisible();
  await expect(page.getByText(/Pat Needs|Casey Calm|Dana (Alpha|Beta|Gamma)|Lena Linked/)).toHaveCount(0);

  await page.goto(`/customers?filter=all&c=${c.needs}`);
  await expect(page.getByText("This customer could not be found.").filter(visible)).toBeVisible();
  await expect(page.getByText(f.names.needs)).toHaveCount(0);
  await expect(page.getByText("Call back about the roof")).toHaveCount(0);

  await page.goto(`/customers?filter=all&q=${f.phones.needs.slice(-7)}`);
  await expect(page.getByText("No customers match.").filter(visible)).toBeVisible();
  await expect(row(page, c.needs)).toHaveCount(0);
});

test("a business with no customers says so; nobody needing you says so", async ({ page }) => {
  await signIn(page, world.ownerC);
  await page.goto("/customers?filter=all");
  await expect(page.getByText("No customers yet. They appear here after their first call.").filter(visible)).toBeVisible();
  await expectNoSeriousA11yViolations(page);
  await page.goto("/customers");
  await expect(page.getByText("Nobody needs you today.").filter(visible)).toBeVisible();
  await expect(page.getByRole("link", { name: "See all customers" })).toBeVisible();
  await expect(page.getByText("0 need you today").filter(visible)).toBeVisible();
  await expectNoSeriousA11yViolations(page);
});

test("keyboard only: list, detail, a stage change, Undo, and a dialog; focus never falls to the page body", async ({ page }, info) => {
  const c = ids(info);
  const f = facts(info);
  await signIn(page, world.ownerA);
  await page.goto("/customers?filter=all");
  await expect(row(page, c.needs)).toBeVisible();

  await tabTo(page, { id: `customer-link-${c.needs}` });
  await page.keyboard.press("Enter");
  await expect(page).toHaveURL(new RegExp(`c=${c.needs}`));
  await expect(details(page).getByRole("heading", { level: 2, name: f.names.needs })).toBeVisible();
  // Opening a customer by keyboard must not leave focus on <body>, even where the list is replaced by the detail.
  await expect.poll(() => focusIsBody(page)).toBe(false);

  await tabTo(page, { tag: "button", text: "Contacted" });
  await page.keyboard.press("Enter");
  await expect(toast(page)).toContainText("Moved to Contacted.");
  await expect(stageButton(page, "Contacted")).toHaveAttribute("aria-current", "step");
  expect(await focusIsBody(page)).toBe(false);

  await tabTo(page, { tag: "button", text: "Undo" });
  await page.keyboard.press("Enter");
  await expect(toast(page)).toContainText("Undone.");
  await expect(stageButton(page, "New")).toHaveAttribute("aria-current", "step");
  await expect.poll(() => focusIsBody(page)).toBe(false);

  await tabTo(page, { tag: "button", text: "Edit details" });
  await page.keyboard.press("Enter");
  const dialog = page.getByRole("dialog", { name: "Edit details" });
  await expect(dialog).toBeVisible();
  const insideDialog = () => page.evaluate(() => Boolean(document.activeElement?.closest('[role="dialog"]')));
  await expect.poll(insideDialog).toBe(true);
  // Tab stays inside the dialog (it traps focus), all the way round.
  for (let i = 0; i < 10; i += 1) {
    await page.keyboard.press("Tab");
    expect(await insideDialog(), `focus left the dialog on Tab ${i + 1}`).toBe(true);
  }
  await page.keyboard.press("Escape");
  await expect(dialog).toHaveCount(0);
  await expect.poll(() => page.evaluate(() => document.activeElement?.textContent?.trim())).toBe("Edit details");
});

test("reduced motion: the screen and its undo still work", async ({ page }, info) => {
  const c = ids(info);
  await page.emulateMedia({ reducedMotion: "reduce" });
  await signIn(page, world.ownerA);
  await page.goto("/customers?filter=all");
  await page.locator(`#customer-link-${c.calm}`).filter(visible).click();
  await expect(page).toHaveURL(new RegExp(`c=${c.calm}`));
  await stageButton(page, "Quoted").click();
  await expect(toast(page)).toContainText("Moved to Quoted.");
  await toast(page).getByRole("button", { name: "Undo" }).click();
  await expect(toast(page)).toContainText("Undone.");
  await expect(stageButton(page, "Contacted")).toHaveAttribute("aria-current", "step");
  expect(await focusIsBody(page)).toBe(false);
  await dismissToast(page);
  await chip(page, /^Needs you today/).or(page.getByRole("link", { name: "Back to customers" })).first().click();
  await expect(page).not.toHaveURL(/c=/);
});

test("detail: desktop shows it beside the list, a phone shows it full screen with Back to customers", async ({ page }, info) => {
  const c = ids(info);
  await signIn(page, world.ownerA);
  await page.goto("/customers?filter=all");
  await page.locator(`#customer-link-${c.needs}`).filter(visible).click();
  await expect(page).toHaveURL(new RegExp(`c=${c.needs}`));
  await expect(details(page)).toBeVisible();
  const back = page.getByRole("link", { name: "Back to customers" });
  if (info.project.name === "desktop") {
    await expect(row(page, c.needs)).toBeVisible();
    await expect(back).toBeHidden();
  } else {
    await expect(row(page, c.needs)).toHaveCount(0);
    await expect(page.getByRole("navigation", { name: "Show customers" })).toBeHidden();
    await back.click();
    await expect(page).not.toHaveURL(/c=/);
    await expect(row(page, c.needs)).toBeVisible();
    await expect(details(page)).toHaveCount(0);
    // Focus goes back to the row that was open, not to the page body.
    await expect.poll(() => page.evaluate(() => document.activeElement?.id)).toBe(`customer-link-${c.needs}`);
  }
});

test("accessibility: list, detail and every dialog have no serious violations", async ({ page }, info) => {
  const c = ids(info);
  const f = facts(info);
  await signIn(page, world.ownerA);

  await page.goto("/customers");
  await expect(row(page, c.needs)).toBeVisible();
  await expectNoSeriousA11yViolations(page);
  await page.goto("/customers?filter=all");
  await expect(row(page, c.calm)).toBeVisible();
  await expectNoSeriousA11yViolations(page);
  await page.goto("/customers?q=zzzz");
  await expect(page.getByText("No customers match.").filter(visible)).toBeVisible();
  await expectNoSeriousA11yViolations(page);

  await openCustomer(page, c.calm, f.names.calm);
  await expectNoSeriousA11yViolations(page);

  // Notes and the job's own edit form.
  await details(page).getByRole("button", { name: /^Edit what they want/ }).click();
  await expect(details(page).getByLabel("Site address")).toBeVisible();
  await expectNoSeriousA11yViolations(page);
  await details(page).getByRole("button", { name: "Cancel" }).click();

  await details(page).getByRole("button", { name: "Edit details" }).click();
  const edit = page.getByRole("dialog", { name: "Edit details" });
  await expect(edit).toBeVisible();
  await expectNoSeriousA11yViolations(page);
  await edit.getByLabel("Name", { exact: true }).fill("");
  await edit.getByLabel("Phone", { exact: true }).fill("");
  await edit.getByLabel("Email", { exact: true }).fill("nope");
  await edit.getByRole("button", { name: "Save" }).click();
  await expect(edit.getByText("Enter a name")).toBeVisible();
  await expectNoSeriousA11yViolations(page);
  await edit.getByLabel("Name", { exact: true }).fill(f.names.calm);
  await edit.getByLabel("Phone", { exact: true }).fill(f.phones.needs);
  await edit.getByLabel("Email", { exact: true }).fill("");
  await edit.getByRole("button", { name: "Save" }).click();
  await expect(edit.getByText("Another customer already has that number.")).toBeVisible();
  await expectNoSeriousA11yViolations(page);
  await page.keyboard.press("Escape");
  await expect(edit).toHaveCount(0);

  await details(page).getByRole("button", { name: "Merge with another customer" }).click();
  const merge = page.getByRole("dialog", { name: "Merge with another customer" });
  await expect(merge).toBeVisible();
  await merge.getByLabel("Name or number").fill(f.names.dupB);
  await expect(merge.getByRole("button", { name: new RegExp(f.names.dupB) })).toBeVisible();
  await expectNoSeriousA11yViolations(page);
  await merge.getByRole("button", { name: new RegExp(f.names.dupB) }).click();
  await expect(merge.getByText(/Their calls, jobs and notes move to/)).toBeVisible();
  await expectNoSeriousA11yViolations(page);
});

/**
 * Loading state. The shell (skeleton) of a streamed page is only on screen between the first bytes and the data,
 * a few milliseconds on a local machine, so the test serves the real document cut off after a chosen number of
 * streamed chunks and keeps the scripts from running. What the person sees while waiting is exactly that markup.
 * Chunk 1 is the page skeleton (the shell is open, the page is not); chunk 2 is the page with the detail pane still
 * loading. The test names what it expects, so a change to the page's streaming structure fails loudly here.
 */
async function serveCutOff(page: Page, context: BrowserContext, keepChunks: number) {
  await context.route("**/_next/static/**/*.js", (route) => route.abort());
  await page.route(/\/customers(\?|$)/, async (route) => {
    if (route.request().resourceType() !== "document") return route.continue();
    const response = await route.fetch();
    const html = await response.text();
    const marker = '<div hidden id="S:';
    let at = -1;
    for (let i = 0; i <= keepChunks; i += 1) at = html.indexOf(marker, at + 1);
    await route.fulfill({ response, body: at > 0 ? html.slice(0, at) : html });
  });
}

test("loading: the list shows a skeleton, not an empty list or a flash of 'no customers'", async ({ page, context }) => {
  await signIn(page, world.ownerA);
  await serveCutOff(page, context, 1);
  await page.goto(`/customers?filter=all`);
  const skeleton = page.getByLabel("Loading customers", { exact: true });
  await expect(skeleton).toBeVisible();
  await expect(skeleton).toHaveAttribute("aria-busy", "true");
  await expect(page.locator("[data-customer-row]").filter(visible)).toHaveCount(0);
  await expect(page.getByText(/No customers/)).toHaveCount(0);
  await expect(page.getByText("Nobody needs you today.")).toHaveCount(0);
});

test("loading: the detail pane shows its own skeleton while the customer loads", async ({ page, context }, info) => {
  await signIn(page, world.ownerA);
  await serveCutOff(page, context, 2);
  await page.goto(`/customers?filter=all&c=${ids(info).needs}`);
  const skeleton = page.getByLabel("Loading customer", { exact: true });
  await expect(skeleton).toBeVisible();
  await expect(skeleton).toHaveAttribute("aria-busy", "true");
  await expect(details(page)).toBeVisible();
  await expect(details(page).getByText("This customer could not be found.")).toHaveCount(0);
  await expect(details(page).getByRole("heading", { level: 2 })).toHaveCount(0);
});

test("error boundary: a page that cannot load says so, keeps the menu, and offers Try again", async ({ page }) => {
  // This business's saved time zone is one the app cannot read, so Customers throws while it renders.
  await signIn(page, world.ownerBrokenClock);
  await page.goto("/customers");
  const alert = page.getByRole("alert").filter({ hasText: "Something went wrong" });
  await expect(alert).toBeVisible();
  await expect(alert).toContainText("This page could not be loaded. Nothing was changed.");
  await expect(page.getByRole("link", { name: "Customers" }).first()).toBeVisible();
  await expectNoSeriousA11yViolations(page);
  await alert.getByRole("button", { name: "Try again" }).click();
  // It fails the same way again, and still says so rather than showing a blank page.
  await expect(alert).toBeVisible();
});
