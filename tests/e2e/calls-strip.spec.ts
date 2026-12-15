/**
 * S6 B5: the Last 7 days strip and the calls CSV. Each Playwright project seeds its own business (L-006, L-026) so the
 * counts below are exact and never shared. Three people sign in per project (owner, manager, staff).
 */
import { readFileSync } from "node:fs";
import { expect, test, type Page } from "@playwright/test";
import { randomUUID } from "node:crypto";
import { expectNoSeriousA11yViolations, signIn } from "./helpers";
import { createMemberSessionCreds, createTenant, serviceClient } from "./world";

const DAY = 86_400_000;
const visible = { visible: true } as const;

interface Seed {
  tenantId: string;
  owner: { email: string; password: string; userId: string };
  manager: { email: string; password: string; userId: string };
  staff: { email: string; password: string; userId: string };
}
const seeds = new Map<string, Seed>();
const ownIds: { tenantId: string; users: string[] }[] = [];

test.beforeAll(async () => {
  const info = test.info();
  if (!process.env.NEXT_PUBLIC_SUPABASE_URL) process.loadEnvFile(".env.local");
  const db = serviceClient();
  const t = await createTenant(db, "alpha");
  const owner = await createMemberSessionCreds(db, t.tenantId, "owner", "Olga Owner");
  const manager = await createMemberSessionCreds(db, t.tenantId, "manager", "Mo Manager");
  const staff = await createMemberSessionCreds(db, t.tenantId, "staff", "Sid Staff");
  ownIds.push({ tenantId: t.tenantId, users: [owner.userId, manager.userId, staff.userId] });
  const call = async (n: number, over: Record<string, unknown>) => {
    const { data, error } = await db
      .from("calls")
      .insert({
        tenant_id: t.tenantId,
        provider_conversation_id: `e2e-strip-${randomUUID()}`,
        caller_e164: `+155501970${String(n).padStart(2, "0")}`,
        status: "completed",
        disposition: "info_only",
        follow_up_status: "none",
        summary: "SYNTHETIC-SUMMARY-WORDS",
        started_at: new Date(Date.now() - 2 * 3_600_000 - n * 60_000).toISOString(),
        ...over,
      })
      .select("id")
      .single();
    if (error) throw new Error(`could not seed a call: ${error.message}`);
    return data.id as string;
  };
  // In the window: answered = 6 (booked 2, lead 2, callback 1, info done 1); need you = 3; done = 4 (booked 2, info done, spam).
  const booked1 = await call(1, { disposition: "booked" });
  await call(2, { disposition: "booked" });
  await call(3, { disposition: "lead_captured" });
  await call(4, { disposition: "lead_captured" });
  await call(5, { disposition: "callback_requested" });
  await call(6, { disposition: "info_only", follow_up_status: "done" });
  await call(7, { disposition: "spam" });
  // Outside the window: counted nowhere on the strip.
  await call(8, { disposition: "lead_captured", started_at: new Date(Date.now() - 9 * DAY).toISOString() });

  const contact = await db.from("contacts").insert({ tenant_id: t.tenantId, name: "Strip Caller (synthetic)", phone_e164: "+15550197999" }).select("id").single();
  if (contact.error) throw new Error(`could not seed a customer: ${contact.error.message}`);
  const jobs = await db.from("leads").insert([
    { tenant_id: t.tenantId, contact_id: contact.data.id, source_call_id: booked1, stage: "new" },
    { tenant_id: t.tenantId, contact_id: contact.data.id, source_call_id: booked1, stage: "contacted" },
  ]);
  if (jobs.error) throw new Error(`could not seed jobs: ${jobs.error.message}`);
  const staffRow = await db.from("staff").insert({ tenant_id: t.tenantId, name: "Strip Staff (synthetic)" }).select("id").single();
  const typeRow = await db.from("appointment_types").insert({ tenant_id: t.tenantId, name: "Strip visit", duration_minutes: 60 }).select("id").single();
  if (staffRow.error || typeRow.error) throw new Error("could not seed a visit type");
  const start = new Date(Date.now() + 40 * DAY);
  const visit = await db.from("appointments").insert({
    tenant_id: t.tenantId,
    staff_id: staffRow.data.id,
    appointment_type_id: typeRow.data.id,
    starts_at: start.toISOString(),
    ends_at: new Date(start.getTime() + 3_600_000).toISOString(),
    block_start: start.toISOString(),
    block_end: new Date(start.getTime() + 3_600_000).toISOString(),
    status: "confirmed",
    created_by_kind: "receptionist",
    source_call_id: booked1,
  }).select("id").single();
  if (visit.error) throw new Error(`could not seed a visit: ${visit.error.message}`);
  // "Visits booked" counts visits the receptionist confirmed: the audit row the confirm step writes is the proof.
  const proof = await db.from("audit_log").insert({ tenant_id: t.tenantId, actor_kind: "service", action: "appointment.confirmed", resource_type: "appointment", resource_id: visit.data.id });
  if (proof.error) throw new Error(`could not seed the booking proof: ${proof.error.message}`);
  seeds.set(info.project.name, { tenantId: t.tenantId, owner, manager, staff });
});

test.afterAll(async () => {
  const db = serviceClient();
  for (const s of ownIds) {
    await db.from("tenants").delete().eq("id", s.tenantId); // refused once an export wrote its audit row: the rows are append-only
    for (const id of s.users) await db.auth.admin.deleteUser(id);
  }
});

