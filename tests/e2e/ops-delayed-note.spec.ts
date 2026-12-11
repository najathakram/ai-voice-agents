import { mkdirSync } from "node:fs";
import { expect, test, type Page } from "@playwright/test";
import { expectNoSeriousA11yViolations, signIn } from "./helpers";
import { createMemberSessionCreds, createTenant, serviceClient } from "./world";

/**
 * S7: when the ops snapshot says Delayed for a business, Today and Calls show one plain line under "Updated" at phone
 * and desktop width; nothing at all when normal. The test owns a fresh business, so it never changes what other specs
 * see (a global Delayed row would show on every business).
 */
const WORDING = "New calls are taking longer than usual to show here.";
const OUT = "factory/evidence/screenshots/S7";
/** Images are written only when capturing evidence (CI uploads them). */
const CAPTURE = process.env.CAPTURE_EVIDENCE === "1";
const VIEWPORTS = [
  { name: "phone", width: 390, height: 844 },
  { name: "desktop", width: 1280, height: 900 },
] as const;
const visible = { visible: true } as const;

async function setDelayed(tenantId: string, delayed: boolean) {
  const db = serviceClient();
  if (!delayed) {
    const { error } = await db.from("ops_status").delete().eq("scope", `tenant:${tenantId}`);
    if (error) throw new Error(`could not clear the status: ${error.message}`);
    return;
  }
  const { error } = await db.from("ops_status").upsert(
    { scope: `tenant:${tenantId}`, tenant_id: tenantId, delayed: true, bad_streak: 2, good_streak: 0, since: new Date().toISOString() },
    { onConflict: "scope" },
  );
  if (error) throw new Error(`could not set the status: ${error.message}`);
}

async function noteState(page: Page, path: string, shown: boolean) {
  await page.goto(path);
  await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
  await expect(page.locator("[data-screen-updated]").filter(visible)).toBeVisible();
  const note = page.getByText(WORDING).filter(visible);
  if (shown) {
    await expect(note).toHaveCount(1);
    // Under the Updated line, in reading order, and not announced as a live region.
    const order = await page.evaluate(() => {
      const updated = document.querySelector("[data-screen-updated]:not([hidden])");
      const delayed = document.querySelector("[data-delayed-note]");
      return Boolean(updated && delayed && updated.compareDocumentPosition(delayed) & Node.DOCUMENT_POSITION_FOLLOWING);
    });
    expect(order).toBe(true);
    await expect(page.locator("[data-delayed-note]").filter(visible).locator("svg")).toHaveCount(1);
    await expect(page.locator("[data-delayed-note][aria-live], [data-delayed-note] [aria-live]")).toHaveCount(0);
  } else {
    await expect(note).toHaveCount(0);
  }
  // A tenant never sees a green "Up to date" or a "Not checked yet" on evidence we do not have.
  await expect(page.getByText(/up to date|not checked yet/i).filter(visible)).toHaveCount(0);
}

test("Delayed shows one line under Updated on Today and Calls, phone and desktop, axe clean; absent when normal", async ({ page }, info) => {
  test.skip(info.project.name !== "desktop", "sets its own phone and desktop widths and signs in once"); // tamper-ok: runs once, on the desktop project; it sets both widths itself
  test.setTimeout(180_000);
  const db = serviceClient();
  const tenant = await createTenant(db, "alpha");
  const owner = await createMemberSessionCreds(db, tenant.tenantId, "owner");
  if (CAPTURE) mkdirSync(OUT, { recursive: true });
  try {
    await signIn(page, owner);

    for (const vp of VIEWPORTS) {
      await page.setViewportSize({ width: vp.width, height: vp.height });
      await setDelayed(tenant.tenantId, false);
      for (const path of ["/", "/calls"]) await noteState(page, path, false);

      await setDelayed(tenant.tenantId, true);
      for (const [name, path] of [["today", "/"], ["calls", "/calls"]] as const) {
        await noteState(page, path, true);
        await expectNoSeriousA11yViolations(page);
        const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
        expect(overflow, `${name} at ${vp.width}px has horizontal overflow`).toBeLessThanOrEqual(0);
        if (CAPTURE) await page.screenshot({ path: `${OUT}/delayed-${name}-${vp.name}.png` });
      }
    }

    // Back to normal: the line is gone on the next load.
    await setDelayed(tenant.tenantId, false);
    for (const path of ["/", "/calls"]) await noteState(page, path, false);
  } finally {
    await setDelayed(tenant.tenantId, false);
  }
});
