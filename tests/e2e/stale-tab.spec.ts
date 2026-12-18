import { randomUUID } from "node:crypto";
import { devices, type Browser, type BrowserContext, type Page } from "@playwright/test";
import { expect, test } from "./fixtures";
import { hydrated, signInWithForm } from "./helpers";
import { createMemberSessionCreds, serviceClient } from "./world";

/**
 * Q76 / Q82: a page left open after switching business in another tab must never write into the other business. Two pages in
 * ONE browser context are two tabs (they share the cookie). Each test makes its own two synthetic businesses ("Demo Roofing"
 * and "Other Plumbing", one owner of both), proves the action works first (L-086), then repeats it from the stale tab and
 * counts rows in the other business (L-008). Desktop project only: the phone width has its own test.
 */
const SENTENCE = "Not saved. You switched business in another tab, so this page is out of date. Reload this page to continue.";
const vis = { visible: true } as const;

const shared: { userId: string; state: Awaited<ReturnType<BrowserContext["storageState"]>> | null } = { userId: "", state: null };
const created: string[] = [];

function db() {
  if (!process.env.NEXT_PUBLIC_SUPABASE_URL) process.loadEnvFile(".env.local");
  return serviceClient();
}

test.beforeEach(({}, info) => test.skip(info.project.name !== "desktop", "one project is enough for two tabs"));

test.beforeAll(async ({ browser }, info) => {
  if (info.project.name !== "desktop") return;
  const creds = await createMemberSessionCreds(db(), (await makeBusiness("Seed Business")).id, "owner", "Two Business Owner");
  shared.userId = creds.userId;
  const context = await browser.newContext({ baseURL: info.project.use.baseURL });
  await signInWithForm(await context.newPage(), creds);
  shared.state = await context.storageState();
  await context.close();
});

test.afterAll(async () => {
  // Rows that carry audit entries cannot be deleted: take the person out of the businesses instead (unique names keep reruns apart).
  if (created.length) await db().from("memberships").update({ active: false }).in("tenant_id", created);
  for (const id of created) await db().from("tenants").delete().eq("id", id);
});

async function makeBusiness(name: string) {
  const { data, error } = await db()
    .from("tenants")
    .insert({ slug: `stale-${randomUUID().slice(0, 8)}`, name, status: "active", timezone: "America/New_York" })
    .select("id")
    .single();
  if (error) throw new Error(`could not seed a business: ${error.message}`);
  created.push(data.id as string);
  return { id: data.id as string, name };
}

/** Demo Roofing and Other Plumbing, the shared person an owner of both, Demo open in the cookie. */
async function world() {
  const suffix = randomUUID().slice(0, 8);
  const demo = await makeBusiness(`Demo Roofing ${suffix}`);
  const other = await makeBusiness(`Other Plumbing ${suffix}`);
  for (const t of [demo, other]) {
    const { error } = await db().from("memberships").insert({ tenant_id: t.id, user_id: shared.userId, role: "owner" });
    if (error) throw new Error(`could not seed a membership: ${error.message}`);
  }
  return { suffix, demo, other };
}

async function tabs(browser: Browser, openId: string) {
  const context = await browser.newContext({ baseURL: test.info().project.use.baseURL, storageState: shared.state! });
  await context.addCookies([{ name: "active_tenant", value: openId, domain: "localhost", path: "/", httpOnly: true, secure: true, sameSite: "Lax" }]);
  return { context, a: await context.newPage(), b: await context.newPage() };
}

/** Tab B switches business through the header switcher (the real way). */
async function switchTo(b: Page, name: string) {
  await b.goto("/");
  const switcher = b.getByTestId("tenant-switcher");
  await hydrated(b, switcher);
  await switcher.click();
  await b.getByRole("menuitem", { name }).click();
  await expect(switcher).toContainText(name);
}

const count = async (table: string, tenantId: string) => {
  const { count: n, error } = await db().from(table).select("*", { count: "exact", head: true }).eq("tenant_id", tenantId);
  if (error) throw new Error(`${table}: ${error.message}`);
  return n ?? 0;
};

