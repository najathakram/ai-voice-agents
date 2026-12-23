import { randomUUID } from "node:crypto";
import { mkdirSync } from "node:fs";
import { expect, test, type Browser, type BrowserContext, type Locator, type Page } from "@playwright/test";
import { expectNoSeriousA11yViolations, memberClient, signInWithForm } from "./helpers";
import { createMemberSessionCreds, serviceClient, tenantDay } from "./world";

/**
 * S6 B6: /settings/scheduling (people who do visits, visit types, opening hours, closed days).
 * Each Playwright project owns its own business A (owner, manager, staff) and a second business B with an owner and its
 * own rows, so the cross-tenant case reads real rows (L-006, L-026). Sign-in happens once per person per project (L-021).
 * Every test starts from an empty scheduling setup in A (reset) and seeds only what it needs.
 */
type Role = "owner" | "manager" | "staff";
type Cookies = Parameters<BrowserContext["addCookies"]>[0];
type Creds = { email: string; password: string; userId: string };

const world = {
  suffix: "",
  tenantId: "",
  otherTenantId: "",
  cookies: { owner: [], manager: [], staff: [] } as Record<Role, Cookies>,
  ids: { owner: "", manager: "", staff: "" } as Record<Role, string>,
  staffCreds: null as Creds | null,
  otherOwner: null as Creds | null,
  otherOwnerCookies: [] as Cookies,
  other: { person: "", type: "", closedDay: "" },
};

const STANDARD = "Standard hours: Monday to Friday, 8 am to 5 pm";
const CAPTURE = process.env.CAPTURE_EVIDENCE === "1";
const OUT = "factory/evidence/screenshots/C02-appointments";
const WIDTHS = [360, 390, 430, 768, 1024, 1280, 1440] as const;

function db() {
  if (!process.env.NEXT_PUBLIC_SUPABASE_URL) process.loadEnvFile(".env.local");
  return serviceClient();
}

function must(r: { error: { message: string } | null }, what: string) {
  if (r.error) throw new Error(`${what}: ${r.error.message}`);
}

async function signedInCookies(browser: Browser, baseURL: string | undefined, creds: Creds): Promise<Cookies> {
  const context = await browser.newContext({ baseURL });
  const page = await context.newPage();
  await signInWithForm(page, creds);
  const cookies = (await context.storageState()).cookies;
  await context.close();
  return cookies;
}

test.beforeAll(async ({ browser }) => {
  const info = test.info();
  world.suffix = randomUUID().slice(0, 8);
  const client = db();
  const baseURL = info.project.use.baseURL;
  const make = async (label: string) => {
    const r = await client
      .from("tenants")
      .insert({ slug: `${label}-${info.project.name}-${world.suffix}`, name: `Scheduling ${label} ${info.project.name} ${world.suffix}`, status: "active", timezone: "America/New_York" })
      .select("id")
      .single();
    if (r.error) throw new Error(`could not seed the business: ${r.error.message}`);
    return r.data.id as string;
  };
  world.tenantId = await make("a");
  world.otherTenantId = await make("b");
  for (const role of ["owner", "manager", "staff"] as const) {
    const creds = await createMemberSessionCreds(client, world.tenantId, role, `${role} ${world.suffix}`);
    world.ids[role] = creds.userId;
    if (role === "staff") world.staffCreds = creds;
    world.cookies[role] = await signedInCookies(browser, baseURL, creds);
  }
  world.otherOwner = await createMemberSessionCreds(client, world.otherTenantId, "owner", `other owner ${world.suffix}`);
  world.otherOwnerCookies = await signedInCookies(browser, baseURL, world.otherOwner);

  // Business B has its own people, visit type, hours and closed day. Business A must never see them.
  world.other = { person: `Zed Other ${world.suffix}`, type: `Other estimate ${world.suffix}`, closedDay: tenantDay(40) };
  must(await client.from("staff").insert({ tenant_id: world.otherTenantId, name: world.other.person, color: "violet" }), "seed B person");
  must(
    await client.from("appointment_types").insert({ tenant_id: world.otherTenantId, name: world.other.type, duration_minutes: 45 }),
    "seed B type",
  );
  must(await client.from("business_hours").insert({ tenant_id: world.otherTenantId, weekday: 2, opens: "06:00", closes: "13:00" }), "seed B hours");
  must(await client.from("closed_dates").insert({ tenant_id: world.otherTenantId, day: world.other.closedDay, reason: "B holiday" }), "seed B closed day");
});

/** Business A back to "nothing set up": the children first, because visits point at people and types. */
async function reset() {
  const c = db();
  for (const table of ["appointments", "staff_appointment_types", "staff", "appointment_types", "business_hours", "closed_dates"]) {
    must(await c.from(table).delete().eq("tenant_id", world.tenantId), `reset ${table}`);
  }
}

async function seedPerson(name: string, extra: Record<string, unknown> = {}): Promise<string> {
  const r = await db().from("staff").insert({ tenant_id: world.tenantId, name, color: "blue", ...extra }).select("id").single();
  if (r.error) throw new Error(`seed person: ${r.error.message}`);
  return r.data.id as string;
}

