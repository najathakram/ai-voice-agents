import { randomUUID } from "node:crypto";
import { expect, test, type Page } from "@playwright/test";
import { resetFollowUp, signIn, signInWithForm } from "./helpers";
import { createMemberSessionCreds, createTenant, loadWorld, serviceClient } from "./world";

/**
 * The Today detail pane must never show a different call than the one the URL and the highlighted card name.
 * These tests make the server slow on purpose (route interception) so the order of events is the same on every run,
 * whatever the machine load.
 */
const world = loadWorld();
type Project = "desktop" | "mobile";
const own = (info: { project: { name: string } }) => world.raceCallIds[info.project.name as Project];
const visible = { visible: true } as const;
const toast = (page: Page) => page.getByRole("status");
const tabLink = (page: Page, name: RegExp) => page.getByRole("navigation", { name: "Show calls" }).getByRole("link", { name });

// The auto-picked test signs in to a business of its own.
test.beforeEach(async ({ page }, info) => {
  if (info.title.startsWith("the auto-picked")) return;
  await resetFollowUp(own(info));
  await signIn(page, world.ownerA);
});

interface Snapshot {
  urlCall: string | null;
  selected: string | null;
  paneCall: string | null;
  paneFromLink: string | null;
  busy: string | null;
}

/** What the person sees right now: the URL, the highlighted card and the call the pane shows. */
async function snapshot(page: Page): Promise<Snapshot> {
  return page.evaluate(() => {
    const url = new URL(location.href);
    const current = document.querySelector<HTMLElement>('[data-queue-card] a[aria-current="true"]');
    const pane = document.querySelector<HTMLElement>('[role="region"][aria-label="Call details"]');
    // What the person can see: anything inside a [hidden] wrapper (the previous call, kept for later) does not count.
    const shown = (sel: string) => [...(pane?.querySelectorAll<HTMLElement>(sel) ?? [])].find((el) => !el.closest("[hidden]"));
    const open = shown('a[href^="/calls/"]');
    return {
      urlCall: url.searchParams.get("call"),
      selected: current?.id.replace("queue-link-", "") ?? null,
      paneCall: shown("[data-call-id]")?.getAttribute("data-call-id") ?? null,
      paneFromLink: open?.getAttribute("href")?.replace("/calls/", "") ?? null,
      busy: pane?.getAttribute("aria-busy") ?? null,
    };
  });
}

/** Holds back every page data (RSC) request for `?call=` and every server action by `ms`. */
async function slowServer(page: Page, ms: number, what: { rsc?: boolean; action?: boolean }) {
  await page.route("**/*", async (route) => {
    const req = route.request();
    const headers = req.headers();
    const isAction = req.method() === "POST" && headers["next-action"] !== undefined;
    const isPageData = req.method() === "GET" && headers["rsc"] === "1" && req.url().includes("call=");
    if ((what.action && isAction) || (what.rsc && isPageData)) await new Promise((r) => setTimeout(r, ms));
    await route.continue();
  });
}

/** Samples the screen for `ms` and returns every moment the pane showed a call other than the one named by the URL or the card. */
async function watchForMismatch(page: Page, ms: number) {
  const bad: Snapshot[] = [];
  const end = Date.now() + ms;
  while (Date.now() < end) {
    const s = await snapshot(page);
    const shown = s.paneCall ?? s.paneFromLink;
    const named = s.urlCall ?? s.selected;
    if (shown && named && shown !== named) bad.push(s);
    await page.waitForTimeout(50);
  }
  return bad;
}

test("slow page data: the pane never shows another call than the one selected", async ({ page }, info) => {
  const id = own(info);
  await page.goto("/?tab=all");
  await expect(page.locator(`#queue-link-${id}`).filter(visible)).toBeVisible();
  await slowServer(page, 2500, { rsc: true });
  await page.locator(`#queue-link-${id}`).filter(visible).click();
  const bad = await watchForMismatch(page, 3500);
  expect(bad).toEqual([]);
  await expect(page).toHaveURL(new RegExp(`call=${id}`));
  await expect.poll(async () => (await snapshot(page)).paneCall).toBe(id);
});

test("done then handled then open: a late save never leaves the pane on another call", async ({ page }, info) => {
  const id = own(info);
  await page.goto("/");
  await page.locator(`[data-queue-card="${id}"]`).filter(visible).getByRole("button", { name: /^Mark call from .* done$/ }).click();
  await expect(toast(page)).toContainText("Marked done.");
  await slowServer(page, 1500, { rsc: true, action: true });
  await tabLink(page, /^Handled/).click();
  await expect(page).toHaveURL(/tab=handled/);
  await page.locator(`#queue-link-${id}`).filter(visible).click();
  const bad = await watchForMismatch(page, 4000);
  expect(bad).toEqual([]);
  await expect(page).toHaveURL(new RegExp(`call=${id}`));
  await expect.poll(async () => (await snapshot(page)).paneCall).toBe(id);
  const pane = page.getByRole("region", { name: "Call details" });
  await expect(pane.locator("[data-call-id]")).toHaveAttribute("data-call-id", id);
  await pane.getByRole("button", { name: "Reopen" }).click();
  await expect(toast(page)).toContainText("Moved to Needs you.");
});

test("the auto-picked call is marked done: the pane moves on and the URL no longer names it", async ({ page }) => {
  // Today picks the newest caller, so this test gets a business of its own with two callers: marking the pick done can
  // never change a call another spec is using (P36).
  const db = serviceClient();
  const tenant = await createTenant(db, "alpha");
  const call = async (phone: string, minutesAgo: number) => {
    const { data, error } = await db
      .from("calls")
      .insert({ tenant_id: tenant.tenantId, provider_conversation_id: `e2e-pick-${randomUUID()}`, status: "completed", disposition: "unknown", follow_up_status: "none", caller_e164: phone, summary: "Synthetic call.", started_at: new Date(Date.now() - minutesAgo * 60_000).toISOString() })
      .select("id")
      .single();
    if (error) throw error;
    return data.id as string;
  };
  await call("+15550108901", 30);
  const newest = await call("+15550108902", 5);
  await signInWithForm(page, await createMemberSessionCreds(db, tenant.tenantId, "owner", "Pick Owner"));
  await page.goto("/");
  await page.waitForLoadState("networkidle");
  const picked = (await snapshot(page)).selected;
  expect(picked, "Today picked the newest caller").toBe(newest);
  await page.locator(`[data-queue-card="${picked}"]`).filter(visible).getByRole("button", { name: /^Mark call from .* done$/ }).click();
  await expect(toast(page)).toContainText("Marked done.");
  await expect.poll(async () => page.url(), { message: "the URL must not name the finished call" }).not.toContain(picked!);
  await expect.poll(async () => (await snapshot(page)).paneCall, { message: "the pane must leave the finished call" }).not.toBe(picked);
  await toast(page).getByRole("button", { name: "Undo" }).click();
  await expect(toast(page)).toContainText("Put back.");
});
