import { randomUUID } from "node:crypto";
import { expect, test } from "./fixtures";
import { expectNoSeriousA11yViolations, signIn } from "./helpers";
import { loadWorld, serviceClient } from "./world";

/**
 * Bug batch 1, shell job: A7 (return path through sign-in), A11 (honest dead ends), A8 (recording panel),
 * A5 calls half (name search), Chips, T1 (pane agrees with the card). Every row is this project's own (L-006).
 */
const world = loadWorld();
const visible = { visible: true } as const;

const db = () => {
  if (!process.env.NEXT_PUBLIC_SUPABASE_URL) process.loadEnvFile(".env.local");
  return serviceClient();
};

/** Half a second of silence as a WAV file (8 kHz, 8-bit, mono). */
function silentWav(): Blob {
  const samples = 4000;
  const buf = Buffer.alloc(44 + samples, 128);
  buf.write("RIFF", 0);
  buf.writeUInt32LE(36 + samples, 4);
  buf.write("WAVEfmt ", 8);
  buf.writeUInt32LE(16, 16);
  buf.writeUInt16LE(1, 20);
  buf.writeUInt16LE(1, 22);
  buf.writeUInt32LE(8000, 24);
  buf.writeUInt32LE(8000, 28);
  buf.writeUInt16LE(1, 32);
  buf.writeUInt16LE(8, 34);
  buf.write("data", 36);
  buf.writeUInt32LE(samples, 40);
  return new Blob([buf], { type: "audio/wav" });
}

test.describe("A7 and A11: signed out", () => {
  test("a signed-out visit carries the path through sign-in and lands there", async ({ page, mine }) => {
    const callId = await mine.call({ caller_e164: mine.phone(0) });
    await page.goto(`/calls/${callId}?x=1`);
    await expect(page).toHaveURL(new RegExp(`/auth/login\\?next=${encodeURIComponent(`/calls/${callId}?x=1`).replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}$`));
    await page.waitForFunction(() => {
      const form = document.querySelector("form");
      return form !== null && Object.keys(form).some((k) => k.startsWith("__reactProps$"));
    });
    await page.getByLabel("Email").fill(world.staffA.email);
    await page.getByLabel("Password").fill(world.staffA.password);
    await page.getByRole("button", { name: "Sign in" }).click();
    await expect(page).toHaveURL(new RegExp(`/calls/${callId}\\?x=1$`), { timeout: 15_000 });
    await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
  });

  test("a hostile next value lands on Today", async ({ page }) => {
    await page.goto("/auth/login?next=//evil.example");
    await page.waitForFunction(() => {
      const form = document.querySelector("form");
      return form !== null && Object.keys(form).some((k) => k.startsWith("__reactProps$"));
    });
    await page.getByLabel("Email").fill(world.staffA.email);
    await page.getByLabel("Password").fill(world.staffA.password);
    await page.getByRole("button", { name: "Sign in" }).click();
    await expect(page).toHaveURL(/localhost:\d+\/(\?pane=[0-9a-f-]{36})?$/, { timeout: 15_000 });
  });

  test("a save after the session ended says so and the link returns to the same page", async ({ page, mine }) => {
    const callId = await mine.call({ caller_e164: mine.phone(1) });
    await signIn(page, world.ownerA);
    await page.goto(`/calls/${callId}`);
    const mark = page.getByRole("button", { name: "Mark done" });
    await expect(mark).toBeVisible();
    await page.context().clearCookies();
    await mark.click();
    const notice = page.getByRole("alert").filter({ hasText: "You have been signed out." });
    await expect(notice).toContainText("You have been signed out. Sign in to continue.");
    await expect(notice.getByRole("link", { name: "Sign in" })).toHaveAttribute("href", `/auth/login?next=${encodeURIComponent(`/calls/${callId}`)}`);
    await expect(page.getByText("Try again")).toHaveCount(0);
    await notice.getByRole("link", { name: "Sign in" }).click();
    await expect(page).toHaveURL(/\/auth\/login\?next=/);
  });
});