async function seedType(name: string, extra: Record<string, unknown> = {}): Promise<string> {
  const r = await db().from("appointment_types").insert({ tenant_id: world.tenantId, name, duration_minutes: 60, ...extra }).select("id").single();
  if (r.error) throw new Error(`seed type: ${r.error.message}`);
  return r.data.id as string;
}

async function seedStandardHours() {
  must(
    await db().from("business_hours").insert([1, 2, 3, 4, 5].map((weekday) => ({ tenant_id: world.tenantId, weekday, opens: "08:00", closes: "17:00" }))),
    "seed hours",
  );
}

async function staffRows(name?: string) {
  let q = db().from("staff").select("id, name, role_label, color, user_id, active").eq("tenant_id", world.tenantId);
  if (name) q = q.eq("name", name);
  const { data, error } = await q;
  if (error) throw new Error(error.message);
  return data ?? [];
}

async function typeRows(name: string) {
  const { data, error } = await db().from("appointment_types").select("*").eq("tenant_id", world.tenantId).eq("name", name);
  if (error) throw new Error(error.message);
  return data ?? [];
}

async function hoursRows() {
  const { data, error } = await db().from("business_hours").select("weekday, opens, closes").eq("tenant_id", world.tenantId).order("weekday");
  if (error) throw new Error(error.message);
  return data ?? [];
}

async function closedRows() {
  const { data, error } = await db().from("closed_dates").select("day, reason").eq("tenant_id", world.tenantId).order("day");
  if (error) throw new Error(error.message);
  return data ?? [];
}

async function open(page: Page, role: Role, path = "/settings/scheduling") {
  await page.context().addCookies(world.cookies[role]);
  await page.goto(path);
  // A value typed before React has attached is thrown away when it does (the form is controlled): wait for it.
  if (role !== "staff" && path === "/settings/scheduling") {
    await page.waitForFunction(() => {
      const form = document.querySelector('[data-testid="sched-hours"] form');
      return form !== null && Object.keys(form).some((k) => k.startsWith("__reactProps$"));
    });
  }
}

const dialog = (page: Page, name: string | RegExp) => page.getByRole("dialog", { name });
const row = (page: Page, testId: string, text: string) => page.getByTestId(testId).filter({ visible: true }).getByRole("listitem").filter({ hasText: text });
const label = (day: string) => {
  const [y, m, d] = day.split("-").map(Number);
  return new Intl.DateTimeFormat("en-US", { timeZone: "UTC", weekday: "short", month: "short", day: "numeric", year: "numeric" }).format(new Date(Date.UTC(y!, m! - 1, d)));
};

/** The 8 second toast stays while it is hovered or focused; tests read it right away. */
const toast = (page: Page, text: string | RegExp) => page.getByRole("status").getByText(text).filter({ visible: true });

