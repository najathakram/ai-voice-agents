import { mkdirSync } from "node:fs";
import { expect, test, type Page } from "@playwright/test";
import { serviceClient, tenantDay } from "./world";
import { at, blockSlot, createApptWorld, resetVisits, visitRow, type ApptWorld, type Creds, type Project } from "./appointments-world";
import { expectNoSeriousA11yViolations, hydrated, signIn } from "./helpers";

/**
 * Appointments screen /appointments (SYNTHETIC data). Each Playwright project owns one business (appointments-world.ts),
 * and every test starts from the same seeded visits. Written against roles and the words of the P2 spec; the test ids are
 * the agreed ones: appointments-screen, open-items, revoked-banner, visit-drawer, move-dialog, week-strip, day-agenda,
 * appointments-toast. Nothing here talks to Google.
 */

const worlds = new Map<string, Promise<ApptWorld>>();
const projectOf = (info: { project: { name: string } }) => info.project.name as Project;
function worldFor(info: { project: { name: string } }): Promise<ApptWorld> {
  const p = projectOf(info);
  if (!worlds.has(p)) worlds.set(p, createApptWorld(p));
  return worlds.get(p)!;
}

test.beforeEach(async ({}, info) => {
  await resetVisits(await worldFor(info));
});

const visible = { visible: true } as const;
const screen = (page: Page) => page.getByTestId("appointments-screen").filter(visible);
const drawer = (page: Page) => page.getByTestId("visit-drawer").filter(visible);
const dialog = (page: Page) => page.getByTestId("move-dialog").filter(visible);
const toast = (page: Page) => page.getByTestId("appointments-toast");
/** The event or agenda button of one customer's visit (its accessible name carries the customer, label and line). */
const visitButton = (page: Page, customer: string) => page.getByRole("button", { name: new RegExp(customer) }).filter(visible).first();

async function open(page: Page, who: Creds, w: ApptWorld, query: string) {
  await signIn(page, who);
  await page.goto(`/appointments?${query.replace("{day}", w.day)}`);
  await expect(screen(page)).toBeVisible();
}

/** Presses Tab until the focused element names the customer; fails with what had focus after `max` presses. */
async function tabToVisit(page: Page, customer: string, max = 250) {
  let last = "";
  // A key pressed before React attaches to the visit does nothing (L-050): wait for the visit, then Tab.
  await hydrated(page, visitButton(page, customer));
  for (let i = 0; i < max; i += 1) {
    await page.keyboard.press("Tab");
    const label = await page.evaluate(() => {
      const el = document.activeElement as HTMLElement | null;
      // The visit buttons are named by their text; the calendar's scrolling region by its aria-label only (its text holds every visit).
      return el ? (el.getAttribute("aria-label") ?? (el.tagName === "BUTTON" ? el.textContent : "") ?? "").trim() : "";
    });
    last = label.slice(0, 60);
    if (label.includes(customer)) return;
  }
  throw new Error(`Tab never reached the visit of ${customer}; last focus was "${last}"`);
}

/** Picks the first free time in the open move dialog and returns the time as the dialog words it. */
async function pickFirstFreeTime(page: Page): Promise<string> {
  const first = dialog(page).getByRole("radio").first();
  await expect(first).toBeVisible();
  const label = ((await first.evaluate((el) => (el as HTMLInputElement).labels?.[0]?.textContent ?? el.getAttribute("aria-label") ?? "")) as string).trim();
  await first.check();
  return label;
}

// ---------------------------------------------------------------- every view, with words

