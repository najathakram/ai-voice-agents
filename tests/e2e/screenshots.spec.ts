import { mkdirSync } from "node:fs";
import { expect, test, type Locator, type Page } from "@playwright/test";
import { resetFeedback, signIn } from "./helpers";
import { customerFacts, loadWorld } from "./world";

/** Evidence screenshots (SYNTHETIC data) at the docs/24 target widths. */
const world = loadWorld();
const WIDTHS = [360, 390, 430, 768, 1280, 1440] as const;
const OUT = "factory/evidence/screenshots/B02";
/** Overflow is asserted on every run; images are written only when capturing evidence. */
const CAPTURE = process.env.CAPTURE_EVIDENCE === "1";

test("capture today, calls and call detail at target widths", async ({ page }, info) => {
  test.skip(info.project.name !== "desktop", "screenshots run once");
  test.setTimeout(300_000); // 24 page loads (4 pages x 6 widths); 120 s was not enough with seven browsers on a shared machine
  if (CAPTURE) mkdirSync(OUT, { recursive: true });
  await signIn(page, world.ownerA);

  for (const width of WIDTHS) {
    await page.setViewportSize({ width, height: width < 768 ? 844 : 900 });
    for (const [name, path] of [["today", "/"], ["today-detail", `/?call=${world.aCallIds.desktop}`], ["calls", "/calls"], ["call-detail", `/calls/${world.aCallIds.desktop}`]] as const) {
      await page.goto(path);
      await page.waitForLoadState("networkidle");
      const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
      expect(overflow, `${name} at ${width}px has horizontal overflow`).toBeLessThanOrEqual(0);
      if (name === "today" && width === 768) {
        const tab = await page.getByRole("link", { name: /^Needs you/ }).boundingBox();
        const input = await page.locator("#today-q").boundingBox();
        const button = await page.getByRole("button", { name: "Search" }).boundingBox();
        expect(tab?.height, "Needs you tab is one line at 768px").toBeLessThan(48);
        expect((input?.x ?? 0) + (input?.width ?? 0), "search input and button overlap at 768px").toBeLessThanOrEqual(button?.x ?? 0);
      }
      if (CAPTURE) await page.screenshot({ path: `${OUT}/${name}-${width}.png`, fullPage: true });
    }
  }
});

/** Customers evidence (SYNTHETIC). Uses its own read-only customers ("shots"), so it never races customers.spec.ts. */
const CUSTOMERS_OUT = "factory/evidence/screenshots/C01-customers";
type Box = { x: number; y: number; width: number; height: number };

async function boxOf(locator: Locator): Promise<Box> {
  const box = await locator.boundingBox();
  if (!box) throw new Error("element has no box (is it visible?)");
  return box;
}

/** No two of these controls overlap (sharing an edge is fine). */
async function expectNoOverlap(named: Record<string, Locator>, where: string) {
  const entries = await Promise.all(Object.entries(named).map(async ([name, l]) => [name, await boxOf(l)] as const));
  for (let i = 0; i < entries.length; i += 1) {
    for (let j = i + 1; j < entries.length; j += 1) {
      const [an, a] = entries[i]!;
      const [bn, b] = entries[j]!;
      const overlap = a.x < b.x + b.width - 0.5 && b.x < a.x + a.width - 0.5 && a.y < b.y + b.height - 0.5 && b.y < a.y + a.height - 0.5;
      expect(overlap, `${an} overlaps ${bn} ${where}`).toBe(false);
    }
  }
}

/** One line of text in a 44 px control: taller than 48 means its words wrapped. */
async function expectOneLine(named: Record<string, Locator>, where: string) {
  for (const [name, l] of Object.entries(named)) expect((await boxOf(l)).height, `${name} wraps ${where}`).toBeLessThan(48);
}

/** The dialog has stopped animating in (no running animation on it or inside it), so a screenshot shows it at rest. */
async function expectSettled(dialog: Locator) {
  await expect.poll(() => dialog.evaluate((el) => el.getAnimations({ subtree: true }).length)).toBe(0);
}

