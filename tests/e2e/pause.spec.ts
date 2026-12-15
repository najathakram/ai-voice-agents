import { randomUUID } from "node:crypto";
import { expect, test, type BrowserContext, type Page } from "@playwright/test";
import { expectNoSeriousA11yViolations, hydrated, signInWithForm } from "./helpers";
import { createMemberSessionCreds, serviceClient, tenantDay } from "./world";

/**
 * S6 B3: pause. The Pause section (switch, Undo, scheduled pauses with the exact local times, history) and the
 * banner on Today for an owner and for staff, on a phone and on a desktop. No provider lever exists yet, so a saved
 * pause says "not active yet"; the words "calls go to your voicemail" appear only when the routing job has recorded
 * a matching reading (seeded here through the service function, as the job would).
 * Each Playwright project owns its own business and three people (L-006, L-026); sign-in once per person (L-021).
 */
type Role = "owner" | "manager" | "staff";
type Cookies = Parameters<BrowserContext["addCookies"]>[0];

const VOICEMAIL = "+15550100150";
const VOICEMAIL_SHOWN = "(555) 010-0150";
const world: { tenantId: string; cookies: Record<Role, Cookies> } = { tenantId: "", cookies: { owner: [], manager: [], staff: [] } };

function db() {
  if (!process.env.NEXT_PUBLIC_SUPABASE_URL) process.loadEnvFile(".env.local");
  return serviceClient();
}

test.beforeAll(async ({ browser }) => {
  const info = test.info();
  const suffix = randomUUID().slice(0, 8);
  const client = db();
  const { data, error } = await client
    .from("tenants")
    .insert({ slug: `pause-${info.project.name}-${suffix}`, name: `Pause ${info.project.name} ${suffix}`, status: "active", timezone: "America/New_York" })
    .select("id")
    .single();
  if (error) throw new Error(`could not seed the business: ${error.message}`);
  world.tenantId = data.id as string;
  await putNumber();
  // A published agent: with nothing published the screen says "not live yet", not "answering calls".
  const agent = await client.from("agents").insert({ tenant_id: world.tenantId, provider_agent_id: `agent_pause_${info.project.name}_${suffix}`, provider_project_id: `proj_pause_${suffix}`, name: "receptionist", status: "active", published_version: 1 });
  if (agent.error) throw new Error(`could not seed the agent: ${agent.error.message}`);
  for (const role of ["owner", "manager", "staff"] as const) {
    const creds = await createMemberSessionCreds(client, world.tenantId, role, `${role} ${suffix}`);
    const context = await browser.newContext({ baseURL: info.project.use.baseURL });
    const page = await context.newPage();
    await signInWithForm(page, creds);
    world.cookies[role] = (await context.storageState()).cookies;
    await context.close();
  }
});

/** A connected number (synthetic, unique across projects and runs): without one the screens say "not connected yet" (Q75). */
async function putNumber() {
  const tail = () => String(Math.floor(1000 + Math.random() * 9000));
  const { error } = await db().from("phone_numbers").insert({ tenant_id: world.tenantId, public_number: `+1555010${tail()}`, forwarding_did: `+1555015${tail()}` });
  if (error) throw new Error(`could not seed the number: ${error.message}`);
}

async function reset(voicemail: string | null = VOICEMAIL) {
  const client = db();
  await client.from("receptionist_routing").delete().eq("tenant_id", world.tenantId);
  await client.from("receptionist_pauses").delete().eq("tenant_id", world.tenantId);
  const { error } = await client.from("tenants").update({ voicemail_number: voicemail }).eq("id", world.tenantId);
  if (error) throw new Error(`could not reset the business: ${error.message}`);
}

async function openRows() {
  const { data, error } = await db().from("receptionist_pauses").select("id, kind, first_day, last_day, timezone").eq("tenant_id", world.tenantId).is("ended_at", null).is("cancelled_at", null);
  if (error) throw new Error(error.message);
  return data ?? [];
}