test("desktop: day, week, month and list show the visits with their words", async ({ page }, info) => {
  test.skip(projectOf(info) !== "desktop", "the four calendar views are the desktop layout"); // tamper-ok: phones show the day agenda, covered below
  const w = await worldFor(info);
  for (const view of ["day", "week", "list"] as const) {
    await open(page, w.owner, w, `view=${view}&date={day}`);
    await expect(visitButton(page, "Hana Held")).toHaveAccessibleName(/Tentative.*Waiting for the customer's yes/);
    await expect(visitButton(page, "Pia Pending")).toHaveAccessibleName(/Not confirmed yet.*Waiting for Google Calendar/);
    await expect(visitButton(page, "Sy Syncing")).toHaveAccessibleName(/Not confirmed yet.*Updating Google Calendar/);
    await expect(visitButton(page, "Sy Syncing")).not.toHaveAccessibleName(/Booked/);
    await expect(visitButton(page, "Sol Synced")).toHaveAccessibleName(/Booked/);
    await expect(visitButton(page, "Mo Mover")).toHaveAccessibleName(/Booked/);
    await expect(visitButton(page, "Eddie Edited")).toHaveAccessibleName(/Needs checking.*Google Calendar needs you/);
    await expect(visitButton(page, "Eddie Edited")).not.toHaveAccessibleName(/Booked/);
  }
  await open(page, w.owner, w, "view=month&date={day}");
  // A month cell may fold busy days into "more": the cells still carry words, never colour alone.
  await expect(page.getByRole("button", { name: /Tentative|Not confirmed yet|Booked|Needs checking/ }).filter(visible).first()).toBeVisible();
  await expect(page.getByRole("button", { name: "Month", exact: true })).toHaveAttribute("aria-pressed", "true");
});

test("desktop: a week tile shows the customer's name next to the time and is cut off, not wrapped", async ({ page }, info) => {
  test.skip(projectOf(info) !== "desktop", "the week calendar is the desktop layout"); // tamper-ok: phones show the week strip
  const w = await worldFor(info);
  await open(page, w.owner, w, "view=week&date={day}");
  const tile = visitButton(page, "Sol Synced");
  await expect(tile).toContainText("Sol Synced");
  await expect(tile).toHaveAccessibleName(/Sol Synced.*Booked/);
  await expect(tile.getByText("Sol Synced")).toHaveCSS("text-overflow", "ellipsis");
  // A name in another script keeps its own direction inside the tile, in every view.
  for (const view of ["week", "day", "month"] as const) {
    await open(page, w.owner, w, `view=${view}&date={day}`);
    await expect(visitButton(page, "Sol Synced").getByText("Sol Synced")).toHaveAttribute("dir", "auto");
  }
});

test("a bad address falls back to this week and the page still works", async ({ page }, info) => {
  const w = await worldFor(info);
  await signIn(page, w.owner);
  await page.goto("/appointments?view=year&date=tomorrow&v=nope");
  await expect(screen(page)).toBeVisible();
  await expect(drawer(page)).toHaveCount(0);
});

// ---------------------------------------------------------------- moving, by keyboard (every size)

test("keyboard: Tab to the visit, Enter, Move to another time, Move here, toast, Undo", async ({ page }, info) => {
  const w = await worldFor(info);
  await open(page, w.owner, w, "view=day&date={day}");
  await tabToVisit(page, "Mo Mover");
  await page.keyboard.press("Enter");
  await expect(drawer(page)).toBeVisible();
  await expect(drawer(page)).toContainText("Mo Mover");
  await drawer(page).getByRole("button", { name: "Move to another time" }).click();
  await expect(dialog(page)).toBeVisible();
  await expect(dialog(page).getByLabel("Pick a date")).toBeVisible();
  // While no time is picked the disabled button says why (F03).
  const moveHere = dialog(page).getByRole("button", { name: "Move here" });
  await expect(moveHere).toBeDisabled();
  await expect(dialog(page).getByText("Pick a time first")).toBeVisible();
  await expect(moveHere).toHaveAccessibleDescription("Pick a time first");
  await pickFirstFreeTime(page);
  await expect(dialog(page).getByText("Pick a time first")).toHaveCount(0);
  await dialog(page).getByRole("button", { name: "Move here" }).click();
  await expect(toast(page)).toContainText(/^Moved to /);
  expect(new Date((await visitRow(w.visits.move.id)).starts_at).toISOString()).not.toBe(w.visits.move.startsAt);

  // The drawer is closed so the toast is reachable, and focus is already on Undo (a keyboard user presses Enter).
  await expect(drawer(page)).toHaveCount(0);
  await expect(toast(page)).toHaveAttribute("aria-live", "polite");
  await expect(toast(page).getByRole("button", { name: "Undo" })).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(toast(page)).toContainText(/^Moved back to /);
  expect((await visitRow(w.visits.move.id)).starts_at).toBe(w.visits.move.startsAt);
});

test("keyboard: Escape closes the drawer and focus returns to the visit", async ({ page }, info) => {
  const w = await worldFor(info);
  await open(page, w.owner, w, "view=day&date={day}");
  await tabToVisit(page, "Sol Synced");
  await page.keyboard.press("Enter");
  await expect(drawer(page)).toBeVisible();
  await expect(drawer(page)).toContainText("On Google Calendar");
  await page.keyboard.press("Escape");
  await expect(drawer(page)).toHaveCount(0);
  await expect(page.locator(":focus")).toHaveAccessibleName(/Sol Synced/);
});

test("a visit that needs a person cannot be moved; one that is Booked and not on Google says so", async ({ page }, info) => {
  const w = await worldFor(info);
  await open(page, w.owner, w, `view=day&date={day}&v=${w.visits.edited.id}`);
  await expect(drawer(page)).toBeVisible();
  await expect(drawer(page).getByRole("button", { name: "Move to another time" })).toHaveCount(0);
  await page.goto(`/appointments?view=day&date=${w.day}&v=${w.visits.move.id}`);
  await expect(drawer(page)).toContainText("Not on Google Calendar");
  await expect(drawer(page).getByRole("button", { name: "Move to another time" })).toBeVisible();
});

test("a time someone takes while the dialog is open is refused and the visit stays put", async ({ page }, info) => {
  const w = await worldFor(info);
  await open(page, w.owner, w, `view=day&date={day}&v=${w.visits.move.id}`);
  await drawer(page).getByRole("button", { name: "Move to another time" }).click();
  const label = await pickFirstFreeTime(page);
  const m = /(\d{1,2}):(\d{2})\s*(AM|PM)/i.exec(label);
  expect(m, `the free time "${label}" reads like 9:00 AM`).not.toBeNull();
  const hour = (Number(m![1]) % 12) + (m![3]!.toUpperCase() === "PM" ? 12 : 0);
  await blockSlot(w, w.people.alice.id, at(w.day, `${String(hour).padStart(2, "0")}:${m![2]}`));
  await dialog(page).getByRole("button", { name: "Move here" }).click();
  await expect(toast(page)).toContainText("That time was just taken.");
  expect((await visitRow(w.visits.move.id)).starts_at).toBe(w.visits.move.startsAt);
  await page.keyboard.press("Escape");
  await expect(visitButton(page, "Mo Mover")).toBeVisible();
});

// ---------------------------------------------------------------- moving, by drag (desktop)

test("desktop: drag a visit to a new time, then Undo", async ({ page }, info) => {
  test.skip(projectOf(info) !== "desktop", "drag is for pointers at 1024px and up"); // tamper-ok: phones and keyboards use the dialog, tested above
  const w = await worldFor(info);
  await open(page, w.owner, w, "view=week&date={day}");
  const ev = visitButton(page, "Mo Mover");
  await expect(ev).toBeVisible();
  const box = (await ev.boundingBox())!;
  const x = box.x + box.width / 2;
  const y = box.y + Math.min(box.height / 2, 12);
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x, y + 20, { steps: 5 });
  await page.mouse.move(x, y + 100, { steps: 10 });
  await page.mouse.up();
  await expect(toast(page)).toContainText(/^Moved to /);
  expect((await visitRow(w.visits.move.id)).starts_at).not.toBe(w.visits.move.startsAt);
  await toast(page).getByRole("button", { name: "Undo" }).click();
  await expect(toast(page)).toContainText(/^Moved back to /);
  expect((await visitRow(w.visits.move.id)).starts_at).toBe(w.visits.move.startsAt);
});