test("capture customers at target widths, with layout checks at 768", async ({ page, browser }, info) => {
  test.skip(info.project.name !== "desktop", "screenshots run once");
  test.setTimeout(300_000);
  if (CAPTURE) mkdirSync(CUSTOMERS_OUT, { recursive: true });
  const shots = world.customers.shots;
  const names = customerFacts("shots").names;
  await signIn(page, world.ownerA);
  const emptyContext = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  const emptyPage = await emptyContext.newPage();
  await signIn(emptyPage, world.ownerC);

  const noOverflow = async (p: Page, name: string, width: number) => {
    const overflow = await p.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
    expect(overflow, `${name} at ${width}px has horizontal overflow`).toBeLessThanOrEqual(0);
  };
  const snap = async (p: Page, name: string, width: number, fullPage: boolean) => {
    if (CAPTURE) await p.screenshot({ path: `${CUSTOMERS_OUT}/${name}-${width}.png`, fullPage });
  };

  for (const width of WIDTHS) {
    const size = { width, height: width < 768 ? 844 : 900 };
    await page.setViewportSize(size);
    await emptyPage.setViewportSize(size);

    for (const [name, path] of [["list-all", "/customers?filter=all"], ["list-needs", "/customers"]] as const) {
      await page.goto(path);
      await expect(page.locator("[data-customer-row]").filter({ visible: true }).first()).toBeVisible();
      await page.waitForLoadState("networkidle");
      await noOverflow(page, name, width);
      if (width === 768) {
        // Chips and the search row (L-014): one line each, nothing on top of anything else.
        const chips = page.getByRole("navigation", { name: "Show customers" });
        const needsChip = chips.getByRole("link", { name: /^Needs you today/ });
        const allChip = chips.getByRole("link", { name: /^All$/ });
        const input = page.getByLabel("Name or number", { exact: true });
        const button = page.getByRole("button", { name: "Search" });
        await expectOneLine({ "Needs you today chip": needsChip, "All chip": allChip, "search button": button }, `on ${name} at 768px`);
        await expectNoOverlap({ chips, input, button }, `on ${name} at 768px`);
        const inputBox = await boxOf(input);
        const buttonBox = await boxOf(button);
        expect(inputBox.x + inputBox.width, `search input and button overlap on ${name} at 768px`).toBeLessThanOrEqual(buttonBox.x + 0.5);
        const rows = page.locator("[data-customer-row]").filter({ visible: true });
        const rowBoxes = await rows.evaluateAll((els) => els.slice(0, 6).map((e) => e.getBoundingClientRect().toJSON() as Box));
        for (let i = 1; i < rowBoxes.length; i += 1) expect(rowBoxes[i]!.y, `rows overlap on ${name} at 768px`).toBeGreaterThanOrEqual(rowBoxes[i - 1]!.y + rowBoxes[i - 1]!.height - 0.5);
      }
      await snap(page, name, width, true);
    }

    await page.goto(`/customers?filter=all&c=${shots.calm}`);
    const details = page.getByRole("region", { name: "Customer details" });
    await expect(details.getByRole("heading", { level: 2, name: names.calm })).toBeVisible();
    await expect(details.getByRole("button", { name: "Edit details" })).toBeVisible();
    await page.waitForLoadState("networkidle");
    await noOverflow(page, "customer-open", width);
    // This customer has two open jobs: the switcher is on screen, and its buttons keep clear of the rest of the card.
    const switcher = details.getByRole("group", { name: "Open jobs" });
    await expect(switcher.getByRole("button")).toHaveCount(2);
    const switcherBoxes = await switcher.getByRole("button").evaluateAll((els) => els.map((e) => e.getBoundingClientRect().toJSON() as Box));
    const card = await boxOf(details);
    for (const b of switcherBoxes) expect(b.x + b.width, `a switcher button runs past the card at ${width}px`).toBeLessThanOrEqual(card.x + card.width + 0.5);
    if (width === 768) {
      const edit = details.getByRole("button", { name: "Edit details" });
      const merge = details.getByRole("button", { name: "Merge with another customer" });
      await expectOneLine({ "Edit details": edit, "Merge with another customer": merge, "Call link": details.getByRole("link", { name: /^Call/ }), "New job": details.getByRole("button", { name: "New job" }) }, "on the customer detail at 768px");
      await expectNoOverlap({ edit, merge, newJob: details.getByRole("button", { name: "New job" }), heading: details.getByRole("heading", { level: 2 }) }, "on the customer detail at 768px");
      const stages = details.getByRole("button", { name: /^(New|Contacted|Visit booked|Quoted|Won)$/ });
      await expectOneLine({ stages: stages.first(), last: stages.last() }, "in the stage row at 768px");
      const stageBoxes = await stages.evaluateAll((els) => els.map((e) => e.getBoundingClientRect().toJSON() as Box));
      for (let i = 1; i < stageBoxes.length; i += 1) {
        const a = stageBoxes[i - 1]!;
        const b = stageBoxes[i]!;
        const sameRow = Math.abs(a.y - b.y) < 2;
        if (sameRow) expect(b.x, "stage buttons overlap at 768px").toBeGreaterThanOrEqual(a.x + a.width - 0.5);
      }
      // No stage button is left alone on a row (L-014: Won used to wrap under the other four at 768px).
      const perRow = new Map<number, number>();
      for (const b of stageBoxes) perRow.set(Math.round(b.y), (perRow.get(Math.round(b.y)) ?? 0) + 1);
      expect([...perRow.values()].every((n) => n >= 2), `a stage button sits alone on its row at 768px: ${JSON.stringify([...perRow])}`).toBe(true);
    }
    await snap(page, "customer-open", width, true);

    await details.getByRole("button", { name: "Edit details" }).click();
    const edit = page.getByRole("dialog", { name: "Edit details" });
    await expect(edit.getByLabel("Name", { exact: true })).toHaveValue(names.calm);
    await expectSettled(edit);
    await noOverflow(page, "edit-dialog", width);
    if (width === 768) await expectNoOverlap({ cancel: edit.getByRole("button", { name: "Cancel" }), save: edit.getByRole("button", { name: "Save" }), close: edit.getByRole("button", { name: "Close" }) }, "in the edit dialog at 768px");
    await snap(page, "edit-dialog", width, false);
    await page.keyboard.press("Escape");
    await expect(edit).toHaveCount(0);

    await details.getByRole("button", { name: "Merge with another customer" }).click();
    const merge = page.getByRole("dialog", { name: "Merge with another customer" });
    // "shots" finds this run's own four others; a search for "Dana" would also list the other projects' customers.
    await merge.getByLabel("Name or number").fill("shots");
    const pick = merge.getByRole("button", { name: new RegExp(names.dupA) });
    await expect(pick).toBeVisible();
    await expectSettled(merge);
    await noOverflow(page, "merge-dialog", width);
    await snap(page, "merge-dialog", width, false);
    await pick.click();
    await expect(merge.getByText(/Their calls, jobs and notes move to/)).toBeVisible();
    await noOverflow(page, "merge-confirm", width);
    await snap(page, "merge-confirm", width, false);
    await page.keyboard.press("Escape");
    await expect(merge).toHaveCount(0);

    await emptyPage.goto("/customers?filter=all");
    await expect(emptyPage.getByText("No customers yet. They appear here after their first call.").filter({ visible: true })).toBeVisible();
    await emptyPage.waitForLoadState("networkidle");
    await noOverflow(emptyPage, "empty", width);
    await snap(emptyPage, "empty", width, true);
    await page.goto("/customers?filter=all&q=zzzz");
    await expect(page.getByText("No customers match.").filter({ visible: true })).toBeVisible();
    await page.waitForLoadState("networkidle");
    await snap(page, "empty-search", width, true);
  }
  await emptyContext.close();
});