test.describe("A11: dead ends", () => {
  test("not found keeps the look and offers one way on", async ({ page }) => {
    await signIn(page, world.ownerA);
    await page.goto("/this-page-does-not-exist");
    await expect(page.getByRole("heading", { level: 1, name: "Page not found" })).toBeVisible();
    await expect(page.getByText("This page does not exist, or the link is out of date.").filter(visible)).toBeVisible();
    await expectNoSeriousA11yViolations(page);
    await page.getByRole("link", { name: "Go to Today" }).click();
    // Today records the call its pane shows in the URL (?pane=), so the path alone is what must be Today.
    await expect(page).toHaveURL(/\/(\?pane=[0-9a-f-]{36})?$/);
  });

  test("a signed-in person with no business sees the no-access page with Sign out, not a loop", async ({ page }) => {
    const o = { db: db() };
    const email = `e2e-noaccess-${randomUUID().slice(0, 8)}@synthetic.test`;
    const password = `Syn-${randomUUID()}9a`;
    const { error } = await o.db.auth.admin.createUser({ email, password, email_confirm: true });
    if (error) throw error;
    await page.goto("/auth/login");
    await page.waitForFunction(() => {
      const form = document.querySelector("form");
      return form !== null && Object.keys(form).some((k) => k.startsWith("__reactProps$"));
    });
    await page.getByLabel("Email").fill(email);
    await page.getByLabel("Password").fill(password);
    await page.getByRole("button", { name: "Sign in" }).click();
    await expect(page).toHaveURL(/\/auth\/error\?reason=no_membership/, { timeout: 15_000 });
    await expect(page.getByRole("heading", { level: 1, name: "You no longer have access to this business" })).toBeVisible();
    await expect(page.getByRole("link", { name: "Back to sign in" })).toHaveCount(0);
    await expectNoSeriousA11yViolations(page);
    await page.getByRole("button", { name: "Sign out" }).click();
    await expect(page).toHaveURL(/\/auth\/login$/);
  });
});

test.describe("A8: recording panel", () => {
  test("says the truth for each state, and a played-after-expiry link is renewed without a reload", async ({ page, mine }) => {
    const o = { alpha: world.alpha.tenantId, db: db() };
    const none = await mine.call({ caller_e164: mine.phone(2), recording_state: "none" });
    const lost = await mine.call({ caller_e164: mine.phone(3), recording_state: "available" });
    const good = await mine.call({ caller_e164: mine.phone(4), recording_state: "available" });
    const key = (id: string) => `${o.alpha}/${id}/audio.wav`;
    const up = await o.db.storage.from("recordings").upload(key(good), silentWav(), { upsert: true, contentType: "audio/wav" });
    expect(up.error).toBeNull();
    for (const id of [lost, good]) {
      const { error } = await o.db.from("calls").update({ audio_object_key: key(id) }).eq("id", id);
      expect(error).toBeNull();
    }
    await signIn(page, world.ownerA);

    // The record says there is none: only then does the page say so.
    await page.goto(`/calls/${none}`);
    await expect(page.getByText("No recording exists for this call.").filter(visible)).toBeVisible();

    // A recording exists but its file cannot be linked: not "no recording".
    await page.goto(`/calls/${lost}`);
    await expect(page.getByText("The recording could not be loaded.").filter(visible)).toBeVisible();
    await expect(page.getByText("No recording exists for this call.")).toHaveCount(0);
    await expect(page.getByRole("button", { name: "Try again" })).toBeVisible();
    await expectNoSeriousA11yViolations(page);

    // The file arrives: Try again finds it, no reload.
    const up2 = await o.db.storage.from("recordings").upload(key(lost), silentWav(), { upsert: true, contentType: "audio/wav" });
    expect(up2.error).toBeNull();
    await page.getByRole("button", { name: "Try again" }).click();
    await expect(page.getByLabel("Call recording").filter(visible)).toBeVisible();

    // An expired link: play fetches a fresh one and plays, without a page reload.
    await page.goto(`/calls/${good}`);
    const audio = page.getByLabel("Call recording").filter(visible);
    await expect(audio).toBeVisible();
    // The server sends the player before the page has attached its handlers; a play pressed in that gap fails
    // with nobody listening. Wait until the player is wired up, as a person's click after load would be.
    await expect.poll(async () => audio.evaluate((a) => Object.keys(a).some((k) => k.startsWith("__reactProps")))).toBe(true);
    await page.evaluate(() => {
      (window as unknown as { __kept: boolean }).__kept = true;
    });
    await audio.evaluate((a: HTMLAudioElement) => {
      a.src = a.src.replace(/token=[^&]+/, "token=expired");
    });
    const expiredSrc = await audio.evaluate((a: HTMLAudioElement) => a.src);
    expect(expiredSrc).toContain("token=expired");
    await audio.evaluate((a: HTMLAudioElement) => a.play().catch(() => undefined));
    await expect.poll(async () => audio.evaluate((a: HTMLAudioElement) => a.src), { timeout: 15_000 }).not.toContain("token=expired");
    await expect.poll(async () => audio.evaluate((a: HTMLAudioElement) => a.error === null && a.readyState >= 1), { timeout: 15_000 }).toBe(true);
    expect(await page.evaluate(() => (window as unknown as { __kept?: boolean }).__kept)).toBe(true);
    await expect(page.getByText("The recording could not be loaded.")).toHaveCount(0);
  });
});

