import { randomUUID } from "node:crypto";
import { expect, test, type Page } from "@playwright/test";
import { resetFollowUp, signIn, signInWithForm } from "./helpers";
import { createMemberSessionCreds, createTenant, loadWorld, serviceClient } from "./world";

/** A3: Today, Calls and Customers refresh themselves when the tab is visible again and every 60 seconds while visible. */
const world = loadWorld();
type Project = "desktop" | "mobile";
const own = (info: { project: { name: string } }) => world.refreshCallIds[info.project.name as Project];
const visible = { visible: true } as const;
const toast = (page: Page) => page.getByRole("status");
const UPDATED = /^Updated \d{1,2}:\d{2}\s?(AM|PM)$/;

test.beforeEach(async ({ page }, info) => {
  await resetFollowUp(own(info));
  await signIn(page, world.ownerA);
});

/** Counts page-data (RSC) requests the app makes from now on. */
function countRefreshes(page: Page) {
  const seen = { n: 0 };
  page.on("request", (r) => {
    if (r.method() === "GET" && r.headers()["rsc"] === "1") seen.n += 1;
  });
  return seen;
}

/** Makes the page believe the tab is hidden or visible, and tells it. */
const setVisibility = (page: Page, state: "hidden" | "visible") =>
  page.evaluate((s) => {
    Object.defineProperty(document, "visibilityState", { configurable: true, get: () => s });
    document.dispatchEvent(new Event("visibilitychange"));
  }, state);

async function waitForTimers(page: Page) {
  // The component's effect has run once the update line exists and the page has settled.
  await expect(page.locator("[data-screen-updated]").filter(visible)).toHaveText(UPDATED);
  await page.waitForLoadState("networkidle");
}

test("Today shows when it was updated and picks up changes by itself every 60 seconds while visible", async ({ page }, info) => {
  await page.clock.install();
  await page.goto("/");
  await waitForTimers(page);
  const id = own(info);
  await expect(page.locator(`[data-queue-card="${id}"]`).filter(visible)).toBeVisible();
  // Someone else (or the phone side) finishes this call: the card must leave without any click here.
  await serviceClient().from("calls").update({ follow_up_status: "done" }).eq("id", id);
  // A refresh that finds another one still running waits for the next minute, so keep the clock moving.
  await expect.poll(async () => {
    await page.clock.runFor(61_000);
    return page.locator(`[data-queue-card="${id}"]`).filter(visible).count();
  }).toBe(0);
  await expect(page.locator("[data-screen-updated]").filter(visible)).toHaveText(UPDATED);
});

test("a hidden tab never refreshes; becoming visible refreshes at once", async ({ page }) => {
  await page.clock.install();
  await page.goto("/");
  await waitForTimers(page);
  await setVisibility(page, "hidden");
  const seen = countRefreshes(page);
  await page.clock.runFor(3 * 60_000);
  await page.waitForTimeout(500);
  expect(seen.n).toBe(0);
  const req = page.waitForRequest((r) => r.method() === "GET" && r.headers()["rsc"] === "1");
  await setVisibility(page, "visible");
  await req;
  // Visible again: the 60 second timer runs once more.
  const before = seen.n;
  await expect.poll(async () => {
    await page.clock.runFor(61_000);
    return seen.n;
  }).toBeGreaterThan(before);
});

async function refreshNow(page: Page) {
  const req = page.waitForRequest((r) => r.method() === "GET" && r.headers()["rsc"] === "1");
  await setVisibility(page, "hidden");
  await setVisibility(page, "visible");
  await req;
  await page.waitForLoadState("networkidle");
  await page.clock.runFor(61_000);
  await page.waitForLoadState("networkidle");
}

test("a refresh never discards text typed in the search box", async ({ page }) => {
  await page.clock.install();
  await page.goto("/");
  await waitForTimers(page);
  const search = page.getByLabel("Search by caller number").filter(visible);
  await search.fill("555 0199");
  await refreshNow(page);
  await expect(search).toHaveValue("555 0199");
});

test("a refresh never closes an open form in the call pane", async ({ page }, info) => {
  await page.clock.install();
  await page.goto(`/?call=${own(info)}`);
  await waitForTimers(page);
  const details = page.getByRole("region", { name: "Call details" });
  await details.getByRole("button", { name: "Report a problem with this call" }).click();
  const form = details.getByRole("group", { name: "What went wrong with this call" });
  await expect(form).toBeVisible();
  await refreshNow(page);
  await expect(form).toBeVisible();
});