const seed = (info: { project: { name: string } }) => seeds.get(info.project.name)!;
/** Rows of the list on screen, whichever layout shows (the table is hidden on a phone, the cards on a desktop). */
const listRows = (page: Page) => page.locator('main a[href^="/calls/"]').filter(visible);
const tile = (page: Page, key: string) => page.getByTestId(`last7-${key}`).filter(visible);
const tileCount = async (page: Page, key: string) => Number((await tile(page, key).locator("span").first().innerText()).trim());

test("the strip counts, each link opens a list with the same number, and the export downloads", async ({ page }, info) => {
  await signIn(page, seed(info).owner);
  await page.goto("/calls");
  await expect(page.getByRole("heading", { name: "Calls" })).toBeVisible();
  const strip = page.getByTestId("last7-strip").filter(visible);
  await expect(strip.getByRole("heading", { name: "Last 7 days" })).toBeVisible();
  await expect(strip).toContainText("Eastern time.");
  await expect(strip).not.toContainText("%");

  // Five counts, in the seeded numbers.
  expect(await tileCount(page, "answered")).toBe(6);
  expect(await tileCount(page, "needs")).toBe(3);
  expect(await tileCount(page, "done")).toBe(4);
  expect(await tileCount(page, "jobs")).toBe(2);
  expect(await tileCount(page, "visits")).toBe(1);
  await expect(strip.getByText("jobs from calls")).toBeVisible();
  await expect(strip.getByText("visits booked")).toBeVisible();
  // Jobs and visits are plain numbers: there is no list with the same filter, so there is nothing to click.
  await expect(strip.getByRole("link")).toHaveCount(3);
  await expectNoSeriousA11yViolations(page);

  // Phone: nothing pushes the page sideways.
  if (info.project.name === "mobile") {
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
    expect(overflow).toBeLessThanOrEqual(0);
  }

  // Each link opens the list that shows exactly that many rows.
  for (const [key, href, expected] of [
    ["answered", /\/calls\?since=7d$/, 6],
    ["needs", /\/calls\?outcome=needs&since=7d$/, 3],
    ["done", /\/calls\?outcome=done&since=7d$/, 4],
  ] as const) {
    await page.goto("/calls");
    await tile(page, key).click();
    await expect(page).toHaveURL(href);
    await expect(page.getByTestId("since-line").filter(visible)).toContainText("from the last 7 days");
    await expect(listRows(page)).toHaveCount(expected);
  }
  // On the answered list no chip claims "All calls", and the other chips keep the window.
  await page.goto("/calls?since=7d");
  const chips = page.getByRole("navigation", { name: "Filter calls by outcome" });
  await expect(chips.locator("[aria-current=page]")).toHaveCount(0);
  await expect(chips.getByRole("link", { name: "Needs you" })).toHaveAttribute("href", /outcome=needs&since=7d/);
  await expect(chips.getByRole("link", { name: "All calls" })).toHaveAttribute("href", "/calls");
  await expect(page.getByTestId("last7-strip").filter(visible)).toContainText("Done includes calls marked as spam.");
  await page.goto("/calls?outcome=done&since=7d");
  // The done chip is on the filter row, and Show all time leaves the window.
  await expect(page.getByRole("navigation", { name: "Filter calls by outcome" }).getByRole("link", { name: "Done" })).toHaveAttribute("aria-current", "page");
  await page.getByRole("link", { name: "Show all time" }).click();
  await expect(page).toHaveURL(/\/calls\?outcome=done$/);
  await expect(listRows(page)).toHaveCount(4); // the same four: nothing done sits outside the window here

  // Export: the dialog says what is in the file, the download is a CSV of the current view.
  await page.goto("/calls?outcome=needs&since=7d");
  await page.getByRole("button", { name: "Export" }).click();
  const dialog = page.getByRole("dialog", { name: "Export calls" });
  await expect(dialog).toBeVisible();
  await expect(dialog).toContainText("Transcripts, recordings and summaries are not included.");
  await expect(dialog).toContainText("Eastern time");
  await expectNoSeriousA11yViolations(page);
  const [download] = await Promise.all([page.waitForEvent("download"), dialog.getByRole("button", { name: "Download CSV" }).click()]);
  expect(download.suggestedFilename()).toMatch(/^calls-\d{4}-\d{2}-\d{2}\.csv$/);
  const csv = readFileSync(await download.path(), "utf8");
  const lines = csv.trim().split("\r\n");
  expect(lines[0]).toBe("Call time (America/New_York),Caller,Outcome,Status,Follow-up,Duration (seconds)");
  expect(lines).toHaveLength(1 + 3); // the three calls that need you in the window
  expect(csv).not.toContain("SYNTHETIC-SUMMARY-WORDS");
  expect(csv).toMatch(/\(555\) 019-70\d\d/);
  await expect(dialog).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Export" })).toBeFocused();
});

test("a manager sees the strip and the export button", async ({ page }, info) => {
  await signIn(page, seed(info).manager);
  await page.goto("/calls");
  await expect(page.getByTestId("last7-strip").filter(visible)).toBeVisible();
  expect(await tileCount(page, "answered")).toBe(6);
  await expect(page.getByRole("button", { name: "Export" })).toBeVisible();
});

test("staff see neither the strip nor the export button, and the export route refuses them", async ({ page }, info) => {
  await signIn(page, seed(info).staff);
  await page.goto("/calls");
  await expect(page.getByRole("heading", { name: "Calls" })).toBeVisible();
  await expect(page.getByRole("navigation", { name: "Filter calls by outcome" })).toBeVisible();
  await expect(page.getByTestId("last7-strip")).toHaveCount(0);
  await expect(page.getByText("Last 7 days")).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Export" })).toHaveCount(0);
  const res = await page.request.get("/api/exports/calls");
  expect(res.status()).toBe(403);
  expect(await res.text()).not.toContain("(555)");
});