async function seedManualPause() {
  const { error } = await db().from("receptionist_pauses").insert({ tenant_id: world.tenantId, kind: "manual", started_at: new Date().toISOString() });
  if (error) throw new Error(error.message);
}

/** What the routing job records after reading the provider and finding it paused with the voicemail number. */
async function seedMatchingReading() {
  const { error } = await db().rpc("routing_observed_record_service", {
    p_tenant_id: world.tenantId, p_adapter_status: "observed", p_observed_paused: true, p_observed_forward_to: VOICEMAIL,
    p_in_sync: true, p_applied: false, p_error_code: null, p_audit_action: null, p_desired_paused: true,
  });
  if (error) throw new Error(error.message);
}

const pauseForm = 'form[aria-label="Schedule a pause"]';

async function open(page: Page, role: Role, path: string) {
  await page.context().addCookies(world.cookies[role]);
  await page.goto(path);
  if (path === "/settings/pause" && role !== "staff") await hydrated(page, pauseForm);
}

/** L-034: on a streamed page a locator can also match the hidden copy; only the visible one counts. */
const vis = { visible: true } as const;

const dayWords = (day: string) =>
  new Intl.DateTimeFormat("en-US", { timeZone: "UTC", month: "short", day: "numeric" }).format(new Date(`${day}T00:00:00Z`));