/** Measurement evidence (SYNTHETIC): "Something was wrong" and the Calls outcome filter, in its own business. */
const MEASURE_OUT = "factory/evidence/screenshots/M-measurement";

test("capture the something-was-wrong flow and the calls outcome filter", async ({ page }, info) => {
  test.skip(info.project.name !== "desktop", "screenshots run once");
  test.setTimeout(120_000);
  if (CAPTURE) mkdirSync(MEASURE_OUT, { recursive: true });
  const m = world.measure;
  const callId = m.feedbackCallIds.shots;
  await resetFeedback(callId);
  await signIn(page, m.users.shots);

  for (const width of [1440, 390] as const) {
    await page.setViewportSize({ width, height: width < 768 ? 844 : 900 });
    const shot = async (name: string) => {
      await page.waitForLoadState("networkidle");
      const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
      expect(overflow, `${name} at ${width}px has horizontal overflow`).toBeLessThanOrEqual(0);
      if (CAPTURE) await page.screenshot({ path: `${MEASURE_OUT}/${name}-${width}.png`, fullPage: true });
    };

    await resetFeedback(callId);
    await page.goto(`/calls/${callId}`);
    await expect(page.getByRole("button", { name: "Report a problem with this call" })).toBeVisible();
    await shot("feedback-1-button");
    await page.getByRole("button", { name: "Report a problem with this call" }).click();
    await expect(page.getByRole("group", { name: "What went wrong with this call" })).toBeVisible();
    await shot("feedback-2-reasons");
    await page.getByRole("button", { name: "It gave a wrong price" }).click();
    await expect(page.getByText("You said:")).toBeVisible();
    await expect(page.getByRole("status")).toContainText("Saved");
    await expect(page.getByText("Why it is here: Marked wrong: It gave a wrong price").filter({ visible: true }).first()).toBeVisible(); // the page has refreshed
    await shot("feedback-3-saved");
    await page.getByRole("button", { name: "Remove" }).click();
    await expect(page.getByRole("status")).toContainText("Feedback removed.");
    await shot("feedback-4-removed-undo");

    // The Today card carries the reason as its need line.
    await page.getByRole("button", { name: "Undo" }).click();
    await expect(page.getByText("You said:")).toBeVisible();
    await page.goto(`/?call=${callId}`);
    if (width >= 768) await expect(page.locator(`[data-queue-card="${callId}"]`).filter({ visible: true })).toContainText("Marked wrong: It gave a wrong price");
    else await expect(page.getByText("Why it is here: Marked wrong: It gave a wrong price").filter({ visible: true }).first()).toBeVisible(); // the detail replaces the list on a phone
    await shot("feedback-5-today");

    await page.goto("/calls");
    await expect(page.getByRole("navigation", { name: "Filter calls by outcome" })).toBeVisible();
    await shot("filter-1-all");
    await page.goto("/calls?outcome=transferred");
    await expect(page.getByRole("main").getByText("We passed the call to you.")).toBeVisible(); // the streamed copy outside main is hidden
    await shot("filter-2-transferred");
    await page.goto("/calls?outcome=booking_pending");
    await expect(page.getByRole("main").getByText('No calls under "Waiting on a booking"')).toBeVisible();
    await shot("filter-3-empty");
  }
  await resetFeedback(callId);
});