test("desktop: while the page waits for fresh data, a second drag moves nothing", async ({ page }, info) => {
  test.skip(projectOf(info) !== "desktop", "drag is for pointers at 1024px and up"); // tamper-ok: phones and keyboards use the dialog
  const w = await worldFor(info);
  await open(page, w.owner, w, "view=week&date={day}");
  await hydrated(page, visitButton(page, "Mo Mover"));
  const drag = async (customer: string) => {
    const box = (await visitButton(page, customer).boundingBox())!;
    const x = box.x + box.width / 2;
    const y = box.y + Math.min(box.height / 2, 12);
    await page.mouse.move(x, y);
    await page.mouse.down();
    await page.mouse.move(x, y + 20, { steps: 5 });
    await page.mouse.move(x, y + 100, { steps: 10 });
    await page.mouse.up();
  };
  // Hold the page refresh back: after the first move the screen still shows the old data.
  await page.route(/_rsc=/, async (route) => {
    await new Promise((r) => setTimeout(r, 6000));
    await route.continue();
  });
  await drag("Mo Mover");
  await expect.poll(async () => (await visitRow(w.visits.move.id)).starts_at).not.toBe(w.visits.move.startsAt);
  await expect(toast(page)).toContainText(/^Moved to /);
  await drag("Sol Synced");
  await page.waitForTimeout(1500);
  expect((await visitRow(w.visits.move.id)).starts_at).not.toBe(w.visits.move.startsAt);
  expect((await visitRow(w.visits.synced.id)).starts_at).toBe(w.visits.synced.startsAt);
});

test("desktop: a visit that needs a person is not draggable", async ({ page }, info) => {
  test.skip(projectOf(info) !== "desktop", "drag is for pointers at 1024px and up"); // tamper-ok: phones have no drag
  const w = await worldFor(info);
  await open(page, w.owner, w, "view=week&date={day}");
  const ev = visitButton(page, "Eddie Edited");
  const box = (await ev.boundingBox())!;
  const x = box.x + box.width / 2;
  const y = box.y + Math.min(box.height / 2, 12);
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x, y + 120, { steps: 10 });
  await page.mouse.up();
  await expect(toast(page)).not.toContainText(/Moved to|New time saved/);
  expect((await visitRow(w.visits.edited.id)).starts_at).toBe(w.visits.edited.startsAt);
});

// ---------------------------------------------------------------- needs a person

test("edited in Google: the card says who moved what, and Use 11:00 AM moves the visit", async ({ page }, info) => {
  const w = await worldFor(info);
  await open(page, w.owner, w, `view=day&date={day}&v=${w.visits.edited.id}`);
  const d = drawer(page);
  await expect(d).toContainText(/Alice Ames moved this visit from .*10:00 AM to 11:00 AM in Google Calendar\./);
  await expect(d).toContainText("If nobody answers, we put it back 60 minutes before the visit.");
  await expect(d.getByRole("button", { name: "Put it back" })).toBeVisible();
  await d.getByRole("button", { name: "Use 11:00 AM" }).click();
  await expect(toast(page)).toContainText(/^Moved to .*11:00 AM\./);
  expect((await visitRow(w.visits.edited.id)).starts_at).toBe(at(w.day, "11:00"));
});

test("a staff member reads the card but cannot answer it", async ({ page }, info) => {
  const w = await worldFor(info);
  await open(page, w.staff, w, `view=day&date={day}&v=${w.visits.edited.id}`);
  const d = drawer(page);
  await expect(d).toContainText("Alice Ames moved this visit");
  await expect(d).toContainText("Ask an owner or manager to answer this.");
  await expect(d.getByRole("button", { name: /Use 11:00 AM|Put it back/ })).toHaveCount(0);
});