test.describe("owner: the Pause section", () => {
  test.beforeEach(async () => reset());

  test("Q75: with no number connected it says not connected yet, never that it is answering", async ({ page }) => {
    await db().from("phone_numbers").delete().eq("tenant_id", world.tenantId);
    try {
      await open(page, "owner", "/settings/pause");
      await expect(page.getByTestId("pause-view").filter(vis)).toContainText("Your receptionist is not connected yet");
      await expect(page.getByTestId("pause-view").filter(vis)).not.toContainText("is answering calls");
    } finally {
      await putNumber();
    }
  });

  test("turning the switch off pauses, says not active yet, and Undo takes it back", async ({ page }) => {
    await open(page, "owner", "/settings/pause");
    await expect(page.getByRole("heading", { level: 1, name: "Pause" })).toBeVisible();
    const sw = page.getByRole("switch", { name: "Answer calls" });
    await expect(sw).toBeChecked();
    await expect(page.getByTestId("pause-view").filter(vis)).toContainText("Your receptionist is answering calls");

    await sw.click();
    await expect(page.getByText("Pause saved.", { exact: true }).filter(vis)).toBeVisible();
    await expect(sw).not.toBeChecked();
    await expect.poll(async () => (await openRows()).length).toBe(1);
    const view = page.getByTestId("pause-view").filter(vis);
    await expect(view).toContainText("Pause saved, not active yet");
    await expect(view).toContainText("Call routing is not connected, so your receptionist still answers calls.");
    // An absence check counts every copy, the hidden streamed one too.
    await expect(page.getByTestId("pause-view").filter({ hasText: /calls go to your voicemail/i })).toHaveCount(0);

    await page.getByRole("button", { name: "Undo" }).click();
    await expect(page.getByText("Pause taken back.").filter(vis)).toBeVisible();
    await expect.poll(async () => (await openRows()).length).toBe(0);
    await expect(sw).toBeChecked();
  });

  test("turning it back on offers Undo, which puts the pause back", async ({ page }) => {
    await seedManualPause();
    await open(page, "owner", "/settings/pause");
    const sw = page.getByRole("switch", { name: "Answer calls" });
    await expect(sw).not.toBeChecked();
    await sw.click();
    await expect(page.getByText("Pause ended.").filter(vis)).toBeVisible();
    await expect.poll(async () => (await openRows()).length).toBe(0);
    await page.getByRole("button", { name: "Undo" }).click();
    await expect(page.getByText("Pause put back.").filter(vis)).toBeVisible();
    await expect.poll(async () => (await openRows()).length).toBe(1);
    await expect(sw).not.toBeChecked();
  });

  test("with no voicemail number the switch is off for a reason, with a way to fix it", async ({ page }) => {
    await reset(null);
    await open(page, "owner", "/settings/pause");
    const sw = page.getByRole("switch", { name: "Answer calls" });
    await expect(sw).toBeDisabled();
    await expect(page.getByText("Add a voicemail number in Business settings to be able to pause.").filter(vis)).toBeVisible();
    await expect(page.getByRole("button", { name: "Schedule pause" })).toBeDisabled();
    await page.getByRole("link", { name: "Go to Business settings" }).click();
    await expect(page).toHaveURL(/\/settings\/business$/);
  });

  test("schedule a pause with the exact local times on the confirm line, then cancel it", async ({ page }) => {
    const first = tenantDay(5);
    const last = tenantDay(7);
    const after = tenantDay(8);
    await open(page, "owner", "/settings/pause");
    await expect(page.getByText("No pauses are scheduled.").filter(vis)).toBeVisible();
    await page.getByLabel("First day").filter(vis).fill(first);
    await page.getByLabel("Last day").filter(vis).fill(last);
    await expect(page.getByTestId("pause-confirm-line").filter(vis)).toHaveText(
      `Your receptionist stops answering on ${dayWords(first)} at 12:00 am and answers again on ${dayWords(after)} at 12:00 am (Eastern Time). It is saved but not active until call routing is connected.`,
    );
    await page.getByRole("button", { name: "Schedule pause" }).click();
    await expect(page.getByText("Pause scheduled.").filter(vis)).toBeVisible();
    const list = page.getByTestId("pause-scheduled").filter(vis);
    await expect(list).toContainText(`from ${dayWords(first)} at 12:00 am until ${dayWords(after)} at 12:00 am`);
    const rows = await openRows();
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ kind: "scheduled", first_day: first, last_day: last, timezone: "America/New_York" });

    await page.getByRole("button", { name: "Cancel pause" }).click();
    await expect(page.getByText("Scheduled pause cancelled.").filter(vis)).toBeVisible();
    await expect(page.getByText("No pauses are scheduled.").filter(vis)).toBeVisible();
    expect(await openRows()).toHaveLength(0);
    await expect(page.getByTestId("pause-history").filter(vis)).toContainText("Cancelled a scheduled pause");
  });

  test("days that cannot work are explained, and nothing is saved", async ({ page }) => {
    await open(page, "owner", "/settings/pause");
    await page.getByLabel("First day").filter(vis).fill(tenantDay(9));
    await page.getByLabel("Last day").filter(vis).fill(tenantDay(9));
    await page.getByRole("button", { name: "Schedule pause" }).click();
    await expect(page.getByText("Pause scheduled.").filter(vis)).toBeVisible();
    // The same days again overlap the pause just made.
    await page.getByLabel("First day").filter(vis).fill(tenantDay(9));
    await page.getByLabel("Last day").filter(vis).fill(tenantDay(10));
    await page.getByRole("button", { name: "Schedule pause" }).click();
    await expect(page.getByText("Another scheduled pause already covers some of those days.").filter(vis)).toBeVisible();
    expect(await openRows()).toHaveLength(1);
    // A last day before the first day is caught before anything is sent.
    await page.getByLabel("First day").filter(vis).fill(tenantDay(12));
    await page.getByLabel("Last day").filter(vis).fill(tenantDay(11));
    await page.getByRole("button", { name: "Schedule pause" }).click();
    await expect(page.getByText("The last day cannot be before the first day.").filter(vis)).toBeVisible();
  });

  test("the whole screen works from the keyboard", async ({ page }) => {
    await open(page, "owner", "/settings/pause");
    const sw = page.getByRole("switch", { name: "Answer calls" });
    await sw.focus();
    await expect(sw).toBeFocused();
    await page.keyboard.press("Space");
    await expect(page.getByText("Pause saved.", { exact: true }).filter(vis)).toBeVisible();
    await expect(sw).not.toBeChecked();
    // Undo is reachable by keyboard and focus does not fall to the page body.
    await page.getByRole("button", { name: "Undo" }).focus();
    await page.keyboard.press("Enter");
    await expect(page.getByText("Pause taken back.").filter(vis)).toBeVisible();
    await expect(sw).toBeChecked();
    await expect(sw).toBeFocused();
    await page.getByLabel("First day").filter(vis).focus();
    await expect(page.getByLabel("First day").filter(vis)).toBeFocused();
  });

  test("recent changes say who and when", async ({ page }) => {
    // The business is shared by this file's earlier tests, so history is never empty here: count, then expect one more.
    await open(page, "owner", "/settings/pause");
    const items = page.getByTestId("pause-history").filter(vis).locator("li");
    const before = await items.count();
    await page.getByRole("switch", { name: "Answer calls" }).click();
    await expect(page.getByText("Pause saved.", { exact: true }).filter(vis)).toBeVisible();
    await expect(items).toHaveCount(before + 1);
    await expect(items.first()).toContainText("Paused the receptionist");
    await expect(items.first()).toContainText("@synthetic.test");
  });

  test("a business with no changes says so (its own business, so no other test writes history)", async ({ page }) => {
    const client = db();
    const suffix = randomUUID().slice(0, 8);
    const { data, error } = await client
      .from("tenants")
      .insert({ slug: `pause-empty-${test.info().project.name}-${suffix}`, name: `Pause empty ${test.info().project.name} ${suffix}`, status: "active", timezone: "America/New_York" })
      .select("id")
      .single();
    if (error) throw new Error(error.message);
    const creds = await createMemberSessionCreds(client, data.id as string, "owner", `owner ${suffix}`);
    await signInWithForm(page, creds);
    await page.goto("/settings/pause");
    await hydrated(page, pauseForm);
    await expect(page.getByRole("heading", { level: 1, name: "Pause" })).toBeVisible();
    await expect(page.getByText("No changes yet.").filter(vis)).toBeVisible();
  });

  test("a screen reader hears what the switch means: saved, not active yet", async ({ page }) => {
    await seedManualPause();
    await open(page, "owner", "/settings/pause");
    const sw = page.getByRole("switch", { name: "Answer calls" });
    await expect(sw).not.toBeChecked();
    await expect(sw).toHaveAccessibleDescription(/Pause saved, not active yet/);
    await expect(sw).toHaveAccessibleDescription(/still answers calls/);
  });

  test("Undo of a pause ends only the pause it made, not a scheduled pause that is running", async ({ page }) => {
    await open(page, "owner", "/settings/pause");
    const sw = page.getByRole("switch", { name: "Answer calls" });
    await sw.click();
    await expect(page.getByText("Pause saved.", { exact: true }).filter(vis)).toBeVisible();
    // A scheduled pause begins while the owner's page is open.
    await db().from("receptionist_pauses").insert({ tenant_id: world.tenantId, kind: "scheduled", first_day: tenantDay(0), last_day: tenantDay(1), timezone: "America/New_York" });
    await page.getByRole("button", { name: "Undo" }).click();
    await expect(page.getByText("Pause taken back.").filter(vis)).toBeVisible();
    await expect.poll(async () => (await openRows()).map((r) => r.kind)).toEqual(["scheduled"]);
  });

  test("passes the accessibility check with a pause saved and one scheduled", async ({ page }) => {
    await seedManualPause();
    await db().from("receptionist_pauses").insert({ tenant_id: world.tenantId, kind: "scheduled", first_day: tenantDay(20), last_day: tenantDay(22), timezone: "America/New_York" });
    await open(page, "owner", "/settings/pause");
    await expect(page.getByTestId("pause-scheduled").filter(vis)).toBeVisible();
    await expectNoSeriousA11yViolations(page);
  });
});