test("Calls and Customers show the update line and keep typed text through a refresh", async ({ page }) => {
  await page.clock.install();
  for (const [url, label] of [["/calls", "Name or number"], ["/customers", "Name or number"]] as const) {
    await page.goto(url);
    await waitForTimers(page);
    const input = page.getByLabel(label).filter(visible);
    await input.fill("typing");
    const req = page.waitForRequest((r) => r.method() === "GET" && r.headers()["rsc"] === "1");
    await setVisibility(page, "hidden");
    await setVisibility(page, "visible");
    await req;
    await page.waitForLoadState("networkidle");
    await expect(input).toHaveValue("typing");
    await expect(page.locator("[data-screen-updated]").filter(visible)).toHaveText(UPDATED);
  }
});

test("reduced motion: a refresh still works and nothing waits on an animation", async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.goto("/");
  await waitForTimers(page);
  const req = page.waitForRequest((r) => r.method() === "GET" && r.headers()["rsc"] === "1");
  await setVisibility(page, "hidden");
  await setVisibility(page, "visible");
  await req;
  await expect(page.locator("[data-screen-updated]").filter(visible)).toHaveText(UPDATED);
});

/** A business of its own, so a call that arrives mid-test is the newest call on Today and no other spec sees it. */
async function ownBusiness(minutesAgo: number) {
  const db = serviceClient();
  const tenant = await createTenant(db, "alpha");
  const creds = await createMemberSessionCreds(db, tenant.tenantId, "owner", "Pin Owner");
  const call = async (phone: string, ago: number) => {
    const { data, error } = await db
      .from("calls")
      .insert({
        tenant_id: tenant.tenantId,
        provider_conversation_id: `e2e-pin-${randomUUID()}`,
        caller_e164: phone,
        status: "completed",
        disposition: "unknown",
        follow_up_status: "none",
        summary: "Synthetic call for the pinned pane check.",
        started_at: new Date(Date.now() - ago * 60_000).toISOString(),
      })
      .select("id")
      .single();
    if (error) throw new Error(`could not seed a call: ${error.message}`);
    return data.id as string;
  };
  return { db, creds, call, first: await call("+15550100431", minutesAgo) };
}

test("R1: a refresh never changes the call the pane shows, even when a newer call arrives on top", async ({ page }, info) => {
  test.skip(info.project.name !== "desktop", "the pane only sits beside the list on a wide screen; the phone check is next");
  const { db, creds, call, first: a } = await ownBusiness(10);
  await signInWithForm(page, creds);
  await page.clock.install();
  await page.goto("/");
  await waitForTimers(page);
  const details = page.getByRole("region", { name: "Call details" });
  await expect(details.locator("[data-call-id]").filter(visible)).toHaveAttribute("data-call-id", a);
  await details.getByRole("button", { name: "Report a problem with this call" }).click();
  const form = details.getByRole("group", { name: "What went wrong with this call" });
  await expect(form).toBeVisible();
  // The pane has no text box (the reasons are buttons), so the typed text is the search box beside it.
  const search = page.getByLabel("Search by caller number").filter(visible);
  await search.fill("555 0199");

  // A newer call arrives and a refresh runs.
  const b = await call("+15550100432", 0);
  await refreshNow(page);
  await expect(page.locator(`[data-queue-card="${b}"]`).filter(visible)).toBeVisible();

  await expect(details.locator("[data-call-id]").filter(visible)).toHaveAttribute("data-call-id", a);
  await expect(form).toBeVisible();
  await expect(search).toHaveValue("555 0199");
  // The URL records the choice, and it is not the parameter that opens the detail on a phone.
  await expect(page).toHaveURL(new RegExp(`pane=${a}`));
  expect(new URL(page.url()).searchParams.get("call")).toBeNull();

  // Done in the pane marks A, never B.
  await details.getByRole("button", { name: "Mark done" }).click();
  await expect(toast(page)).toContainText("Marked done.");
  const { data } = await db.from("calls").select("id, follow_up_status").in("id", [a, b]);
  expect(Object.fromEntries((data ?? []).map((r) => [r.id, r.follow_up_status]))).toEqual({ [a]: "done", [b]: "none" });
});

test("R1: remembering the call in the URL does not open the detail view on a phone", async ({ page }, info) => {
  test.skip(info.project.name !== "mobile", "a phone-width check");
  const { creds, first: a } = await ownBusiness(10);
  await signInWithForm(page, creds);
  await page.goto("/");
  await expect(page.locator(`[data-queue-card="${a}"]`).filter(visible)).toBeVisible();
  await expect(page).toHaveURL(new RegExp(`pane=${a}`));
  expect(new URL(page.url()).searchParams.get("call")).toBeNull();
  // Still the list, not the detail: the card is on screen and the pane is not.
  await expect(page.locator(`[data-queue-card="${a}"]`).filter(visible)).toBeVisible();
  await expect(page.getByRole("region", { name: "Call details" })).toBeHidden();
  await expect(page.getByRole("link", { name: "Back to Today" })).toBeHidden();
});