test.describe("owner", () => {
  test.beforeEach(reset);

  test("shows the four sections with a plain empty state in each, and Settings lists Scheduling", async ({ page }) => {
    await open(page, "owner");
    await expect(page.getByRole("heading", { level: 1, name: "Scheduling" })).toBeVisible();
    for (const h of ["People who do visits", "Visit types", "Opening hours", "Closed days"]) await expect(page.getByRole("heading", { level: 2, name: h })).toBeVisible();
    await expect(page.getByTestId("sched-people-empty").filter({ visible: true })).toContainText("No one is set up to do visits yet.");
    await expect(page.getByTestId("sched-types-empty").filter({ visible: true })).toContainText("No visit types yet.");
    await expect(page.getByTestId("sched-hours-empty").filter({ visible: true })).toContainText("No opening hours are set");
    await expect(page.getByTestId("sched-closed-empty").filter({ visible: true })).toContainText("No closed days are coming up.");
    await expect(page.getByRole("navigation", { name: "Settings sections" }).getByRole("link", { name: "Scheduling" })).toHaveAttribute("aria-current", "page");
    await expectNoSeriousA11yViolations(page);
  });

  test("adds a person with a colour, a role label and visit types, edits them, and Undo puts the old values back", async ({ page }) => {
    const estimate = await seedType(`Free estimate ${world.suffix}`);
    await seedType(`Site visit ${world.suffix}`);
    const name = `Alice ${world.suffix}`;
    await open(page, "owner");

    await page.getByRole("button", { name: "Add a person" }).click();
    const add = dialog(page, "Add a person");
    await add.getByLabel("Name", { exact: true }).filter({ visible: true }).fill(name);
    await add.getByLabel("Role label (optional)").filter({ visible: true }).fill("Estimator");
    await add.getByText("Green", { exact: true }).filter({ visible: true }).click();
    await add.getByLabel(`Free estimate ${world.suffix}`).filter({ visible: true }).check();
    await add.getByRole("button", { name: "Add person" }).click();

    await expect(toast(page, `${name} was added.`)).toBeVisible();
    const saved = (await staffRows(name))[0];
    expect(saved).toMatchObject({ role_label: "Estimator", color: "green", active: true, user_id: null });
    const links = await db().from("staff_appointment_types").select("appointment_type_id").eq("staff_id", saved!.id);
    expect(links.data?.map((l) => l.appointment_type_id)).toEqual([estimate]);

    const card = row(page, "sched-people-list", name);
    await expect(card).toContainText("Estimator");
    await expect(card).toContainText(`Only does: Free estimate ${world.suffix}.`);
    await expect(card).toContainText("Not linked to a team member.");
    // S6 B8: the Google row. The browser suite runs with a synthetic Google configuration (playwright.config.ts), so a person
    // with no calendar says "Not connected yet" and the owner gets Connect next to Edit and Deactivate.
    await expect(card).toContainText("Not connected yet");
    await expect(card.getByRole("button")).toHaveCount(3);

    await card.getByRole("button", { name: `Edit ${name}` }).click();
    const edit = dialog(page, `Edit ${name}`);
    await edit.getByLabel("Name", { exact: true }).filter({ visible: true }).fill(`${name} Jr`);
    await edit.getByText("Amber", { exact: true }).filter({ visible: true }).click();
    await edit.getByLabel(`Site visit ${world.suffix}`).filter({ visible: true }).check();
    await edit.getByRole("button", { name: "Save changes" }).click();
    await expect(toast(page, `${name} Jr was saved.`)).toBeVisible();
    expect((await staffRows(`${name} Jr`))[0]).toMatchObject({ color: "amber" });

    await page.getByRole("button", { name: "Undo" }).click();
    await expect(toast(page, "Put back.")).toBeVisible();
    await expect.poll(async () => (await staffRows(name)).length).toBe(1);
    expect((await staffRows(name))[0]).toMatchObject({ color: "green", role_label: "Estimator" });
    const back = await db().from("staff_appointment_types").select("appointment_type_id").eq("staff_id", saved!.id);
    expect(back.data?.map((l) => l.appointment_type_id)).toEqual([estimate]);
  });

  test("an empty name is explained and nothing is saved", async ({ page }) => {
    await open(page, "owner");
    await page.getByRole("button", { name: "Add a person" }).click();
    const add = dialog(page, "Add a person");
    await add.getByRole("button", { name: "Add person" }).click();
    await expect(add.getByText("Enter a name.").filter({ visible: true })).toBeVisible();
    await expect(add.getByLabel("Name", { exact: true }).filter({ visible: true })).toBeFocused();
    expect(await staffRows()).toHaveLength(0);
  });

  test("a person can be linked to a team member, and that member cannot be linked to a second person", async ({ page }) => {
    const first = await seedPerson(`Linked ${world.suffix}`, { user_id: world.ids.staff });
    await seedPerson(`Second ${world.suffix}`);
    await open(page, "owner");
    await expect(row(page, "sched-people-list", `Linked ${world.suffix}`)).toContainText(`Linked to staff ${world.suffix}.`);

    await row(page, "sched-people-list", `Second ${world.suffix}`).getByRole("button", { name: /^Edit/ }).click();
    const edit = dialog(page, `Edit Second ${world.suffix}`);
    const taken = edit.getByRole("option", { name: new RegExp(`staff ${world.suffix}.*already linked`) });
    await expect(taken).toBeDisabled();
    await edit.getByLabel("Team member (optional)").filter({ visible: true }).selectOption(world.ids.manager);
    await edit.getByRole("button", { name: "Save changes" }).click();
    await expect(toast(page, `Second ${world.suffix} was saved.`)).toBeVisible();
    expect((await staffRows(`Second ${world.suffix}`))[0]?.user_id).toBe(world.ids.manager);
    expect((await staffRows(`Linked ${world.suffix}`))[0]?.id).toBe(first);
  });

  test("a person with visits coming up cannot be deactivated: the dialog says why in plain words and stays open", async ({ page }) => {
    const name = `Busy ${world.suffix}`;
    const staffId = await seedPerson(name);
    const typeId = await seedType(`Estimate ${world.suffix}`);
    const start = new Date(Date.now() + 3 * 86_400_000);
    const end = new Date(start.getTime() + 3_600_000);
    must(
      await db().from("appointments").insert({
        tenant_id: world.tenantId,
        staff_id: staffId,
        appointment_type_id: typeId,
        starts_at: start.toISOString(),
        ends_at: end.toISOString(),
        block_start: start.toISOString(),
        block_end: end.toISOString(),
        status: "confirmed",
        created_by_kind: "user",
      }),
      "seed visit",
    );
    await open(page, "owner");
    await row(page, "sched-people-list", name).getByRole("button", { name: `Deactivate ${name}` }).click();
    const confirm = dialog(page, `Deactivate ${name}?`);
    await expect(confirm).toContainText("You can reactivate them at any time");
    await confirm.getByRole("button", { name: "Deactivate", exact: true }).click();
    await expect(confirm.getByTestId("confirm-error").filter({ visible: true })).toHaveText(`${name} has visits coming up, so they cannot be deactivated yet. Move or cancel those visits first.`);
    await expect(confirm).toBeVisible();
    expect((await staffRows(name))[0]?.active).toBe(true);

    await confirm.getByRole("button", { name: "Keep active" }).click();
    await expect(confirm).toBeHidden();
    await expect(row(page, "sched-people-list", name).getByRole("button", { name: `Deactivate ${name}` })).toBeFocused();
  });

  test("deactivating asks first, shows Inactive, can be undone, and Reactivate works", async ({ page }) => {
    const name = `Quiet ${world.suffix}`;
    await seedPerson(name);
    await open(page, "owner");
    await row(page, "sched-people-list", name).getByRole("button", { name: `Deactivate ${name}` }).click();
    await dialog(page, `Deactivate ${name}?`).getByRole("button", { name: "Deactivate", exact: true }).click();
    await expect(toast(page, `${name} was deactivated.`)).toBeVisible();
    await expect(row(page, "sched-people-list", name)).toContainText("Inactive");
    expect((await staffRows(name))[0]?.active).toBe(false);

    await page.getByRole("button", { name: "Undo" }).click();
    await expect(toast(page, "Put back.")).toBeVisible();
    await expect.poll(async () => (await staffRows(name))[0]?.active).toBe(true);

    await row(page, "sched-people-list", name).getByRole("button", { name: `Deactivate ${name}` }).click();
    await dialog(page, `Deactivate ${name}?`).getByRole("button", { name: "Deactivate", exact: true }).click();
    await expect(row(page, "sched-people-list", name)).toContainText("Inactive");
    await row(page, "sched-people-list", name).getByRole("button", { name: `Reactivate ${name}` }).click();
    await expect(toast(page, `${name} was reactivated.`)).toBeVisible();
    await expect.poll(async () => (await staffRows(name))[0]?.active).toBe(true);
  });

  test("visit types: every number has its own message, a valid type saves, and Undo puts the old rules back", async ({ page }) => {
    const name = `Free estimate ${world.suffix}`;
    await open(page, "owner");
    await page.getByRole("button", { name: "Add a visit type" }).click();
    const add = dialog(page, "Add a visit type");
    await add.getByLabel("Name", { exact: true }).filter({ visible: true }).fill(name);
    await add.getByLabel("Length (minutes)").filter({ visible: true }).fill("14");
    await add.getByLabel("Kept free before (minutes)").filter({ visible: true }).fill("241");
    await add.getByLabel("Days ahead it can be booked").filter({ visible: true }).fill("181");
    await add.getByRole("button", { name: "Add visit type" }).click();
    await expect(add.getByText("Length must be a whole number from 15 to 480 minutes.").filter({ visible: true })).toBeVisible();
    await expect(add.getByText("Kept free before must be a whole number from 0 to 240 minutes.").filter({ visible: true })).toBeVisible();
    await expect(add.getByText("Days ahead it can be booked must be a whole number from 1 to 180 days.").filter({ visible: true })).toBeVisible();
    await expect(add.getByLabel("Length (minutes)").filter({ visible: true })).toBeFocused();
    expect(await typeRows(name)).toHaveLength(0);

    await add.getByLabel("Length (minutes)").filter({ visible: true }).fill("90");
    await add.getByLabel("Kept free before (minutes)").filter({ visible: true }).fill("15");
    await add.getByLabel("Kept free after (minutes)").filter({ visible: true }).fill("30");
    await add.getByLabel("Notice needed").filter({ visible: true }).selectOption("1440");
    await add.getByLabel("Days ahead it can be booked").filter({ visible: true }).fill("60");
    await add.getByRole("button", { name: "Add visit type" }).click();
    await expect(toast(page, `${name} was added.`)).toBeVisible();
    expect((await typeRows(name))[0]).toMatchObject({ duration_minutes: 90, buffer_before_minutes: 15, buffer_after_minutes: 30, min_lead_minutes: 1440, horizon_days: 60, active: true });
    await expect(row(page, "sched-types-list", name)).toContainText("90 minutes.");
    await expect(row(page, "sched-types-list", name)).toContainText("Booked at least 1 day ahead, up to 60 days out.");

    await row(page, "sched-types-list", name).getByRole("button", { name: `Edit ${name}` }).click();
    const edit = dialog(page, `Edit ${name}`);
    await edit.getByLabel("Length (minutes)").filter({ visible: true }).fill("45");
    await edit.getByRole("button", { name: "Save changes" }).click();
    await expect(toast(page, `${name} was saved.`)).toBeVisible();
    expect((await typeRows(name))[0]?.duration_minutes).toBe(45);
    await page.getByRole("button", { name: "Undo" }).click();
    await expect.poll(async () => (await typeRows(name))[0]?.duration_minutes).toBe(90);
  });

  test("turning a visit type off asks first and Undo turns it back on", async ({ page }) => {
    const name = `Old type ${world.suffix}`;
    await seedType(name);
    await open(page, "owner");
    await row(page, "sched-types-list", name).getByRole("button", { name: `Turn off ${name}` }).click();
    const confirm = dialog(page, `Turn off ${name}?`);
    await expect(confirm).toContainText("Visits already booked stay as they are.");
    await confirm.getByRole("button", { name: "Turn off", exact: true }).click();
    await expect(toast(page, `${name} was turned off.`)).toBeVisible();
    await expect(row(page, "sched-types-list", name)).toContainText("Turned off");
    expect((await typeRows(name))[0]?.active).toBe(false);
    await page.getByRole("button", { name: "Undo" }).click();
    await expect.poll(async () => (await typeRows(name))[0]?.active).toBe(true);
    await row(page, "sched-types-list", name).getByRole("button", { name: `Turn off ${name}` }).click();
    await dialog(page, `Turn off ${name}?`).getByRole("button", { name: "Turn off", exact: true }).click();
    await row(page, "sched-types-list", name).getByRole("button", { name: `Turn on ${name}` }).click();
    await expect.poll(async () => (await typeRows(name))[0]?.active).toBe(true);
  });

  test("one click sets the standard week, and Undo puts the old hours back", async ({ page }) => {
    must(await db().from("business_hours").insert({ tenant_id: world.tenantId, weekday: 6, opens: "09:00", closes: "12:00" }), "seed Saturday");
    await open(page, "owner");
    await expect(page.getByTestId("hours-Saturday").filter({ visible: true }).getByLabel("Saturday opens").filter({ visible: true })).toHaveValue("09:00");

    await page.getByRole("button", { name: STANDARD }).click();
    await expect(toast(page, "Standard hours saved.")).toBeVisible();
    const rows = await hoursRows();
    expect(rows.map((r) => r.weekday)).toEqual([1, 2, 3, 4, 5]);
    expect(rows.every((r) => String(r.opens).startsWith("08:00") && String(r.closes).startsWith("17:00"))).toBe(true);
    await expect(page.getByTestId("hours-Saturday").filter({ visible: true })).toContainText("Closed");
    await expect(page.getByTestId("hours-Monday").filter({ visible: true }).getByLabel("Monday closes").filter({ visible: true })).toHaveValue("17:00");

    await page.getByRole("button", { name: "Undo" }).click();
    await expect(toast(page, "Put back.")).toBeVisible();
    await expect.poll(async () => (await hoursRows()).map((r) => r.weekday)).toEqual([6]);
    await expect(page.getByTestId("hours-Saturday").filter({ visible: true }).getByLabel("Saturday opens").filter({ visible: true })).toHaveValue("09:00");
    await expect(page.getByTestId("hours-Monday").filter({ visible: true })).toContainText("Closed");
  });

  test("the standard week asks before it replaces unsaved hour edits", async ({ page }) => {
    await seedStandardHours();
    await open(page, "owner");
    await page.getByLabel("Monday closes").filter({ visible: true }).fill("12:00");
    await page.getByRole("button", { name: STANDARD }).click();
    const confirm = dialog(page, "Replace your changes?");
    await expect(confirm).toBeVisible();
    await confirm.getByRole("button", { name: "Keep editing" }).click();
    await expect(page.getByLabel("Monday closes").filter({ visible: true })).toHaveValue("12:00");
    expect((await hoursRows()).find((r) => r.weekday === 1)?.closes).toMatch(/^17:00/);
  });

  test("custom hours: a closing time before the opening time is explained, a good week saves, and Save says why it is off", async ({ page }) => {
    await seedStandardHours();
    await open(page, "owner");
    const save = page.getByRole("button", { name: "Save hours" });
    await expect(save).toBeDisabled();
    await expect(page.getByText("Nothing to save yet.").filter({ visible: true })).toBeVisible();

    await page.getByLabel("Tuesday opens").filter({ visible: true }).fill("18:00");
    await expect(save).toBeEnabled();
    await save.click();
    await expect(page.getByText("Tuesday must close after it opens.").filter({ visible: true })).toBeVisible();
    await expect(page.getByLabel("Tuesday closes").filter({ visible: true })).toBeFocused();
    expect((await hoursRows()).find((r) => r.weekday === 2)?.opens).toMatch(/^08:00/);

    await page.getByLabel("Tuesday opens").filter({ visible: true }).fill("09:30");
    await page.getByRole("checkbox", { name: "Saturday" }).check();
    await page.getByLabel("Saturday closes").filter({ visible: true }).fill("12:00");
    await save.click();
    await expect(toast(page, "Opening hours saved.")).toBeVisible();
    const rows = await hoursRows();
    expect(rows.map((r) => r.weekday)).toEqual([1, 2, 3, 4, 5, 6]);
    expect(rows.find((r) => r.weekday === 2)?.opens).toMatch(/^09:30/);
    expect(rows.find((r) => r.weekday === 6)?.closes).toMatch(/^12:00/);
    await expect(page.getByText("Nothing to save yet.").filter({ visible: true })).toBeVisible();
  });

  test("closing every day asks first and can be undone", async ({ page }) => {
    await seedStandardHours();
    await open(page, "owner");
    for (const day of ["Monday", "Tuesday", "Wednesday", "Thursday", "Friday"]) await page.getByRole("checkbox", { name: day }).uncheck();
    await page.getByRole("button", { name: "Save hours" }).click();
    const confirm = dialog(page, "Close every day?");
    await expect(confirm).toBeVisible();
    await confirm.getByRole("button", { name: "Keep editing" }).click();
    expect(await hoursRows()).toHaveLength(5);

    await page.getByRole("button", { name: "Save hours" }).click();
    await dialog(page, "Close every day?").getByRole("button", { name: "Save with every day closed" }).click();
    await expect(toast(page, "Opening hours saved.")).toBeVisible();
    expect(await hoursRows()).toHaveLength(0);
    await page.getByRole("button", { name: "Undo" }).click();
    await expect.poll(async () => (await hoursRows()).length).toBe(5);
  });

  test("closed days: a day and a reason are added, explained when wrong, removed, and both can be undone", async ({ page }) => {
    const day = tenantDay(12);
    await open(page, "owner");

    await page.getByRole("button", { name: "Add closed day" }).click();
    await expect(page.getByText("Pick the day you will be closed.").filter({ visible: true })).toBeVisible();
    await expect(page.getByLabel("Day", { exact: true }).filter({ visible: true })).toBeFocused();
    expect(await closedRows()).toHaveLength(0);

    await page.getByLabel("Day", { exact: true }).filter({ visible: true }).fill(day);
    await page.getByLabel("Reason (optional)").filter({ visible: true }).fill("Team day");
    await page.getByRole("button", { name: "Add closed day" }).click();
    await expect(toast(page, `${label(day)} is now a closed day.`)).toBeVisible();
    expect(await closedRows()).toEqual([{ day, reason: "Team day" }]);
    await expect(page.getByTestId(`closed-${day}`).filter({ visible: true })).toContainText("Team day");

    await page.getByLabel("Day", { exact: true }).filter({ visible: true }).fill(day);
    await page.getByRole("button", { name: "Add closed day" }).click();
    await expect(page.getByText("That day is already closed.").filter({ visible: true })).toBeVisible();

    await page.getByRole("button", { name: "Undo" }).click();
    await expect.poll(async () => (await closedRows()).length).toBe(0);
    // The row leaves the screen after the refresh; adding before then is refused from the stale list as "already closed".
    await expect(page.getByTestId(`closed-${day}`).filter({ visible: true })).toHaveCount(0);
    await page.getByLabel("Day", { exact: true }).filter({ visible: true }).fill(day);
    await page.getByLabel("Reason (optional)").filter({ visible: true }).fill("Team day");
    await page.getByRole("button", { name: "Add closed day" }).click();
    await expect(page.getByTestId(`closed-${day}`).filter({ visible: true })).toBeVisible();

    await page.getByTestId(`closed-${day}`).filter({ visible: true }).getByRole("button", { name: /^Remove/ }).click();
    await expect(toast(page, `${label(day)} is no longer a closed day.`)).toBeVisible();
    expect(await closedRows()).toHaveLength(0);
    await page.getByRole("button", { name: "Undo" }).click();
    await expect.poll(async () => closedRows()).toEqual([{ day, reason: "Team day" }]);
  });

  test("Q160: closed days: an Undo that cannot reach the server leaves the day off the list and says so", async ({ page }) => {
    const day = tenantDay(14);
    await open(page, "owner");
    await page.getByLabel("Day", { exact: true }).filter({ visible: true }).fill(day);
    await page.getByRole("button", { name: "Add closed day" }).click();
    const closed = page.getByTestId(`closed-${day}`).filter({ visible: true });
    await closed.getByRole("button", { name: /^Remove/ }).click();
    await expect(toast(page, `${label(day)} is no longer a closed day.`)).toBeVisible();
    await expect(closed).toHaveCount(0);
    await page.route("**/settings/scheduling", (route) => (route.request().method() === "POST" ? route.abort() : route.continue()));
    await page.getByRole("button", { name: "Undo" }).click();
    await expect(page.getByRole("alert").filter({ hasText: "That did not save. Try again." })).toBeVisible();
    await expect(closed).toHaveCount(0);
    expect(await closedRows()).toHaveLength(0);
  });

  test("closed days: Undo then re-adding the same day at once is not refused as already closed", async ({ page }) => {
    const day = tenantDay(13);
    await open(page, "owner");
    await page.getByLabel("Day", { exact: true }).filter({ visible: true }).fill(day);
    await page.getByRole("button", { name: "Add closed day" }).click();
    await expect(page.getByTestId(`closed-${day}`).filter({ visible: true })).toBeVisible();
    // Slow the requests so the list is still the old one when the day is added again, as on a slow connection.
    await page.route("**/settings/scheduling", async (route) => {
      if (route.request().method() === "POST") await new Promise((r) => setTimeout(r, 400));
      await route.continue();
    });
    await page.getByRole("button", { name: "Undo" }).click();
    await page.getByLabel("Day", { exact: true }).filter({ visible: true }).fill(day);
    await page.getByRole("button", { name: "Add closed day" }).click();
    await expect(page.getByText("That day is already closed.").filter({ visible: true })).toHaveCount(0);
    await expect.poll(async () => closedRows()).toEqual([{ day, reason: null }]);
  });

  test("keyboard path: Add a person opens with Enter, focus stays inside, Escape closes, and focus returns to the button", async ({ page }) => {
    await open(page, "owner");
    const add = page.getByRole("button", { name: "Add a person" });
    await add.focus();
    await page.keyboard.press("Enter");
    const d = dialog(page, "Add a person");
    await expect(d).toBeVisible();
    await expect(d.getByLabel("Name", { exact: true }).filter({ visible: true })).toBeFocused();
    await page.keyboard.type(`Keys ${world.suffix}`);
    await page.keyboard.press("Tab");
    await expect(d.getByLabel("Role label (optional)").filter({ visible: true })).toBeFocused();
    await page.keyboard.press("Escape");
    await expect(d).toBeHidden();
    await expect(add).toBeFocused();
    expect(await staffRows()).toHaveLength(0);

    // After Undo the toast's button is gone: focus must not fall to the page body.
    await page.getByRole("button", { name: STANDARD }).focus();
    await page.keyboard.press("Enter");
    await page.getByRole("button", { name: "Undo" }).focus();
    await page.keyboard.press("Enter");
    await expect.poll(async () => page.evaluate(() => document.activeElement === document.body)).toBe(false);
  });

  test("works with reduced motion: a change still shows its message and Undo", async ({ page }) => {
    await page.emulateMedia({ reducedMotion: "reduce" });
    await open(page, "owner");
    await page.getByRole("button", { name: STANDARD }).click();
    await expect(toast(page, "Standard hours saved.")).toBeVisible();
    await expect(page.getByRole("button", { name: "Undo" })).toBeVisible();
  });

  test("no serious accessibility problems with people, types, hours and closed days on the screen, or with a dialog open", async ({ page }) => {
    await seedPerson(`Ada ${world.suffix}`, { color: "green", role_label: "Estimator" });
    await seedPerson(`Ben ${world.suffix}`, { color: "violet", active: false });
    await seedType(`Free estimate ${world.suffix}`);
    await seedStandardHours();
    must(await db().from("closed_dates").insert({ tenant_id: world.tenantId, day: tenantDay(20), reason: "Holiday" }), "seed closed day");
    await open(page, "owner");
    await expect(page.getByTestId("sched-people-list").filter({ visible: true })).toBeVisible();
    await expectNoSeriousA11yViolations(page);
    await page.getByRole("button", { name: "Add a visit type" }).click();
    await expect(dialog(page, "Add a visit type")).toBeVisible();
    await expectNoSeriousA11yViolations(page);
  });
});