test.describe("manager and staff", () => {
  test.beforeEach(async () => reset());

  test("a manager can pause from the Pause section", async ({ page }) => {
    await open(page, "manager", "/settings/pause");
    await page.getByRole("switch", { name: "Answer calls" }).click();
    await expect(page.getByText("Pause saved.", { exact: true }).filter(vis)).toBeVisible();
    await expect.poll(async () => (await openRows()).length).toBe(1);
  });

  test("staff get the permission state at the Pause address and no pause is made", async ({ page }) => {
    await open(page, "staff", "/settings/pause");
    await expect(page.getByTestId("settings-permission-state").filter(vis)).toContainText("Only owners and managers can change settings.");
    await expect(page.getByRole("switch")).toHaveCount(0);
    expect(await openRows()).toHaveLength(0);
  });
});

test.describe("the banner on Today", () => {
  test.beforeEach(async () => reset());

  test("nothing shows while the receptionist is answering", async ({ page }) => {
    await open(page, "owner", "/");
    await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
    await expect(page.getByTestId("pause-banner")).toHaveCount(0);
    // The live region is always there, so a later change is announced.
    await expect(page.getByTestId("pause-banner-region")).toHaveCount(1);
  });

  test("a saved pause with no provider lever says not active yet, and the owner can open Pause", async ({ page }) => {
    await seedManualPause();
    await open(page, "owner", "/");
    const banner = page.getByTestId("pause-banner").filter(vis);
    await expect(banner).toContainText("Pause saved, not active yet");
    await expect(banner).toContainText("Call routing is not connected, so your receptionist still answers calls.");
    await expect(page.getByTestId("pause-banner").filter({ hasText: /calls go to your voicemail/i })).toHaveCount(0);
    await banner.getByRole("link", { name: "Manage pause" }).click();
    await expect(page).toHaveURL(/\/settings\/pause$/);
  });

  test("when the provider was read and matches, owner and staff see the same words, staff without buttons", async ({ page }) => {
    await seedManualPause();
    await seedMatchingReading();

    await open(page, "owner", "/");
    const ownerBanner = page.getByTestId("pause-banner").filter(vis);
    await expect(ownerBanner).toContainText(`Calls go to your voicemail at ${VOICEMAIL_SHOWN}`);
    await expect(ownerBanner).toContainText("Until you resume.");
    await expect(ownerBanner.getByRole("link", { name: "Manage pause" })).toBeVisible();
    await expectNoSeriousA11yViolations(page);

    await page.context().clearCookies();
    await open(page, "staff", "/");
    const staffBanner = page.getByTestId("pause-banner").filter(vis);
    await expect(staffBanner).toContainText(`Calls go to your voicemail at ${VOICEMAIL_SHOWN}`);
    await expect(staffBanner.getByRole("link")).toHaveCount(0);
    await expect(staffBanner.getByRole("button")).toHaveCount(0);
    await expectNoSeriousA11yViolations(page);
  });

  test("a pause that starts within a day is announced ahead of time", async ({ page }) => {
    // First day tomorrow in the business's zone: it starts at the coming midnight, which is within 24 hours.
    await db().from("receptionist_pauses").insert({ tenant_id: world.tenantId, kind: "scheduled", first_day: tenantDay(1), last_day: tenantDay(2), timezone: "America/New_York" });
    await open(page, "staff", "/");
    await expect(page.getByTestId("pause-banner").filter(vis)).toContainText("Pause scheduled for tomorrow at 12:00 am, not active yet");
  });

  test("the banner text is not clipped on a small screen", async ({ page }) => {
    await seedManualPause();
    await open(page, "owner", "/");
    const banner = page.getByTestId("pause-banner").filter(vis);
    await expect(banner).toBeVisible();
    const box = await banner.boundingBox();
    const viewport = page.viewportSize();
    expect(box).not.toBeNull();
    if (box && viewport) expect(box.x + box.width).toBeLessThanOrEqual(viewport.width + 1);
  });
});
