import { expect, test } from "@playwright/test";

// oiee.io is mapped to this machine for the browser only; the server decides by the Host header.
const PORT = Number(process.env.E2E_PORT ?? 3100);
test.use({
  baseURL: `http://oiee.io:${PORT}`,
  launchOptions: { args: ["--host-resolver-rules=MAP oiee.io 127.0.0.1"] },
});

test("oiee.io serves the site and Sign in goes to the app", async ({ page }) => {
  await page.goto("/");
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("oiee answers the calls you can’t pick up");
  await expect(page.getByText("$299").first()).toBeVisible();
  const signIn = page.getByRole("link", { name: "Sign in" }).first();
  await expect(signIn).toHaveAttribute("href", "https://app.oiee.io/auth/login");
  // The header action follows the build flag: "Get started" (a link to /auth/sign-up) when it is on, otherwise "Talk to us" and no sign-up link.
  // CI builds with SITE_SIGNUP_OPEN=true; the flag-off state is proved on staging before the flip.
  if (process.env.SITE_SIGNUP_OPEN === "true") {
    await expect(page.getByRole("link", { name: "Get started" }).first()).toHaveAttribute("href", /\/auth\/sign-up$/);
  } else {
    await expect(page.locator('a[href*="sign-up"]')).toHaveCount(0);
  }
});

test("the home page promises alerts, five setup steps and a plain price heading", async ({ page }) => {
  await page.goto("/");
  const main = page.locator("body");
  await expect(main).not.toContainText(/\b(texts?|texted|texting|SMS)\b/i);
  await expect(page.locator("#how li").nth(5)).toContainText("It puts the call in the oiee app and alerts you if it’s urgent.");
  await expect(main).not.toContainText(/only when a call is urgent/i);
  // Q88: what a caller's no to the recording drops.
  await expect(page.locator("#how")).toContainText("If a caller asks us not to keep the recording, we don’t keep the summary or transcript either.");
  await expect(page.getByRole("heading", { name: "Set up oiee in five steps" })).toBeVisible();
  await expect(page.locator("#setup li b")).toHaveText(["Your business", "What callers hear", "Your calendar", "Your oiee number", "Go live"]);
  await expect(page.getByRole("heading", { name: "What oiee costs" })).toBeVisible();
});

// P70: booking and transfer are not yet tried on real calls, so the home page must not say they work.
test("the home page does not promise booking or transfer yet", async ({ page }) => {
  await page.goto("/");
  const body = page.locator("body");
  await expect(body).toContainText("Not yet. Booking visits into your Google Calendar is being tested now. Until it’s ready, oiee takes the details and your team calls back.", { useInnerText: false });
  await expect(body).toContainText("It takes the details, saves a callback for your team, and alerts you about urgent calls.");
  await expect(body).not.toContainText(/books the visit|Booked|transfers urgent calls/, { useInnerText: false });
});

// Q121: approved words (2026-12-21); they may go live only once a test mail to hello@oiee.io has arrived and been answered.
test("the contact block says when a person replies", async ({ page }) => {
  await page.goto("/");
  await expect(page.locator("#contact")).toContainText("Write to us. A person replies within one business day, Monday to Friday, except public holidays.");
  await expect(page.locator("#contact").getByRole("link", { name: "hello@oiee.io" })).toHaveAttribute("href", "mailto:hello@oiee.io");
});

test("terms stay marked draft until the lawyer check; privacy is final", async ({ page }) => {
  await page.goto("/terms");
  await expect(page.getByRole("note")).toContainText("DRAFT");
  await page.goto("/privacy");
  await expect(page.getByRole("heading", { name: "Privacy Policy" })).toBeVisible();
  await expect(page.getByRole("note")).toHaveCount(0);
  await expect(page.getByRole("heading", { name: "Google Calendar" })).toBeVisible();
});

test("a dashboard path on oiee.io redirects to app.oiee.io", async ({ request }) => {
  const res = await request.get(`http://127.0.0.1:${PORT}/calls`, { headers: { host: "oiee.io" }, maxRedirects: 0 });
  expect(res.status()).toBe(307);
  expect(res.headers().location).toBe("https://app.oiee.io/calls");
});