async function addPrice(page: Page, name: string, from: string, to: string) {
  await page.getByRole("button", { name: "Add a price" }).click();
  await page.getByLabel("Service", { exact: true }).fill(name);
  await page.getByLabel("From ($)", { exact: true }).fill(from);
  await page.getByLabel("To ($)", { exact: true }).fill(to);
  await page.getByRole("button", { name: "Save draft" }).last().click();
}

async function openReceptionist(page: Page) {
  await page.goto("/settings/receptionist");
  await page.waitForFunction(() =>
    [...document.querySelectorAll('[data-testid="faq-section"] button')].some((b) => Object.keys(b).some((k) => k.startsWith("__reactProps$"))),
  );
}

const hoursForm = async (page: Page) => {
  await page.waitForFunction(() => {
    const form = document.querySelector('[data-testid="sched-hours"] form');
    return form !== null && Object.keys(form).some((k) => k.startsWith("__reactProps$"));
  });
};
const monday = (page: Page, which: "opens" | "closes") => page.getByTestId("hours-Monday").filter(vis).getByLabel(`Monday ${which}`).filter(vis);

test("price draft from a stale tab is refused and the typed text stays", async ({ browser }) => {
  const { demo, other } = await world();
  const { a, b, context } = await tabs(browser, demo.id);
  await openReceptionist(a);
  await addPrice(a, "Control price", "100", "200");
  await expect(a.getByText("Saved as a draft. It is not quoted until an owner approves it.")).toBeVisible();
  expect(await count("pricing_rules", demo.id)).toBe(1);

  await switchTo(b, other.name);
  await addPrice(a, "Stale chimney flashing", "300", "500");
  await expect(a.getByText(SENTENCE)).toBeVisible();
  await expect(a.getByLabel("From ($)", { exact: true })).toHaveValue("300");
  await expect(a.getByLabel("To ($)", { exact: true })).toHaveValue("500");
  expect(await count("pricing_rules", other.id)).toBe(0);
  expect(await count("pricing_rules", demo.id)).toBe(1);
  await context.close();
});

test("hours from a stale tab are refused", async ({ browser }) => {
  const { demo, other } = await world();
  const { a, b, context } = await tabs(browser, demo.id);
  await a.goto("/settings/scheduling");
  await hoursForm(a);
  await a.getByRole("button", { name: "Standard hours: Monday to Friday, 8 am to 5 pm" }).click();
  await expect(a.getByRole("status").getByText("Standard hours saved.").filter(vis)).toBeVisible();
  expect(await count("business_hours", demo.id)).toBe(5);

  await switchTo(b, other.name);
  await monday(a, "opens").fill("07:00");
  await a.getByRole("button", { name: "Save hours" }).click();
  await expect(a.getByText(SENTENCE).filter(vis)).toBeVisible();
  expect(await count("business_hours", other.id)).toBe(0);
  expect(await count("business_hours", demo.id)).toBe(5);
  await context.close();
});

async function invite(page: Page, email: string) {
  await page.getByRole("button", { name: "Invite someone" }).click();
  const dialog = page.getByRole("dialog");
  await dialog.getByLabel("Email address").fill(email);
  await dialog.getByLabel("Role").selectOption("manager");
  await dialog.getByRole("button", { name: "Send invite" }).click();
}

test("team invite from a stale tab is refused", async ({ browser }) => {
  const { demo, other, suffix } = await world();
  const { a, b, context } = await tabs(browser, demo.id);
  await a.goto("/settings/team");
  await hydrated(a, a.getByRole("button", { name: "Invite someone" }));
  await invite(a, `control-${suffix}@synthetic.test`);
  await expect(a.getByRole("status").getByText(/Invite saved\./)).toBeVisible();
  expect(await count("invitations", demo.id)).toBe(1);

  await switchTo(b, other.name);
  await invite(a, `stale-${suffix}@synthetic.test`);
  await expect(a.getByText(SENTENCE)).toBeVisible();
  expect(await count("invitations", other.id)).toBe(0);
  expect(await count("invitations", demo.id)).toBe(1);
  await context.close();
});

