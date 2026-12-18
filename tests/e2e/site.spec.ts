import { expect, test } from "@playwright/test";

// oiee.io is mapped to this machine for the browser only; the server decides by the Host header.
const PORT = Number(process.env.E2E_PORT ?? 3100);
test.use({
  baseURL: `http://oiee.io:${PORT}`,
  launchOptions: { args: ["--host-resolver-rules=MAP oiee.io 127.0.0.1"] },
});

test("oiee.io serves the site and Sign in goes to the app", async ({ page }) => {
  await page.goto("/");
  await expect(page.getByRole("heading", { level: 1 })).toContainText("oiee answers the calls you can’t pick up.");
  await expect(page.getByText("$299").first()).toBeVisible();
  const signIn = page.getByRole("link", { name: "Sign in" }).first();
  await expect(signIn).toHaveAttribute("href", "https://app.oiee.io/auth/login");
  // Sign-up is dark by default: the header action is "Talk to us", never a link to /auth/sign-up.
  await expect(page.locator('a[href*="sign-up"]')).toHaveCount(0);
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