test.describe("manager", () => {
  test.beforeEach(reset);

  test("can change scheduling settings", async ({ page }) => {
    await open(page, "manager", "/settings");
    await page.getByRole("link", { name: "Scheduling" }).first().click();
    await expect(page).toHaveURL(/\/settings\/scheduling$/);
    await page.getByRole("button", { name: STANDARD }).click();
    await expect(toast(page, "Standard hours saved.")).toBeVisible();
    expect(await hoursRows()).toHaveLength(5);
    await page.getByRole("button", { name: "Add a person" }).click();
    await dialog(page, "Add a person").getByLabel("Name", { exact: true }).filter({ visible: true }).fill(`Mgr ${world.suffix}`);
    await dialog(page, "Add a person").getByRole("button", { name: "Add person" }).click();
    await expect(toast(page, `Mgr ${world.suffix} was added.`)).toBeVisible();
    expect(await staffRows(`Mgr ${world.suffix}`)).toHaveLength(1);
  });
});

test.describe("staff", () => {
  test.beforeEach(reset);

  test("staff cannot reach scheduling settings: they get the permission state and no controls", async ({ page }) => {
    await seedPerson(`Hidden ${world.suffix}`);
    await open(page, "staff");
    await expect(page.getByTestId("settings-permission-state").filter({ visible: true }).first()).toBeVisible();
    await expect(page.getByText("Only owners and managers can change settings.").filter({ visible: true })).toBeVisible();
    await expect(page.getByRole("heading", { level: 1, name: "Scheduling" })).toHaveCount(0);
    await expect(page.getByRole("button", { name: "Add a person" })).toHaveCount(0);
    await expect(page.getByText(`Hidden ${world.suffix}`)).toHaveCount(0);
    await expectNoSeriousA11yViolations(page);
    await page.getByRole("link", { name: "Go to Today" }).click();
    await expect(page).toHaveURL(/\/(\?pane=[0-9a-f-]{36})?$/);
  });

  test("staff cannot change scheduling through the database either", async () => {
    // The page is one guard; the database functions are the other. A staff member's own session is refused with not_found.
    const client = await memberClient(world.staffCreds!);
    const r = await client.rpc("business_hours_set", { p_tenant_id: world.tenantId, p_hours: [{ weekday: 1, opens: "08:00", closes: "17:00" }] });
    expect(r.data).toEqual({ error: "not_found" });
    expect(await hoursRows()).toHaveLength(0);
  });
});