// Q95 B1. Case list: who is told = the person in the stale tab; status = the page shows a note and no data, never the other business's
// page under this header; retry = the page refreshes itself once and a Reload button is there if that does not arrive; expiry = n/a (the
// cookie has none); failure = the refresh never arrives (held here), so the note stays and nothing of the other business shows; empty
// input = a header with no business id compares nothing (unit-tested); every page uses TenantStamp, so the check is in one place.
test("a soft navigation in a stale tab never shows one business's page under the other's header", async ({ browser }) => {
  const { demo, other } = await world();
  const { error } = await db().from("business_hours").insert({ tenant_id: other.id, weekday: 2, opens: "06:00", closes: "13:00" });
  if (error) throw new Error(error.message);
  const { a, b, context } = await tabs(browser, demo.id);
  await a.goto("/settings/business");
  await hydrated(a, a.getByRole("link", { name: "Scheduling" }).first());
  await expect(a.getByTestId("tenant-switcher")).toContainText(demo.name);

  await switchTo(b, other.name);
  // Let the navigation through but hold the page's own refresh, so the in-between state stays on screen to be looked at.
  let navDone = false;
  await a.route(
    (u) => u.searchParams.has("_rsc"),
    async (route) => {
      const h = route.request().headers();
      if (h["next-router-prefetch"] || h["next-router-segment-prefetch"]) return route.continue();
      if (!navDone) {
        navDone = true;
        return route.continue();
      }
      // never answered
    },
  );
  await a.getByRole("link", { name: "Scheduling" }).filter(vis).first().click();
  const note = a.getByTestId("stale-shell");
  await expect(note).toBeVisible();
  await expect(note).toContainText("You switched business in another tab. This page is updating.");
  // Nothing of Other Plumbing's data sits under the Demo Roofing header.
  await expect(a.getByTestId("tenant-switcher")).toContainText(demo.name);
  await expect(a.getByTestId("hours-Tuesday")).toHaveCount(0);
  await a.unroute((u) => u.searchParams.has("_rsc"));
  await a.getByRole("button", { name: "Reload this page" }).click();
  await expect(a.getByTestId("tenant-switcher")).toContainText(other.name);
  await hoursForm(a);
  await expect(a.getByTestId("hours-Tuesday").filter(vis).getByLabel("Tuesday opens").filter(vis)).toHaveValue("06:00");
  await context.close();
});

test("a soft navigation in a stale tab updates itself to the open business", async ({ browser }) => {
  const { demo, other } = await world();
  const { a, b, context } = await tabs(browser, demo.id);
  await a.goto("/settings/business");
  await hydrated(a, a.getByRole("link", { name: "Scheduling" }).first());
  await switchTo(b, other.name);
  await a.getByRole("link", { name: "Scheduling" }).filter(vis).first().click();
  await expect(a.getByTestId("tenant-switcher")).toContainText(other.name, { timeout: 15_000 });
  // L-034: a streamed page can keep a hidden copy of what it first showed, so only the visible note counts.
  await expect(a.getByTestId("stale-shell").filter(vis)).toHaveCount(0);
  await expect(a.getByTestId("sched-hours").filter(vis)).toBeVisible();
  await context.close();
});

test("A-B-A soft navigation cannot write one business's hours into the other", async ({ browser }) => {
  const { demo, other } = await world();
  const { error } = await db().from("business_hours").insert({ tenant_id: other.id, weekday: 2, opens: "06:00", closes: "13:00" });
  if (error) throw new Error(error.message);
  const { a, b, context } = await tabs(browser, demo.id);
  await a.goto("/settings/business");
  await hydrated(a, a.getByRole("link", { name: "Scheduling" }).first());

  await switchTo(b, other.name);
  // A moves inside the app (a soft navigation, the layout stays mounted): it now shows Other Plumbing's week.
  await a.getByRole("link", { name: "Scheduling" }).filter(vis).first().click();
  await hoursForm(a);
  await expect(a.getByTestId("hours-Tuesday").filter(vis).getByLabel("Tuesday opens").filter(vis)).toHaveValue("06:00");
  await switchTo(b, demo.name);
  await a.getByTestId("hours-Monday").filter(vis).getByRole("checkbox").check();
  await monday(a, "opens").fill("07:00");
  await monday(a, "closes").fill("12:00");
  await a.getByRole("button", { name: "Save hours" }).click();
  await expect(a.getByText(SENTENCE).filter(vis)).toBeVisible();
  expect(await count("business_hours", demo.id)).toBe(0);
  expect(await count("business_hours", other.id)).toBe(1);
  await context.close();
});