test("the open items list the visits that need a look, and Enter opens one", async ({ page }, info) => {
  const w = await worldFor(info);
  await open(page, w.owner, w, "view=day&date={day}");
  const items = page.getByTestId("open-items");
  if (!(await items.filter(visible).count())) await page.getByRole("button", { name: /^Needs a look \(\d+\)$/ }).click();
  await expect(items.filter(visible)).toBeVisible();
  await expect(items.filter(visible)).toContainText("Hana Held");
  await expect(items.filter(visible)).toContainText("Pia Pending");
  await expect(items.filter(visible)).toContainText("Sy Syncing");
  await expect(items.filter(visible)).not.toContainText("Sol Synced");
  const row = items.filter(visible).getByRole("button", { name: /Hana Held/ }).first();
  await hydrated(page, row);
  await row.focus();
  await page.keyboard.press("Enter");
  await expect(drawer(page)).toBeVisible();
  await expect(drawer(page)).toContainText("Hana Held");
});

test("the revoked banner counts the visits that are not on the person's Google Calendar", async ({ page }, info) => {
  const w = await worldFor(info);
  await open(page, w.owner, w, "view=week&date={day}");
  await expect(page.getByTestId("revoked-banner").filter(visible)).toHaveText("1 upcoming visit is not on Cara Cole's Google Calendar. Google Calendar access was withdrawn.");
  // The visit itself reads Booked, not on Google.
  await page.goto(`/appointments?view=day&date=${w.nextDay}&v=${w.visits.revoked.id}`);
  await expect(drawer(page)).toContainText("Not on Google Calendar");
});

// ---------------------------------------------------------------- empty, error, phone layout

test("an empty range says so in plain words", async ({ page }, info) => {
  const w = await worldFor(info);
  const desktop = projectOf(info) === "desktop";
  await open(page, w.owner, w, `view=${desktop ? "week" : "day"}&date=2031-01-08`);
  await expect(screen(page)).toContainText(desktop ? "No visits this week." : "No visits on this day.");
  await open(page, w.owner, w, "view=month&date=2031-01-08");
  if (desktop) await expect(screen(page)).toContainText("No visits this month.");
});

test("phone: week strip, day agenda, full-screen sheet, no sideways scroll at 360", async ({ page }, info) => {
  test.skip(projectOf(info) !== "mobile", "the strip and agenda are the layout below 1024px"); // tamper-ok: desktop has FullCalendar, covered above
  const w = await worldFor(info);
  await page.setViewportSize({ width: 360, height: 780 });
  await open(page, w.owner, w, "view=week&date={day}");
  const strip = page.getByTestId("week-strip").filter(visible);
  await expect(strip).toBeVisible();
  const days = strip.getByRole("button");
  await expect(days).toHaveCount(7);
  await expect(strip.locator("[aria-pressed=true]")).toHaveCount(1);
  for (const b of await days.all()) expect((await b.boundingBox())!.height).toBeGreaterThanOrEqual(44);
  // The day's button says how many visits: dot plus text for a screen reader.
  await expect(strip.getByRole("button", { name: /\b6 visits\b/ })).toHaveCount(1);
  const agenda = page.getByTestId("day-agenda").filter(visible);
  await expect(agenda).toBeVisible();
  await expect(agenda).toContainText("Hana Held");
  expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(0);

  await visitButton(page, "Sol Synced").click();
  await expect(drawer(page)).toBeVisible();
  const box = (await drawer(page).boundingBox())!;
  expect(box.width).toBeGreaterThanOrEqual(355);
  expect(box.height).toBeGreaterThanOrEqual(700);
  expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(0);
});

test("phone: previous and next week move the strip", async ({ page }, info) => {
  test.skip(projectOf(info) !== "mobile", "the strip is the layout below 1024px"); // tamper-ok: desktop has the toolbar
  const w = await worldFor(info);
  await open(page, w.owner, w, "view=week&date={day}");
  await page.getByRole("button", { name: "Next week" }).click();
  await expect(page).toHaveURL(/date=\d{4}-\d{2}-\d{2}/);
  await expect(page.getByTestId("day-agenda").filter(visible)).not.toContainText("Hana Held");
  await page.getByRole("button", { name: "Previous week" }).click();
  await expect(page.getByTestId("day-agenda").filter(visible)).toContainText("Hana Held");
});

test("desktop: the toolbar steps through weeks and switches views, with pressed state", async ({ page }, info) => {
  test.skip(projectOf(info) !== "desktop", "the toolbar is the desktop layout"); // tamper-ok: phones have the strip, covered above
  const w = await worldFor(info);
  await open(page, w.owner, w, "view=week&date={day}");
  await expect(page.getByRole("button", { name: "Week", exact: true })).toHaveAttribute("aria-pressed", "true");
  await page.getByRole("button", { name: "Next week" }).click();
  await expect(page).toHaveURL(/view=week/);
  await page.getByRole("button", { name: "Today" }).click();
  await page.getByRole("button", { name: "Day", exact: true }).click();
  await expect(page).toHaveURL(/view=day/);
  await expect(page.getByRole("button", { name: "Day", exact: true })).toHaveAttribute("aria-pressed", "true");
  await expect(page.getByRole("button", { name: "Previous day" })).toBeVisible();
});