test.describe("another business", () => {
  test.beforeEach(reset);

  test("[X] a second business sees none of the first business's people, types, hours or closed days", async ({ page }) => {
    // Business A has rows; business B's owner sees only B's own.
    await seedPerson(`Only A ${world.suffix}`);
    await seedType(`Only A type ${world.suffix}`);
    await seedStandardHours();
    must(await db().from("closed_dates").insert({ tenant_id: world.tenantId, day: tenantDay(15), reason: "Only A holiday" }), "seed A closed day");

    await page.context().addCookies(world.otherOwnerCookies);
    await page.goto("/settings/scheduling");
    await expect(page.getByTestId(`person-${world.other.person}`).filter({ visible: true })).toBeVisible();
    await expect(page.getByTestId(`type-${world.other.type}`).filter({ visible: true })).toBeVisible();
    await expect(page.getByTestId("hours-Tuesday").filter({ visible: true }).getByLabel("Tuesday opens").filter({ visible: true })).toHaveValue("06:00");
    await expect(page.getByTestId("hours-Monday").filter({ visible: true })).toContainText("Closed");
    await expect(page.getByTestId(`closed-${world.other.closedDay}`).filter({ visible: true })).toContainText("B holiday");
    await expect(page.getByText(`Only A ${world.suffix}`)).toHaveCount(0);
    await expect(page.getByText(`Only A type ${world.suffix}`)).toHaveCount(0);
    await expect(page.getByText("Only A holiday")).toHaveCount(0);

    // And the other way: B's owner cannot read or write A's rows through the database.
    const b = await memberClient(world.otherOwner!);
    for (const table of ["staff", "appointment_types", "business_hours", "closed_dates"]) {
      const r = await b.from(table).select("tenant_id").eq("tenant_id", world.tenantId);
      expect(r.error).toBeNull();
      expect(r.data, `${table} rows of business A visible to business B`).toHaveLength(0);
    }
    const write = await b.rpc("closed_date_add", { p_tenant_id: world.tenantId, p_day: tenantDay(30), p_reason: "intruder" });
    expect(write.data).toEqual({ error: "not_found" });
    expect((await closedRows()).map((c) => c.reason)).toEqual(["Only A holiday"]);
  });

  test("the owner of the first business sees none of the second business's rows", async ({ page }) => {
    await open(page, "owner");
    await expect(page.getByTestId("sched-people-empty").filter({ visible: true })).toBeVisible();
    await expect(page.getByText(world.other.person)).toHaveCount(0);
    await expect(page.getByText(world.other.type)).toHaveCount(0);
    await expect(page.getByText("B holiday")).toHaveCount(0);
  });
});