test("a refresh into another business remounts the open form", async ({ browser }) => {
  const { demo, other } = await world();
  const { a, b, context } = await tabs(browser, demo.id);
  await a.goto("/customers?filter=all");
  const add = a.getByRole("button", { name: "Add customer" });
  await hydrated(a, add);
  await add.click();
  const dialog = a.getByRole("dialog");
  await dialog.getByLabel("Name").fill("Typed under Demo Roofing");
  await expect(dialog.getByLabel("Name")).toHaveValue("Typed under Demo Roofing");

  await switchTo(b, other.name);
  // The tab becomes visible again: the screen asks the server for fresh data (ScreenRefresh), which is now Other Plumbing's.
  await a.evaluate(() => document.dispatchEvent(new Event("visibilitychange")));
  await expect(a.getByTestId("tenant-switcher")).toContainText(other.name);
  await expect(dialog).toHaveCount(0);
  await context.close();
});

test("single-business owner saves price, hours and invite unchanged", async ({ browser }) => {
  const suffix = randomUUID().slice(0, 8);
  const solo = await makeBusiness(`Solo Roofing ${suffix}`);
  const creds = await createMemberSessionCreds(db(), solo.id, "owner", "Solo Owner");
  const context = await browser.newContext({ baseURL: test.info().project.use.baseURL });
  const a = await context.newPage();
  await signInWithForm(a, creds);
  await openReceptionist(a);
  await addPrice(a, "Solo price", "100", "200");
  await expect(a.getByText("Saved as a draft. It is not quoted until an owner approves it.")).toBeVisible();
  expect(await count("pricing_rules", solo.id)).toBe(1);
  await a.goto("/settings/scheduling");
  await hoursForm(a);
  await a.getByRole("button", { name: "Standard hours: Monday to Friday, 8 am to 5 pm" }).click();
  await expect(a.getByRole("status").getByText("Standard hours saved.").filter(vis)).toBeVisible();
  expect(await count("business_hours", solo.id)).toBe(5);
  await a.goto("/settings/team");
  await hydrated(a, a.getByRole("button", { name: "Invite someone" }));
  await invite(a, `solo-${suffix}@synthetic.test`);
  await expect(a.getByRole("status").getByText(/Invite saved\./)).toBeVisible();
  expect(await count("invitations", solo.id)).toBe(1);
  await expect(a.getByText(SENTENCE)).toHaveCount(0);
  await context.close();
});

test("Q82: two businesses at 360px: no horizontal scroll and the bottom nav is visible", async ({ browser }) => {
  const { demo } = await world();
  const context = await browser.newContext({
    ...devices["Pixel 7"],
    viewport: { width: 360, height: 740 },
    baseURL: test.info().project.use.baseURL,
    storageState: shared.state!,
  });
  await context.addCookies([{ name: "active_tenant", value: demo.id, domain: "localhost", path: "/", httpOnly: true, secure: true, sameSite: "Lax" }]);
  const page = await context.newPage();
  await page.goto("/");
  await hydrated(page, page.getByTestId("tenant-switcher"));
  const m = await page.evaluate(() => ({ inner: window.innerWidth, scroll: document.documentElement.scrollWidth, height: window.innerHeight }));
  expect(m.inner).toBe(360);
  expect(m.scroll).toBeLessThanOrEqual(360);
  const nav = await page.getByRole("navigation", { name: "Primary" }).boundingBox();
  expect(nav!.y + nav!.height).toBeLessThanOrEqual(m.height + 1);
  await test.info().attach("q82-360px", { body: await page.screenshot(), contentType: "image/png" });
  await context.close();
});