// ---------------------------------------------------------------- accessibility

test("axe: no serious findings on each view", async ({ page }, info) => {
  const w = await worldFor(info);
  const views = projectOf(info) === "desktop" ? (["day", "week", "month", "list"] as const) : (["week"] as const);
  for (const view of views) {
    await open(page, w.owner, w, `view=${view}&date={day}`);
    await expect(visitButton(page, "Hana Held").or(page.getByRole("button", { name: /Tentative|Booked/ }).filter(visible).first())).toBeVisible();
    await expectNoSeriousA11yViolations(page);
  }
  await open(page, w.owner, w, `view=day&date={day}&v=${w.visits.edited.id}`);
  await expect(drawer(page)).toBeVisible();
  await expectNoSeriousA11yViolations(page);
});

// ---------------------------------------------------------------- tenants

test("the other business sees none of these visits, and these see none of theirs", async ({ page }, info) => {
  const w = await worldFor(info);
  await open(page, w.other.owner, w, "view=day&date={day}");
  await expect(visitButton(page, w.other.customer)).toBeVisible();
  const text = (await screen(page).innerText()) + (await page.getByRole("button").allInnerTexts()).join(" ");
  for (const n of ["Hana Held", "Pia Pending", "Sy Syncing", "Sol Synced", "Mo Mover", "Eddie Edited", "Rae Revoked", "Alice Ames", "Bob Baker", "Cara Cole"]) expect(text, n).not.toContain(n);
  await expect(page.getByTestId("revoked-banner")).toHaveCount(0);
  // Another business's visit id in the address opens nothing.
  await page.goto(`/appointments?view=day&date=${w.day}&v=${w.visits.move.id}`);
  await expect(screen(page)).toBeVisible();
  await expect(drawer(page)).toHaveCount(0);
});

test("this business does not see the other business's visit", async ({ page }, info) => {
  const w = await worldFor(info);
  await open(page, w.owner, w, "view=day&date={day}");
  await expect(visitButton(page, "Hana Held")).toBeVisible();
  const text = await page.locator("body").innerText();
  expect(text).not.toContain(w.other.customer);
  expect(text).not.toContain(w.other.personName);
  await page.goto(`/appointments?view=day&date=${w.day}&v=${w.other.visit.id}`);
  await expect(drawer(page)).toHaveCount(0);
});

// ---------------------------------------------------------------- evidence

const WIDTHS = [360, 390, 768, 1024, 1280, 1440] as const;
const OUT = "factory/evidence/screenshots/C02-appointments";
/** Overflow is asserted on every run; images are written only when capturing evidence. */
const CAPTURE = process.env.CAPTURE_EVIDENCE === "1";

test("screenshots at the six widths, no sideways scroll", async ({ page }, info) => {
  test.skip(projectOf(info) !== "desktop", "screenshots run once"); // tamper-ok: one project is enough for evidence
  test.setTimeout(300_000);
  const w = await worldFor(info);
  if (CAPTURE) mkdirSync(OUT, { recursive: true });
  await signIn(page, w.owner);
  for (const width of WIDTHS) {
    await page.setViewportSize({ width, height: width < 768 ? 844 : 900 });
    await page.goto(`/appointments?view=week&date=${w.day}`);
    await expect(screen(page)).toBeVisible();
    await expect(visitButton(page, "Hana Held")).toBeVisible();
    await page.waitForLoadState("networkidle");
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
    expect(overflow, `appointments at ${width}px has horizontal overflow`).toBeLessThanOrEqual(0);
    if (CAPTURE) await page.screenshot({ path: `${OUT}/week-${width}.png`, fullPage: true });
    await page.goto(`/appointments?view=week&date=${w.day}&v=${w.visits.edited.id}`);
    await expect(drawer(page)).toBeVisible();
    if (CAPTURE) await page.screenshot({ path: `${OUT}/drawer-${width}.png`, fullPage: true });
  }
});


// ---------------------------------------------------------------- P53: cancel, mark done, new visit

const newVisit = (page: Page) => page.getByTestId("new-visit-dialog").filter(visible);

test("cancel a visit: a confirm step first, Keep it changes nothing, Yes cancels and says so", async ({ page }, info) => {
  const w = await worldFor(info);
  await open(page, w.owner, w, "view=day&date={day}");
  await visitButton(page, "Hana Held").click();
  await drawer(page).getByRole("button", { name: "Cancel this visit" }).click();
  await expect(drawer(page).getByText(/Cancel this visit for Hana Held\?/)).toBeVisible();
  await expect(drawer(page).getByRole("button", { name: "Keep it" })).toBeFocused();
  await drawer(page).getByRole("button", { name: "Keep it" }).click();
  await expect(drawer(page).getByRole("button", { name: "Cancel this visit" })).toBeFocused();
  expect((await visitRow(w.visits.held.id)).status).toBe("held");
  await drawer(page).getByRole("button", { name: "Cancel this visit" }).click();
  await drawer(page).getByRole("button", { name: "Yes, cancel the visit" }).click();
  await expect(toast(page)).toContainText("Visit cancelled.");
  expect((await visitRow(w.visits.held.id)).status).toBe("cancelled");
});