test("evidence: Scheduling settings at the seven target widths, with no sideways scrolling", async ({ page }, info) => {
  test.skip(info.project.name !== "desktop", "screenshots run once");
  test.setTimeout(240_000);
  if (CAPTURE) mkdirSync(OUT, { recursive: true });
  await reset();
  const types = [await seedType(`Free estimate ${world.suffix}`, { duration_minutes: 60 }), await seedType(`Site visit ${world.suffix}`, { duration_minutes: 90, buffer_before_minutes: 15, buffer_after_minutes: 15 })];
  const people = [
    await seedPerson(`Ada Estimator ${world.suffix}`, { color: "green", role_label: "Estimator" }),
    await seedPerson(`Ben Crew Lead With A Very Long Name Indeed ${world.suffix}`, { color: "violet", role_label: "Crew lead" }),
    await seedPerson(`Cleo Retired ${world.suffix}`, { color: "slate", active: false }),
  ];
  must(await db().from("staff_appointment_types").insert({ tenant_id: world.tenantId, staff_id: people[0], appointment_type_id: types[0] }), "seed link");
  await seedStandardHours();
  must(
    await db().from("closed_dates").insert([
      { tenant_id: world.tenantId, day: tenantDay(20), reason: "Holiday" },
      { tenant_id: world.tenantId, day: tenantDay(21), reason: null },
    ]),
    "seed closed days",
  );
  await open(page, "owner");
  for (const width of WIDTHS) {
    await page.setViewportSize({ width, height: width < 768 ? 844 : 900 });
    await page.goto("/settings/scheduling");
    await expect(page.getByRole("heading", { level: 1, name: "Scheduling" })).toBeVisible();
    await page.waitForLoadState("networkidle");
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
    expect(overflow, `Scheduling settings at ${width}px has horizontal overflow`).toBeLessThanOrEqual(0);
    if (width === 768) {
      // The actions of a person sit beside or below the text without overlapping it, and nothing runs past the edge.
      const item = row(page, "sched-people-list", `Ada Estimator ${world.suffix}`);
      const edit = await item.getByRole("button", { name: /^Edit/ }).boundingBox();
      const off = await item.getByRole("button", { name: /^Deactivate/ }).boundingBox();
      const text = await item.locator("p").first().boundingBox();
      expect(edit && off && text, "the person row, its text and both buttons are laid out at 768px").toBeTruthy();
      expect((edit?.x ?? 0) + (edit?.width ?? 0), "Edit runs past the right edge at 768px").toBeLessThanOrEqual(768);
      expect((off?.x ?? 0) + (off?.width ?? 0), "Deactivate runs past the right edge at 768px").toBeLessThanOrEqual(768);
      // Side by side, the text ends before the buttons; stacked, the text ends above them. Either way they do not overlap.
      const besideOk = (text?.x ?? 0) + (text?.width ?? 0) <= (edit?.x ?? 0);
      const aboveOk = (text?.y ?? 0) + (text?.height ?? 0) <= (edit?.y ?? 0);
      expect(besideOk || aboveOk, "the person's text overlaps the buttons at 768px").toBe(true);
    }
    if (CAPTURE) await page.screenshot({ path: `${OUT}/settings-scheduling-${width}.png`, fullPage: true });
  }
  // The dialogs at a phone and a desktop width.
  for (const width of [390, 1440] as const) {
    await page.setViewportSize({ width, height: width < 768 ? 844 : 900 });
    await page.goto("/settings/scheduling");
    for (const [button, title, name] of [["Add a person", "Add a person", "person-dialog"], ["Add a visit type", "Add a visit type", "type-dialog"]] as const) {
      await page.getByRole("button", { name: button }).click();
      const d: Locator = dialog(page, title);
      await expect(d).toBeVisible();
      await page.evaluate(() => Promise.all(document.getAnimations().map((a) => a.finished.catch(() => undefined))));
      if (CAPTURE) await page.screenshot({ path: `${OUT}/settings-scheduling-${name}-${width}.png` });
      await page.keyboard.press("Escape");
      await expect(d).toBeHidden();
    }
  }
  await reset();
});