test.describe("A5 (calls): name search", () => {
  test("finds a call by the caller's name, and says when the input is too short", async ({ page, mine }) => {
    const name = `Zelda Quillon w${mine.slot}`;
    const phone = mine.phone(5);
    const contactId = await mine.customer(name, phone);
    const callId = await mine.call({ caller_e164: phone, contact_id: contactId, disposition: "info_only" });
    await signIn(page, world.ownerA);

    await page.goto("/calls?q=quillon");
    const main = page.locator("main").filter({ visible: true });
    await expect(main.getByText(/matching "quillon"/).filter(visible)).toBeVisible();
    await expect(main.locator(`a[href="/calls/${callId}"]`).filter(visible).first()).toBeVisible();
    // The list names the caller: a first-day owner finds the customer by name without opening the call (F02).
    await expect(main.locator(`a[href="/calls/${callId}"]`).filter(visible).first()).toContainText(name);
    await expect(main.getByText("(555) 010-0100")).toHaveCount(0);

    // Typing it in the box does the same, case does not matter.
    await page.goto("/calls");
    await page.getByLabel("Name or number").fill(`QUILLON w${mine.slot}`);
    await page.getByRole("button", { name: "Search" }).click();
    await expect(main.locator(`a[href="/calls/${callId}"]`).filter(visible).first()).toBeVisible();

    // Too short: say so, do not show the whole list as if it were a result.
    await page.goto("/calls?q=zq");
    await expect(main.getByText("Type at least 3 digits or letters").filter(visible)).toBeVisible();
    await expect(main.locator('a[href^="/calls/"]')).toHaveCount(0);
    await expect(main.getByText("No calls yet")).toHaveCount(0);

    // A name that matches nothing says what was searched.
    await page.goto("/calls?q=nobodyherexyz");
    await expect(main.getByText("No calls match these filters").filter(visible)).toBeVisible();
    await expect(main.getByText(/matching "nobodyherexyz"/).filter(visible)).toBeVisible();
  });
});

test.describe("Chips: outcome filter", () => {
  test("is one scrollable row with a cue on a phone, and Not sorted yet stays on one line", async ({ page }, info) => {
    await signIn(page, world.ownerA);
    await page.goto("/calls");
    const nav = page.getByRole("navigation", { name: "Filter calls by outcome" });
    const chips = nav.getByRole("link");
    // The cue is the nav's sibling; reaching it from the role-found nav (which skips the hidden streamed copy)
    // pins one copy for both the positive and the absence check (L-034).
    const more = nav.locator("xpath=..").getByTestId("chips-more");
    const unsorted = nav.getByRole("link", { name: "Not sorted yet" });
    await expect(unsorted).toBeVisible();
    const boxes = await chips.evaluateAll((els) => els.map((e) => e.getBoundingClientRect()));
    const top = boxes[0]!.top;
    const heights = new Set(boxes.map((b) => Math.round(b.height)));
    // One row at every width (P03).
    expect(boxes.every((b) => Math.abs(b.top - top) < 1), "all chips are on one row").toBe(true);
    if (info.project.name === "mobile") {
      expect(await nav.evaluate((el) => el.scrollWidth > el.clientWidth)).toBe(true);
      await expect(more).toBeVisible();
      // Keyboard reach: focusing the last chip scrolls it into view and the cue goes away.
      await unsorted.focus();
      await expect(unsorted).toBeFocused();
      await expect.poll(() => nav.evaluate((el) => el.scrollLeft)).toBeGreaterThan(0);
      await expect(more).toBeHidden();
    } else {
      expect(heights.size, "every chip is one line high").toBe(1);
      const box = await unsorted.boundingBox();
      expect(box!.height).toBeLessThanOrEqual(46);
    }
  });
});

test.describe("T1: the pane agrees with the card", () => {
  test("shows the caller's most urgent reason and which call it comes from; no stray dash", async ({ page, mine }) => {
    const g = await mine.group();
    await signIn(page, world.ownerA);
    await page.goto(`/?call=${g.newest}`);
    const why = page.getByText(/Why it is here:/).filter(visible);
    await expect(why).toContainText("Why it is here: Asked for a call back (from the");
    await expect(why).toContainText(/call\)$/);
    await expect(why).not.toContainText("Not sorted yet");
    // A call without a length shows the time alone.
    const noLength = await mine.call({ caller_e164: mine.phone(6), duration_seconds: null });
    await page.goto(`/calls/${noLength}`);
    const meta = page.locator("main p.tabular").first();
    await expect(meta).toBeVisible();
    expect(await meta.innerText()).not.toMatch(/·|\s-$/);
  });
});

test.describe("Skip link (F07)", () => {
  test("is the first Tab stop on every screen and moves focus to the main area", async ({ page }) => {
    await signIn(page, world.ownerA);
    await page.goto("/calls");
    await expect(page.getByRole("heading", { name: "Calls" })).toBeVisible();
    await page.keyboard.press("Tab");
    const skip = page.getByRole("link", { name: "Skip to content" });
    await expect(skip).toBeFocused();
    await expect(skip).toBeVisible();
    await page.keyboard.press("Enter");
    await expect(page.locator("main#main-content").filter(visible)).toBeFocused();
    // The next Tab lands inside the page, not back in the sidebar.
    await page.keyboard.press("Tab");
    expect(await page.evaluate(() => document.activeElement?.closest("main") !== null)).toBe(true);
  });
});