test("cancel a visit: until the page has the new data, the old visit has no live buttons", async ({ page }, info) => {
  const w = await worldFor(info);
  await open(page, w.owner, w, "view=day&date={day}");
  await visitButton(page, "Hana Held").click();
  await expect(drawer(page).getByRole("button", { name: "Cancel this visit" })).toBeEnabled();
  // Hold the page refresh back: the screen still shows the visit it just cancelled.
  await page.route(/_rsc=/, async (route) => {
    await new Promise((r) => setTimeout(r, 4000));
    await route.continue();
  });
  await drawer(page).getByRole("button", { name: "Cancel this visit" }).click();
  await drawer(page).getByRole("button", { name: "Yes, cancel the visit" }).click();
  await expect(toast(page)).toContainText("Visit cancelled.");
  await visitButton(page, "Hana Held").click();
  await expect(drawer(page).getByRole("button", { name: "Cancel this visit" })).toBeDisabled();
  await expect(visitButton(page, "Hana Held")).toHaveCount(0, { timeout: 15_000 });
});

test("mark done: only a confirmed visit whose time has passed offers it", async ({ page }, info) => {
  const w = await worldFor(info);
  const past = tenantDay(-2);
  const db = serviceClient();
  const c = await db.from("contacts").insert({ tenant_id: w.tenantId, name: "Pat Past", phone_e164: "+15550109901" }).select("id").single();
  if (c.error) throw new Error(c.error.message);
  const done = await db
    .from("appointments")
    .insert({ tenant_id: w.tenantId, staff_id: w.people.alice.id, appointment_type_id: w.typeId, contact_id: c.data.id, starts_at: at(past, "10:00"), ends_at: at(past, "11:00"), block_start: at(past, "10:00"), block_end: at(past, "11:00"), status: "confirmed", created_by_kind: "user" })
    .select("id")
    .single();
  if (done.error) throw new Error(done.error.message);
  await open(page, w.owner, w, `view=day&date=${past}`);
  await visitButton(page, "Pat Past").click();
  await drawer(page).getByRole("button", { name: "Mark done" }).click();
  await expect(toast(page)).toContainText("Marked done.");
  expect((await visitRow(done.data.id as string)).status).toBe("completed");
  // A visit still ahead has no Mark done.
  await page.goto(`/appointments?view=day&date=${w.day}`);
  await visitButton(page, "Sol Synced").click();
  await expect(drawer(page)).toBeVisible();
  await expect(drawer(page).getByRole("button", { name: "Mark done" })).toHaveCount(0);
});

test("new visit: pick a customer and a free time; it reads Booked only after the booking is confirmed", async ({ page }, info) => {
  const w = await worldFor(info);
  await open(page, w.owner, w, "view=day&date={day}");
  await page.getByRole("button", { name: "New visit" }).click();
  const d = newVisit(page);
  await expect(d).toBeVisible();
  const book = d.getByRole("button", { name: "Book visit" });
  await expect(book).toBeDisabled();
  await d.getByLabel("Customer").selectOption({ label: "Hana Held" });
  await d.getByLabel("Visit type").selectOption({ label: w.typeName });
  await d.getByLabel("With").selectOption({ label: w.people.alice.name });
  await d.getByLabel("Pick a date").fill(w.day);
  const first = d.getByRole("radio").first();
  await expect(first).toBeVisible();
  await first.check();
  await book.click();
  await expect(toast(page)).toContainText(/^Booked for /);
  const db = serviceClient();
  const held = await db.from("appointments").select("contact_id").eq("id", w.visits.held.id).single();
  const { data, error } = await db.from("appointments").select("status").eq("contact_id", held.data!.contact_id as string).neq("id", w.visits.held.id);
  if (error) throw new Error(error.message);
  expect(data).toEqual([{ status: "confirmed" }]);
});

/** Fills the open New visit dialog down to a free time (not yet booked). */
async function fillNewVisit(page: Page, w: ApptWorld) {
  const d = newVisit(page);
  await d.getByLabel("Visit type").selectOption({ label: w.typeName });
  await d.getByLabel("With").selectOption({ label: w.people.alice.name });
  await d.getByLabel("Pick a date").fill(w.day);
  await d.getByRole("radio").first().check();
  return d;
}

