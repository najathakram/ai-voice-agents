import { expect, test, type BrowserContext, type Page } from "@playwright/test";
import { expectNoSeriousA11yViolations, hydrated, memberClient, resetCustomers, signIn } from "./helpers";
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
const openJobs = (page: Page) => details(page).getByRole("group", { name: "Open jobs" });
const MERGE_ORDER = "This customer was merged again later. Undo the later merge first.";
const NOT_FOUND = "Someone else changed this. Reload the page to see the latest.";
const FORBIDDEN = "You do not have permission to do that.";

async function openCustomer(page: Page, id: string, name?: string) {
  await page.goto(`/customers?filter=all&c=${id}`);
  await expect(details(page)).toBeVisible();
  if (name) await expect(details(page).getByRole("heading", { level: 2, name })).toBeVisible();
}

async function dismissToast(page: Page) {
  // One click can land on a toast that is still mounting (mobile CI: "status" stayed not empty for the whole timeout, Q102),
  // so the click and the empty check are retried together until the toast is really gone. No fixed waits.
  await expect(async () => {
    const button = toast(page).getByRole("button", { name: "Dismiss" });
    if ((await button.count()) > 0) await button.click({ timeout: 2_000 });
    await expect(toast(page)).toBeEmpty({ timeout: 2_000 });
  }).toPass({ timeout: 15_000 });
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
  // A row that needs you says why, in its own words, instead of repeating the chip's name.
  await expect(needs).not.toContainText("Needs you today");
  await expect(needs).toContainText("Call back about the roof");
  await expect(needs).toContainText(/Overdue since /);
  expect(((await needs.innerText()).match(/Overdue since/g) ?? []).length).toBe(1);
  await expect(row(page, c.dupA)).toContainText("No next step yet");
  await expect(row(page, c.dupA)).not.toContainText("Needs you today");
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
  await expect(page.getByText(`1 customer matching "${f.names.calm.toLowerCase()}"`).filter(visible)).toBeVisible();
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
  await expect(page.getByText(`1 customer matching "${digits.slice(0, 3)} ${digits.slice(3)}"`).filter(visible)).toBeVisible();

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
  await expect(details(page).getByRole("button", { name: /^Done/ })).toHaveCount(0);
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
  await expect(dialog.getByText(`${f.names.needs} already has that number. Merge them instead.`)).toBeVisible();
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

  // This customer already has an open job, so New job asks first.
  await details(page).getByRole("button", { name: "New job" }).click();
  await page.getByRole("dialog").getByRole("button", { name: "Start another job" }).click();
  await expect(toast(page)).toContainText("New job added.");
  await expect(openJobs(page).getByRole("button")).toHaveCount(2);
  await undo(page);
  await expect(openJobs(page)).toHaveCount(0);

  // Same again, but the job gets a next step from someone else before Undo: it is kept, and the toast says so.
  await details(page).getByRole("button", { name: "New job" }).click();
  await page.getByRole("dialog").getByRole("button", { name: "Start another job" }).click();
  await expect(toast(page)).toContainText("New job added.");
  const { data: newest, error } = await db.from("leads").select("id").eq("contact_id", c.needs).order("created_at", { ascending: false }).limit(1).single();
  if (error) throw error;
  const changed = await db.from("leads").update({ next_step: "Walk the roof", next_step_due: tenantDay(4) }).eq("id", newest.id);
  if (changed.error) throw changed.error;
  await toast(page).getByRole("button", { name: "Undo" }).click();
  await expect(toast(page)).toContainText("That job has changed, so it was kept.");
  await expect(toast(page).getByRole("button", { name: "Undo" })).toHaveCount(0);
  await page.reload();
  await expect(openJobs(page).getByRole("button")).toHaveCount(2);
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
  // The consequence is said once, in one sentence.
  await expect(dialog.getByText(`Their calls, jobs and notes move to ${f.names.dupA}.`)).toBeVisible();
  await expect(dialog.getByText(/move to/)).toHaveCount(1);
  await dialog.getByRole("button", { name: "Merge customers" }).click();
  await expect(dialog).toHaveCount(0);
  await expect(toast(page)).toContainText("Merged. You can undo this.");
  await expect(history(page)).toContainText(`Merged with ${f.names.dupB}`);
  // Both customers' jobs are open, so the job card now offers a switcher.
  await expect(openJobs(page).getByRole("button")).toHaveCount(2);

  await undo(page);
  await expect(openJobs(page)).toHaveCount(0);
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

// The screen refreshes itself, so a teammate's merge arrives while someone is typing. A server redirect() closed the dialog.
test("Q118: a customer merged away elsewhere does not close an open dialog", async ({ page }, info) => {
  const c = ids(info);
  await signIn(page, world.ownerA);
  await openCustomer(page, c.dupB);
  const add = page.getByRole("button", { name: "Add customer" });
  await hydrated(page, add);
  await add.click();
  const name = page.getByRole("dialog").getByLabel("Name");
  await name.fill("Half typed");
  const owner = await memberClient(world.ownerA);
  const merged = await owner.rpc("contact_merge", { p_tenant_id: world.alpha.tenantId, p_from_id: c.dupB, p_into_id: c.dupA });
  expect(merged.error).toBeNull();
  // The same refresh as the 60 second one.
  await page.evaluate(() => document.dispatchEvent(new Event("visibilitychange")));
  await expect(page).toHaveURL(new RegExp(`c=${c.dupA}`));
  await expect(name).toHaveValue("Half typed");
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
  await expect(dialog.getByText(`${f.names.needs} already has that number. Ask an owner or manager to merge them.`)).toBeVisible();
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
  // The call page is headed by the customer's name; the link beside it opens the record.
  await expect(page.getByRole("heading", { level: 1, name: "Lena Linked" })).toBeVisible();
  const link = page.getByRole("link", { name: "Open customer" }).filter(visible);
  await expect(link).toHaveAttribute("href", `/customers?c=${world.linkedContactId}`);
  await link.click();
  await expect(page).toHaveURL(new RegExp(`c=${world.linkedContactId}`));
  await expect(details(page).getByRole("heading", { level: 2, name: "Lena Linked" })).toBeVisible();
  const callLink = history(page).getByRole("link", { name: /^Call on / });
  await expect(callLink).toHaveAttribute("href", `/calls/${world.linkedCallId}`);
  await callLink.click();
  await expect(page).toHaveURL(new RegExp(`/calls/${world.linkedCallId}`));
  await expect(page.getByRole("link", { name: "Open customer" }).filter(visible)).toBeVisible();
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

/**
 * Watches the frames after a click: for each frame, the opacity and transform of the first rows and of the detail
 * pane. It keeps going until `ready` is true on the page (the new screen has arrived: an element, with some text in
 * it, and the address naming the customer), then for `frames` more frames, so a slow navigation cannot hide the
 * animation. Read from computed style, so it sees what the person sees.
 */
type Style = { o: string; t: string };
type Frame = { rows: Style[]; pane: Style | null };
type Ready = { selector: string; text?: string; urlIncludes?: string };
async function sampleFrames(page: Page, trigger: () => Promise<void>, ready: Ready, frames = 40): Promise<Frame[]> {
  await page.evaluate(
    ({ n, ready: until }) => {
      const w = window as unknown as { __frames: Frame[]; __done: boolean };
      w.__frames = [];
      w.__done = false;
      let after = 0;
      const read = (el: Element): Style => {
        const cs = getComputedStyle(el);
        return { o: cs.opacity, t: cs.transform };
      };
      const tick = () => {
        const rows = [...document.querySelectorAll("[data-customer-row]")].slice(0, 6).map(read);
        const pane = document.querySelector('[aria-label="Customer details"]');
        w.__frames.push({ rows, pane: pane ? read(pane) : null });
        const el = document.querySelector(until.selector);
        if (el && (!until.text || (el.textContent ?? "").includes(until.text)) && (!until.urlIncludes || location.href.includes(until.urlIncludes))) after += 1;
        if (after < n) requestAnimationFrame(tick);
        else w.__done = true;
      };
      requestAnimationFrame(tick);
    },
    { n: frames, ready },
  );
  await trigger();
  await page.waitForFunction(() => (window as unknown as { __done: boolean }).__done);
  return page.evaluate(() => (window as unknown as { __frames: Frame[] }).__frames);
}

const atRest = (v: Style) => v.o === "1" && (v.t === "none" || v.t === "matrix(1, 0, 0, 1, 0, 0)");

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
  if (info.project.name === "desktop") {
    // A desktop opens the first customer by itself and pins it in the URL, so the address cannot be asked to have no c=.
    await expect(chip(page, /^Needs you today/)).toHaveAttribute("aria-current", "page");
  } else {
    await expect(page).not.toHaveURL(/c=/);
  }
});

test("motion: with reduced motion the rows and the detail pane are at rest on every frame; without it they animate", async ({ page }, info) => {
  const c = ids(info);
  const names = facts(info).names;
  // A desktop opens a customer by itself; the one to pick next is whichever of two is not open yet.
  const anotherCustomer = async () => {
    if (info.project.name === "desktop") await expect(page).toHaveURL(/c=/);
    const open = new URL(page.url()).searchParams.get("c");
    return open === c.calm ? { id: c.needs, name: names.needs } : { id: c.calm, name: names.calm };
  };
  await signIn(page, world.ownerA);

  // Without reduced motion: changing the chip makes the rows rise, so some frame shows a row part way (the proof that
  // the animation exists, and that the check below can fail). Selecting a customer fades the detail pane the same way.
  await page.goto("/customers");
  await expect(row(page, c.needs)).toBeVisible();
  const risen = await sampleFrames(page, () => chip(page, /^All$/).click(), { selector: `[data-customer-row="${c.calm}"]` });
  const rowsMidway = risen.some((f) => f.rows.some((r) => !atRest(r)));
  expect(rowsMidway, "rows rise when the chip changes").toBe(true);
  await expect(row(page, c.calm)).toBeVisible();
  const first = await anotherCustomer();
  const selected = await sampleFrames(
    page,
    () => page.locator(`#customer-link-${first.id}`).filter(visible).click(),
    { selector: '[aria-label="Customer details"] h2', text: first.name, urlIncludes: `c=${first.id}` },
  );
  if (info.project.name === "desktop") {
    // On a phone the pane appears with the page, not as a change of customer.
    const paneMidway = selected.some((f) => f.pane !== null && !atRest(f.pane));
    expect(paneMidway, "the detail pane fades in when another customer is picked").toBe(true);
  }

  // With reduced motion: the same two changes, and no frame is ever part way.
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.goto("/customers");
  await expect(row(page, c.needs)).toBeVisible();
  const calmRows = await sampleFrames(page, () => chip(page, /^All$/).click(), { selector: `[data-customer-row="${c.calm}"]` });
  expect(calmRows.flatMap((f) => f.rows).every(atRest), "rows never move with reduced motion").toBe(true);
  await expect(row(page, c.calm)).toBeVisible();
  const second = await anotherCustomer();
  const calmPane = await sampleFrames(
    page,
    () => page.locator(`#customer-link-${second.id}`).filter(visible).click(),
    { selector: '[aria-label="Customer details"] h2', text: second.name, urlIncludes: `c=${second.id}` },
  );
  expect(calmPane.every((f) => f.pane === null || atRest(f.pane)), "the pane never moves with reduced motion").toBe(true);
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
  await expect(edit.getByText(`${f.names.needs} already has that number.`)).toBeVisible();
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

// ------------------------------------------------------------------------------------------------ S1 fix round 2

/** An open job older than the customer's seeded one, whose next step is already late. Returns its id. */
async function addOverdueOlderJob(contactId: string, scope: string | null = null): Promise<string> {
  const { data, error } = await serviceClient()
    .from("leads")
    .insert({
      tenant_id: world.alpha.tenantId,
      contact_id: contactId,
      stage: "quoted",
      scope,
      next_step: "Chase the quote",
      next_step_due: tenantDay(-3),
      created_at: new Date(Date.now() - 5 * 86_400_000).toISOString(),
    })
    .select("id")
    .single();
  if (error) throw error;
  return data.id as string;
}

const jobCount = async (contactId: string) =>
  (await serviceClient().from("leads").select("id", { count: "exact", head: true }).eq("contact_id", contactId)).count ?? 0;

/** Opens another customer from wherever the person is (on a phone that means going back to the list first). */
async function goToCustomer(page: Page, id: string) {
  const back = page.getByRole("link", { name: "Back to customers" });
  if (await back.isVisible()) await back.click();
  await page.locator(`#customer-link-${id}`).filter(visible).click();
  await expect(page).toHaveURL(new RegExp(`c=${id}`));
}

test("more than one open job: the one that needs you is shown, the switcher changes it, and every action applies to it", async ({ page }, info) => {
  const c = ids(info);
  const f = facts(info);
  const olderId = await addOverdueOlderJob(c.calm);
  const { data: newer } = await serviceClient().from("leads").select("id").eq("contact_id", c.calm).neq("id", olderId).single();
  const newerId = newer!.id as string;
  await signIn(page, world.ownerA);

  // The older job is overdue, so it is the current job, and the customer counts as needing you.
  await page.goto("/customers");
  await expect(row(page, c.calm)).toBeVisible();
  await expect(row(page, c.calm)).toContainText("Overdue since");
  await expect(row(page, c.calm)).toContainText("Quoted");
  await openCustomer(page, c.calm, f.names.calm);
  await expect(stageButton(page, "Quoted")).toHaveAttribute("aria-current", "step");
  const switcher = openJobs(page);
  await expect(switcher.getByRole("button")).toHaveCount(2);
  // A job with no work text is named by when it started; the other by its work.
  const shown = switcher.getByRole("button", { name: /^Job started / });
  const other = switcher.getByRole("button", { name: "Replace two gutters" });
  await expect(shown).toHaveAttribute("aria-pressed", "true");
  await expect(other).toHaveAttribute("aria-pressed", "false");
  await expect(details(page).getByText(/^Older jobs/)).toHaveCount(0);

  // Switch: the URL names the job, the card follows, the pressed button moves.
  await other.click();
  await expect(page).toHaveURL(new RegExp(`j=${newerId}`));
  await expect(stageButton(page, "Contacted")).toHaveAttribute("aria-current", "step");
  await expect(other).toHaveAttribute("aria-pressed", "true");
  await expect(shown).toHaveAttribute("aria-pressed", "false");

  // Every action applies to the shown job only.
  await details(page).getByRole("button", { name: /^Done/ }).click();
  await expect(toast(page)).toContainText("Next step done.");
  await dismissToast(page);
  const after = await serviceClient().from("leads").select("id, next_step").in("id", [olderId, newerId]);
  expect(Object.fromEntries(after.data!.map((r) => [r.id, r.next_step]))).toEqual({ [olderId]: "Chase the quote", [newerId]: null });

  // The choice survives a reload.
  await page.reload();
  await expect(stageButton(page, "Contacted")).toHaveAttribute("aria-current", "step");
  await expect(page).toHaveURL(new RegExp(`j=${newerId}`));

  // Closing the shown job moves the card to the other open job and says so.
  await stageButton(page, "Won").click();
  await expect(toast(page)).toContainText("Marked won. Showing the other open job.");
  await expect(stageButton(page, "Quoted")).toHaveAttribute("aria-current", "step");
  await expect(openJobs(page)).toHaveCount(0);
  // Older jobs lists closed jobs only.
  await expect(details(page).getByText("Older jobs (1)")).toBeVisible();
  await undo(page);
  await expect(openJobs(page).getByRole("button")).toHaveCount(2);

  // Lost says the same.
  await page.goto(`/customers?filter=all&c=${c.calm}&j=${newerId}`);
  await details(page).getByRole("button", { name: "Mark lost" }).click();
  await expect(toast(page)).toContainText("Marked lost. Showing the other open job.");
});

test("New job asks first when a job is open, and not when none is; a double click makes one job", async ({ page }, info) => {
  const c = ids(info);
  const f = facts(info);
  await signIn(page, world.ownerA);
  await openCustomer(page, c.calm, f.names.calm);
  expect(await jobCount(c.calm)).toBe(1);

  await details(page).getByRole("button", { name: "New job" }).click();
  const dialog = page.getByRole("dialog", { name: `${f.names.calm} already has an open job` });
  await expect(dialog).toBeVisible();
  await expect(dialog.getByText("Start another job as well? You can switch between open jobs on this page.")).toBeVisible();
  await expectNoSeriousA11yViolations(page);
  await dialog.getByRole("button", { name: "Cancel" }).click();
  await expect(dialog).toHaveCount(0);
  // Focus goes back to the button that opened it, not to the page body (L-018).
  await expect.poll(() => page.evaluate(() => document.activeElement?.id)).toBe("customer-new-job");
  expect(await jobCount(c.calm)).toBe(1);

  await details(page).getByRole("button", { name: "New job" }).click();
  await dialog.getByRole("button", { name: "Start another job" }).dblclick();
  await expect(toast(page)).toContainText("New job added.");
  await expect(openJobs(page).getByRole("button")).toHaveCount(2);
  await page.waitForLoadState("networkidle");
  expect(await jobCount(c.calm), "a double click on Start another job adds one job").toBe(2);
  await dismissToast(page);

  // With no open job there is nothing to ask: close both, then New job adds straight away. A double click adds one.
  const db = serviceClient();
  const closed = await db.from("leads").update({ stage: "lost" }).eq("contact_id", c.calm);
  expect(closed.error).toBeNull();
  await page.reload();
  await expect(openJobs(page)).toHaveCount(0);
  await details(page).getByRole("button", { name: "New job" }).dblclick();
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await expect(toast(page)).toContainText("New job added.");
  await page.waitForLoadState("networkidle");
  expect(await jobCount(c.calm), "a double click on New job adds one job").toBe(3);
});

test("a double click on a stage button changes the stage once", async ({ page }, info) => {
  const c = ids(info);
  await signIn(page, world.ownerA);
  await openCustomer(page, c.needs);
  await stageButton(page, "Contacted").dblclick();
  await expect(toast(page)).toContainText("Moved to Contacted.");
  await page.waitForLoadState("networkidle");
  await expect(history(page).getByText("Stage changed from New to Contacted")).toHaveCount(1);
  const { count } = await serviceClient().from("contact_events").select("id", { count: "exact", head: true }).eq("contact_id", c.needs).eq("kind", "stage_changed");
  expect(count).toBe(1);
});

test("the open customer stays open after an action takes it off the list (desktop); a phone does not open one by itself", async ({ page }, info) => {
  const c = ids(info);
  const f = facts(info);
  // Put the "new, no next step" customer on top of the list: it is the one the page opens by itself.
  const top = await serviceClient().from("contacts").update({ last_activity_at: new Date(Date.now() + 3_600_000).toISOString() }).eq("id", c.dupA);
  expect(top.error).toBeNull();
  await signIn(page, world.ownerA);
  await page.goto("/customers");
  await expect(row(page, c.dupA)).toBeVisible();

  if (info.project.name !== "desktop") {
    await page.waitForLoadState("networkidle");
    await expect(page).not.toHaveURL(/c=/);
    await expect(details(page)).toHaveCount(0);
    return;
  }

  // It is pinned in the URL at once.
  await expect(page).toHaveURL(new RegExp(`c=${c.dupA}`));
  await expect(details(page).getByRole("heading", { level: 2, name: f.names.dupA })).toBeVisible();

  // Contacted with no next step does not need you, so the row leaves the chip. The same customer stays open.
  await stageButton(page, "Contacted").click();
  await expect(toast(page)).toContainText("Moved to Contacted.");
  await expect(row(page, c.dupA)).toHaveCount(0);
  await expect(details(page).getByRole("heading", { level: 2, name: f.names.dupA })).toBeVisible();
  await expect(stageButton(page, "Contacted")).toHaveAttribute("aria-current", "step");
  await expect(page).toHaveURL(new RegExp(`c=${c.dupA}`));
  await undo(page);
  await expect(details(page).getByRole("heading", { level: 2, name: f.names.dupA })).toBeVisible();
  await expect(stageButton(page, "New")).toHaveAttribute("aria-current", "step");

  // Pinning replaced the address, it did not add one: Back leaves Customers instead of landing on the unpinned page.
  await page.goBack();
  await expect(page).not.toHaveURL(/\/customers/);
});

test("typed text is not wiped when the saved next step changes underneath it", async ({ page }, info) => {
  const c = ids(info);
  await signIn(page, world.ownerA);
  await openCustomer(page, c.needs);
  const step = details(page).getByLabel("Change the next step");
  const due = details(page).getByLabel("Due date");
  await expect(step).toHaveValue("Call back about the roof");

  // Typed over the old step, then Done pressed on the old one: what was typed stays.
  await step.fill("Send a photo of the roof");
  await due.fill(tenantDay(6));
  await details(page).getByRole("button", { name: /^Done/ }).click();
  await expect(toast(page)).toContainText("Next step done.");
  await expect(details(page).getByRole("button", { name: /^Done/ })).toHaveCount(0);
  await expect(details(page).getByLabel("Set the next step")).toHaveValue("Send a photo of the roof");
  await expect(details(page).getByLabel("Due date")).toHaveValue(tenantDay(6));
  await details(page).getByRole("button", { name: "Save next step" }).click();
  await expect(toast(page)).toContainText("Next step saved.");
  await dismissToast(page);

  // An untouched box still follows the saved step: Undo of a later change puts the saved words back in it.
  await details(page).getByRole("button", { name: /^Done/ }).click();
  await expect(toast(page)).toContainText("Next step done.");
  await expect(details(page).getByLabel("Set the next step")).toHaveValue("");
  await undo(page);
  await expect(details(page).getByLabel("Change the next step")).toHaveValue("Send a photo of the roof");
});

test("edit details, then merge, then cancel the merge: the typed values are still there", async ({ page }, info) => {
  const c = ids(info);
  const f = facts(info);
  await signIn(page, world.ownerA);
  await openCustomer(page, c.calm, f.names.calm);
  await details(page).getByRole("button", { name: "Edit details" }).click();
  const edit = page.getByRole("dialog", { name: "Edit details" });
  await edit.getByLabel("Name", { exact: true }).fill("Typed Name");
  await edit.getByLabel("Email", { exact: true }).fill("typed@example.test");
  await edit.getByLabel("Phone", { exact: true }).fill(f.phones.dupA);
  await edit.getByRole("button", { name: "Save" }).click();
  await edit.getByRole("button", { name: "Merge with another customer" }).click();
  const merge = page.getByRole("dialog", { name: "Merge with another customer" });
  await expect(merge).toBeVisible();
  await expect(edit).toHaveCount(0);
  await merge.getByRole("button", { name: "Cancel" }).click();
  await expect(merge).toHaveCount(0);

  // The edit dialog is back, with what was typed, and nothing was saved.
  await expect(edit).toBeVisible();
  await expect(edit.getByLabel("Name", { exact: true })).toHaveValue("Typed Name");
  await expect(edit.getByLabel("Email", { exact: true })).toHaveValue("typed@example.test");
  await expect(edit.getByLabel("Phone", { exact: true })).toHaveValue(f.phones.dupA);
  const saved = await serviceClient().from("contacts").select("name, email").eq("id", c.calm).single();
  expect(saved.data?.name).toBe(f.names.calm);
  await page.keyboard.press("Escape");
  await expect(edit).toHaveCount(0);
  // Opening it afresh starts from what is saved, not from the draft.
  await details(page).getByRole("button", { name: "Edit details" }).click();
  await expect(edit.getByLabel("Name", { exact: true })).toHaveValue(f.names.calm);
});

test("a toast names its customer once another customer is open, and a failed Undo drops its button", async ({ page }, info) => {
  const c = ids(info);
  const f = facts(info);
  await signIn(page, world.ownerA);

  // Done on one customer, then open another while the toast is up.
  await page.goto("/customers?filter=all");
  await page.locator(`#customer-link-${c.needs}`).filter(visible).click();
  await expect(details(page).getByRole("heading", { level: 2, name: f.names.needs })).toBeVisible();
  await details(page).getByRole("button", { name: /^Done/ }).click();
  await expect(toast(page)).toContainText("Next step done.");
  await goToCustomer(page, c.calm);
  await expect(details(page).getByRole("heading", { level: 2, name: f.names.calm })).toBeVisible();
  await expect(toast(page)).toContainText(`Marked done for ${f.names.needs}.`);
  await toast(page).getByRole("button", { name: "Undo" }).click();
  await expect(toast(page)).toContainText(`Undone for ${f.names.needs}.`);
  const back = await serviceClient().from("leads").select("next_step").eq("contact_id", c.needs).single();
  expect(back.data?.next_step).toBe("Call back about the roof");
  await dismissToast(page);

  // The same toast does not name them while their own page is open.
  await goToCustomer(page, c.needs);
  await details(page).getByRole("button", { name: /^Done/ }).click();
  await expect(toast(page)).toHaveText(/^Next step done\./);
  await dismissToast(page);

  // An Undo that cannot work (the note is gone) says why and drops the button.
  await details(page).getByLabel("Add a note").fill(`A note that will vanish ${projectOf(info)}`);
  await details(page).getByRole("button", { name: "Save", exact: true }).click();
  await expect(toast(page)).toContainText("Note saved.");
  const removed = await serviceClient().from("contact_events").delete().eq("contact_id", c.needs).eq("kind", "note");
  expect(removed.error).toBeNull();
  await toast(page).getByRole("button", { name: "Undo" }).click();
  await expect(toast(page)).toContainText(NOT_FOUND);
  await expect(toast(page).getByRole("button", { name: "Undo" })).toHaveCount(0);
});

test("staff are told they may not change someone else's note, in the person's own words", async ({ page }, info) => {
  const c = ids(info);
  const db = serviceClient();
  await signIn(page, world.staffA);
  await openCustomer(page, c.calm);
  const text = `Staff note ${projectOf(info)}`;
  await details(page).getByLabel("Add a note").fill(text);
  await details(page).getByRole("button", { name: "Save", exact: true }).click();
  await expect(toast(page)).toContainText("Note saved.");
  await dismissToast(page);

  // The page still offers Edit, but the note is now someone else's (a stale screen). The screen must show Edit
  // for the note before the hand-over: on a busy machine the refresh after Save can land after it.
  const item = history(page).getByRole("listitem").filter({ hasText: text });
  await expect(item.getByRole("button", { name: /^Edit note from/ })).toBeVisible();
  const handed = await db.from("contact_events").update({ actor_user_id: null }).eq("contact_id", c.calm).eq("kind", "note");
  expect(handed.error).toBeNull();
  await item.getByRole("button", { name: /^Edit note from/ }).click();
  // While a note is being edited its text is in the box, so find the open form by its label, not by the note text.
  const editing = history(page).getByRole("listitem").filter({ has: page.getByLabel("Edit note") });
  await editing.getByLabel("Edit note").fill("Changed anyway");
  await editing.getByRole("button", { name: "Save", exact: true }).click();
  await expect(editing.getByRole("alert")).toHaveText(FORBIDDEN);
  await editing.getByRole("button", { name: "Cancel" }).click();
  await item.getByRole("button", { name: /^Delete note from/ }).click();
  await expect(toast(page)).toContainText(FORBIDDEN);
  const still = await db.from("contact_events").select("body, deleted_at").eq("contact_id", c.calm).eq("kind", "note").single();
  expect(still.data).toEqual({ body: text, deleted_at: null });
});

test("requests that fail: next step, job details, customer details and merge keep what was typed and say so", async ({ page }, info) => {
  const c = ids(info);
  const f = facts(info);
  await signIn(page, world.ownerA);
  await openCustomer(page, c.dupA, f.names.dupA);
  const blocked = (url: URL) => url.pathname === "/customers";
  await page.route(blocked, (route) => (route.request().method() === "POST" ? route.abort() : route.continue()));

  await details(page).getByLabel("Set the next step").fill("Typed and not saved");
  await details(page).getByRole("button", { name: "Save next step" }).click();
  await expect(details(page).getByRole("alert").filter({ hasText: "That did not save. Try again." })).toBeVisible();
  await expect(details(page).getByLabel("Set the next step")).toHaveValue("Typed and not saved");

  await details(page).getByRole("button", { name: /^Edit what they want/ }).click();
  const jobForm = details(page).locator("form").filter({ has: page.getByLabel("Work", { exact: true }) });
  await jobForm.getByLabel("Work", { exact: true }).fill("Typed work");
  await jobForm.getByRole("button", { name: "Save", exact: true }).click();
  await expect(jobForm.getByRole("alert").filter({ hasText: "That did not save. Try again." })).toBeVisible();
  await expect(jobForm.getByLabel("Work", { exact: true })).toHaveValue("Typed work");
  await jobForm.getByRole("button", { name: "Cancel" }).click();

  await details(page).getByRole("button", { name: "Edit details" }).click();
  const edit = page.getByRole("dialog", { name: "Edit details" });
  await edit.getByLabel("Name", { exact: true }).fill("Typed customer name");
  await edit.getByRole("button", { name: "Save" }).click();
  await expect(edit.getByRole("alert").filter({ hasText: "That did not save. Try again." })).toBeVisible();
  await expect(edit.getByLabel("Name", { exact: true })).toHaveValue("Typed customer name");
  await page.keyboard.press("Escape");

  // The search itself is a request too, so find and pick the duplicate while the connection is up, then lose it.
  await page.unroute(blocked);
  await details(page).getByRole("button", { name: "Merge with another customer" }).click();
  const merge = page.getByRole("dialog", { name: "Merge with another customer" });
  await merge.getByLabel("Name or number").fill(f.names.dupB);
  await merge.getByRole("button", { name: new RegExp(f.names.dupB) }).click();
  await page.route(blocked, (route) => (route.request().method() === "POST" ? route.abort() : route.continue()));
  await merge.getByRole("button", { name: "Merge customers" }).click();
  await expect(merge.getByRole("alert")).toHaveText("That did not save. Try again.");
  await expect(merge).toBeVisible();
  const none = await serviceClient().from("contacts").select("merged_into_id").eq("id", c.dupB).single();
  expect(none.data?.merged_into_id).toBeNull();

  // Back online, the same dialog finishes the merge.
  await page.unroute(blocked);
  await merge.getByRole("button", { name: "Merge customers" }).click();
  await expect(toast(page)).toContainText("Merged. You can undo this.");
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

// Q96 F07: on a phone the detail opens with the next-step form (Set the next step, Due date, Save) above the tab bar, not under it.
test("Q96 F07: at phone width the next step, due date and Save show on open, above the tab bar", async ({ page }, info) => {
  test.skip(info.project.name !== "mobile", "the tab bar is the phone layout"); // tamper-ok: desktop has no bar
  const c = ids(info);
  await signIn(page, world.ownerA);
  await openCustomer(page, c.needs);
  const bar = (await page.getByRole("navigation", { name: "Primary" }).boundingBox())!;
  for (const target of [page.getByLabel(/^(Set|Change) the next step$/), page.getByLabel("Due date"), details(page).getByRole("button", { name: "Save next step" })]) {
    await expect(target).toBeVisible();
    // The scroll runs after the screen hydrates, so wait for it.
    await expect
      .poll(async () => {
        const box = await target.boundingBox();
        return box !== null && box.y >= 0 && box.y + box.height <= bar.y + 1;
      })
      .toBe(true);
  }
});
