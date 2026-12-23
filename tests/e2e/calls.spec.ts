import { expect, test } from "@playwright/test";
import { expectNoSeriousA11yViolations, hydrated, signIn } from "./helpers";
import { loadWorld } from "./world";

const world = loadWorld();

test("unauthenticated visitors are sent to sign in", async ({ page }) => {
  await page.goto("/calls");
  await expect(page).toHaveURL(/\/auth\/login\?next=%2Fcalls$/);
  await expect(page.getByRole("heading", { name: "Sign in" })).toBeVisible();
  await expectNoSeriousA11yViolations(page);
});

test("owner sees own calls, transcript, and can set follow-up", async ({ page }, info) => {
  const callId = world.aCallIds[info.project.name as "desktop" | "mobile"];
  await signIn(page, world.ownerA);
  await expectNoSeriousA11yViolations(page);

  // The list shows 25 calls, newest first, and other specs add newer calls to this business: look for this spec's own calls by number.
  await page.goto("/calls?q=555010010");
  await expect(page.getByRole("heading", { name: "Calls" })).toBeVisible();
  const main = page.locator("main").filter({ visible: true });
  await expect(main.getByRole("link", { name: /\(555\) 010-0100/ }).filter({ visible: true }).first()).toBeVisible();
  await expect(main.getByText("(555) 010-0777")).toHaveCount(0);
  // Calls that need the owner carry a "Needs you" pill, and the filter link uses ?needs=1.
  await expect(main.locator("span", { hasText: /^Needs you$/ }).filter({ visible: true }).first()).toBeVisible();
  await expect(main.getByRole("link", { name: "Needs you", exact: true })).toHaveAttribute("href", /outcome=needs/);
  await expectNoSeriousA11yViolations(page);

  await expect(page.getByRole("link", { name: "Needs you", exact: true })).toBeVisible();
  // The old follow-up URL still works and selects the same filter.
  await page.goto("/calls?followUp=needs_action");
  await expect(page.getByRole("link", { name: "Needs you", exact: true })).toHaveAttribute("aria-current", "page");

  await page.goto(`/calls/${callId}`);
  const transcript = page.getByRole("list", { name: "Transcript" });
  await expect(transcript.getByText("Hi, my roof is leaking.")).toBeVisible();
  await expect(transcript.getByText("Caller")).toBeVisible();
  await expect(page.getByText("The recording is being saved. It will appear here soon.", { exact: false }).filter({ visible: true })).toBeVisible();
  await expectNoSeriousA11yViolations(page);

  // An unsorted call needs the owner, so the button reads "Mark done"; Reopen takes it back.
  await expect(page.getByText("Why it is here: Not sorted yet, take a look").filter({ visible: true })).toBeVisible();
  await page.getByRole("button", { name: "Mark done" }).click();
  await expect(page.getByRole("status")).toContainText("Marked as done.");
  await page.getByRole("button", { name: "Reopen" }).click();
  await expect(page.getByRole("status")).toContainText("Marked as needing follow-up.");
  await expect(page.getByText("Why it is here: Flagged for follow-up").filter({ visible: true })).toBeVisible();
  await page.goto("/");
  await expect(page.getByRole("heading", { level: 1, name: /callers? needs? you/ })).toBeVisible();

  // A handled call offers "Flag for follow-up" (read-only check on the seeded booked call).
  await page.goto(`/calls/${world.bookedCallId}`);
  await expect(page.getByRole("button", { name: "Flag for follow-up" })).toBeVisible();

  // Q148: that caller asked to be rung on another number: it is dialled, and the one they called from stays beside it.
  const shown = page.locator("main").filter({ visible: true });
  await expect(shown.getByRole("link", { name: "Call back", exact: true })).toHaveAttribute("href", "tel:+15550100142");
  // By href: the customer link under the heading carries the same number as its name.
  await expect(shown.locator('a[href="tel:+15550100222"]')).toHaveText("(555) 010-0222");
  await expect(shown.getByText("after 4", { exact: true })).toBeVisible();
  await expectNoSeriousA11yViolations(page);
});

test("Q160: a follow-up change that cannot reach the server says so in an alert", async ({ page }) => {
  await signIn(page, world.ownerA);
  await page.goto(`/calls/${world.bookedCallId}`);
  const flag = page.getByRole("button", { name: "Flag for follow-up" });
  await hydrated(page, flag);
  await page.route(`**/calls/${world.bookedCallId}`, (route) => (route.request().method() === "POST" ? route.abort() : route.continue()));
  await flag.click();
  await expect(page.getByRole("alert").filter({ hasText: "That change could not be saved. Try again." })).toBeVisible();
});

test("another tenant's owner cannot see or open tenant A calls", async ({ page }, info) => {
  await signIn(page, world.ownerB);
  await page.goto("/calls");
  await expect(page.locator("main").getByRole("link", { name: /\(555\) 010-0777/ }).filter({ visible: true }).first()).toBeVisible();
  await expect(page.locator("main").getByText("(555) 010-0100")).toHaveCount(0);
  // Streaming (PPR) responses commit 200 before notFound() resolves; the guarantee tested is
  // that no tenant A data is rendered and the page does not confirm the call exists.
  await page.goto(`/calls/${world.aCallIds[info.project.name as "desktop" | "mobile"]}`);
  await expect(page.getByRole("heading", { name: "Call not found" })).toBeVisible();
  await expect(page.getByText("Hi, my roof is leaking.")).toHaveCount(0);
  await expect(page.locator('meta[name="robots"][content*="noindex"]').first()).toHaveCount(1);
});

test("no Content-Security-Policy violations and keyboard focus is visible", async ({ page }, info) => {
  const cspErrors: string[] = [];
  page.on("console", (msg) => {
    if (/Content[- ]Security[- ]Policy|Refused to (load|execute|connect|apply)/i.test(msg.text())) cspErrors.push(msg.text());
  });
  await signIn(page, world.ownerA);
  for (const path of ["/", "/calls", `/calls/${world.aCallIds[info.project.name as "desktop" | "mobile"]}`]) {
    await page.goto(path);
    await expect(page.locator("main h1")).toBeVisible();
  }
  expect(cspErrors).toEqual([]);

  const res = await page.goto("/calls");
  const policy = res?.headers()["content-security-policy"] ?? "";
  expect(policy).toContain("frame-ancestors 'none'");
  expect(policy).toContain("object-src 'none'");

  // Tab through the first interactive elements: each focused element must show a non-zero
  // outline or box-shadow ring (WCAG 2.4.7), not rely on the browser default being hidden.
  for (let i = 0; i < 6; i += 1) {
    await page.keyboard.press("Tab");
    const style = await page.evaluate(() => {
      const el = document.activeElement as HTMLElement | null;
      if (!el || el === document.body) return null;
      const cs = getComputedStyle(el);
      return { tag: el.tagName, outline: cs.outlineStyle !== "none" && parseFloat(cs.outlineWidth) > 0, ring: cs.boxShadow !== "none" };
    });
    if (style) expect(style.outline || style.ring, `focus not visible on ${style.tag} (tab ${i + 1})`).toBe(true);
  }
});