test("new visit: address and notes are saved and the drawer shows them with the phone and a link to the customer", async ({ page }, info) => {
  const w = await worldFor(info);
  await open(page, w.owner, w, "view=day&date={day}");
  await page.getByRole("button", { name: "New visit" }).click();
  const d = newVisit(page);
  await d.getByLabel("Customer").selectOption({ label: "Hana Held" });
  await d.getByLabel("Address").fill("12 Test Lane");
  await d.getByLabel("Notes").fill("Gate code is synthetic");
  await fillNewVisit(page, w);
  await d.getByRole("button", { name: "Book visit" }).click();
  await expect(toast(page)).toContainText(/^Booked for /);
  const db = serviceClient();
  const held = await db.from("appointments").select("contact_id").eq("id", w.visits.held.id).single();
  const made = await db.from("appointments").select("id, site_address, notes").eq("contact_id", held.data!.contact_id as string).neq("id", w.visits.held.id).single();
  expect(made.data).toMatchObject({ site_address: "12 Test Lane", notes: "Gate code is synthetic" });
  await page.goto(`/appointments?view=day&date=${w.day}&v=${made.data!.id}`);
  await expect(drawer(page)).toBeVisible();
  await expect(drawer(page)).toContainText("12 Test Lane");
  await expect(drawer(page)).toContainText("Gate code is synthetic");
  await expect(drawer(page)).toContainText(/\(555\) 010-\d{4}/);
  await expect(drawer(page).getByRole("link", { name: /Hana Held/ })).toHaveAttribute("href", `/customers?c=${held.data!.contact_id}`);
});

test("new visit: someone who is not a customer yet is saved by name and number, and an existing number is reused", async ({ page }, info) => {
  const w = await worldFor(info);
  const db = serviceClient();
  await open(page, w.owner, w, "view=day&date={day}");
  const count = async () => (await db.from("contacts").select("id", { count: "exact", head: true }).eq("tenant_id", w.tenantId)).count;
  const before = await count();
  await page.getByRole("button", { name: "New visit" }).click();
  const d = newVisit(page);
  await d.getByLabel("Customer").selectOption({ label: "Someone new" });
  await d.getByLabel("Name").fill("Walk In Wanda");
  await d.getByLabel("Phone").fill("(555) 010-9411");
  await fillNewVisit(page, w);
  await d.getByRole("button", { name: "Book visit" }).click();
  await expect(toast(page)).toContainText(/^Booked for /);
  expect(await count()).toBe(before! + 1);
  const wanda = await db.from("contacts").select("id, name").eq("tenant_id", w.tenantId).eq("phone_e164", "+15550109411").single();
  expect(wanda.data?.name).toBe("Walk In Wanda");
  // The same number again, with another name: asked first, nothing booked, no second customer; the second press books.
  const visits = async () => (await db.from("appointments").select("id", { count: "exact", head: true }).eq("tenant_id", w.tenantId)).count;
  const visitsBefore = await visits();
  await page.getByRole("button", { name: "New visit" }).click();
  const again = newVisit(page);
  await again.getByLabel("Customer").selectOption({ label: "Someone new" });
  await again.getByLabel("Name").fill("Wanda Again");
  await again.getByLabel("Phone").fill("555-010-9411");
  await fillNewVisit(page, w);
  await again.getByRole("button", { name: "Book visit" }).click();
  await expect(again.getByRole("status").filter({ hasText: "That number is saved as Walk In Wanda. Book for Walk In Wanda?" })).toBeVisible();
  expect(await visits()).toBe(visitsBefore);
  await again.getByRole("button", { name: "Book visit" }).click();
  // The first booking's toast may still be up, so wait for the visit itself.
  await expect.poll(visits, { timeout: 15_000 }).toBe(visitsBefore! + 1);
  await expect(toast(page)).toContainText(/^(Booked for|Visit saved)/);
  expect(await count()).toBe(before! + 1);
});

test("new visit: a phone number that is not a number says so and books nothing", async ({ page }, info) => {
  const w = await worldFor(info);
  const db = serviceClient();
  const total = async (table: "contacts" | "appointments") => (await db.from(table).select("id", { count: "exact", head: true }).eq("tenant_id", w.tenantId)).count;
  const [contactsBefore, visitsBefore] = [await total("contacts"), await total("appointments")];
  await open(page, w.owner, w, "view=day&date={day}");
  await page.getByRole("button", { name: "New visit" }).click();
  const d = newVisit(page);
  await d.getByLabel("Customer").selectOption({ label: "Someone new" });
  await d.getByLabel("Phone").fill("12");
  await fillNewVisit(page, w);
  await d.getByRole("button", { name: "Book visit" }).click();
  await expect(d.getByRole("alert")).toContainText("phone number");
  await expect(d.getByLabel("Phone")).toBeFocused();
  expect(await total("contacts")).toBe(contactsBefore);
  expect(await total("appointments")).toBe(visitsBefore);
});

test("mark done can be undone from the message, and No show is its own choice", async ({ page }, info) => {
  const w = await worldFor(info);
  const day = tenantDay(-2);
  const db = serviceClient();
  const mk = async (name: string, phone: string, from: string, to: string) => {
    const c = await db.from("contacts").insert({ tenant_id: w.tenantId, name, phone_e164: phone }).select("id").single();
    const r = await db
      .from("appointments")
      .insert({ tenant_id: w.tenantId, staff_id: w.people.alice.id, appointment_type_id: w.typeId, contact_id: c.data!.id, starts_at: at(day, from), ends_at: at(day, to), block_start: at(day, from), block_end: at(day, to), status: "confirmed", created_by_kind: "user" })
      .select("id")
      .single();
    if (r.error) throw new Error(r.error.message);
    return r.data.id as string;
  };
  const doneId = await mk("Una Undo", "+15550109911", "09:00", "10:00");
  const noShowId = await mk("Nora Noshow", "+15550109912", "11:00", "12:00");
  await open(page, w.owner, w, `view=day&date=${day}`);
  await visitButton(page, "Una Undo").click();
  await drawer(page).getByRole("button", { name: "Mark done" }).click();
  await expect(toast(page)).toContainText("Marked done.");
  expect((await visitRow(doneId)).status).toBe("completed");
  await toast(page).getByRole("button", { name: "Undo" }).click();
  await expect.poll(async () => (await visitRow(doneId)).status).toBe("confirmed");
  // On a phone the toast sits over the agenda: open the visit by keyboard.
  await visitButton(page, "Nora Noshow").focus();
  await page.keyboard.press("Enter");
  await drawer(page).getByRole("button", { name: "No show" }).click();
  await expect(toast(page)).toContainText("Marked no show.");
  expect((await visitRow(noShowId)).status).toBe("no_show");
  await toast(page).getByRole("button", { name: "Undo" }).click();
  await expect.poll(async () => (await visitRow(noShowId)).status).toBe("confirmed");
});

// ---------------------------------------------------------------- Q96

test("Q96 POL09/POL10: Day, Week, Month and List are one segmented control before New visit, and the range is one short line", async ({ page }, info) => {
  const w = await worldFor(info);
  await open(page, w.owner, w, "view=week&date={day}");
  const range = page.locator("p[aria-live=polite]").filter(visible).first();
  // The week that crosses New Year names both years; the exact words are pinned in appointments-range.test.ts.
  await expect(range).toHaveText(/^([A-Z][a-z]{2} \d{1,2}(-\d{1,2}| - [A-Z][a-z]{2} \d{1,2})(, \d{4})?|Dec \d{1,2}, \d{4} - Jan \d{1,2}, \d{4})$/);
  // One line: the text is not wrapped (a line is about 24px at this size).
  expect((await range.boundingBox())!.height).toBeLessThanOrEqual(28);
  const newVisit = page.getByRole("button", { name: "New visit" });
  if (projectOf(info) === "desktop") {
    const group = page.getByRole("group", { name: "View" });
    await expect(group.getByRole("button")).toHaveText(["Day", "Week", "Month", "List"]);
    await expect(group.getByRole("button", { name: "Week", exact: true })).toHaveAttribute("aria-pressed", "true");
    const g = (await group.boundingBox())!;
    const n = (await newVisit.boundingBox())!;
    expect(g.x + g.width).toBeLessThan(n.x); // the group comes first, with a gap before New visit
    await expect(newVisit).toHaveAttribute("data-variant", "default"); // the only filled button
    await group.getByRole("button", { name: "Month", exact: true }).focus();
    await page.keyboard.press("Enter");
    await expect(page).toHaveURL(/view=month/);
    await expect(page.locator("p[aria-live=polite]").filter(visible).first()).toHaveText(/^[A-Z][a-z]+( \d{4})?$/);
  }
  expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(0);
});

test("Q96 F05 (phone): after a move, the last visit can be scrolled clear of the toast that carries Undo", async ({ page }, info) => {
  test.skip(projectOf(info) !== "mobile", "the toast sits over the list only on the phone layout"); // tamper-ok: desktop's toast floats at the corner
  const w = await worldFor(info);
  await open(page, w.owner, w, "view=day&date={day}");
  await visitButton(page, "Mo Mover").click();
  await drawer(page).getByRole("button", { name: "Move to another time" }).click();
  await pickFirstFreeTime(page);
  await dialog(page).getByRole("button", { name: "Move here" }).click();
  await expect(toast(page)).toContainText(/^Moved to /);
  await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight));
  const last = page.getByTestId("day-agenda").filter(visible).getByRole("button").last();
  const t = (await toast(page).boundingBox())!;
  const l = (await last.boundingBox())!;
  expect(l.y + l.height).toBeLessThanOrEqual(t.y + 1);
});

// An empty week on purpose: no visit button inside the box, so the scroller itself must be the tab stop (axe scrollable-region-focusable).
test("Q95 B2 (desktop): the calendar's scrolling box is one named region with a tab stop, scrolls by key, and axe finds nothing serious", async ({ page }, info) => {
  test.skip(projectOf(info) !== "desktop", "FullCalendar is the desktop layout"); // tamper-ok: phones have the strip
  const w = await worldFor(info);
  await open(page, w.owner, w, "view=week&date=2031-01-08");
  await expect(screen(page)).toContainText("No visits this week.");
  const region = screen(page).locator("[role=region][tabindex='0']");
  await expect(region).toHaveCount(1);
  await expect(region).toHaveAttribute("aria-label", "Calendar");
  await region.focus();
  await expect(region).toBeFocused();
  expect(await region.evaluate((el) => el.scrollHeight > el.clientHeight)).toBe(true);
  for (const key of ["ArrowDown", "PageDown"]) {
    const before = await region.evaluate((el) => el.scrollTop);
    await page.keyboard.press(key);
    await expect.poll(() => region.evaluate((el) => el.scrollTop)).toBeGreaterThan(before);
  }
  await expectNoSeriousA11yViolations(page);
});
