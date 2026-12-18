import { expect, test, type Page } from "@playwright/test";
import { expectNoSeriousA11yViolations } from "./helpers";

/** Reset screen: whatever Auth answers, the person sees the same screen and never the provider's own message. */
const SENT = "If that address has an account, we sent a link to reset your password. It can take a few minutes. Check your spam folder too.";
const HELP = "No email after a few minutes? Check your spam folder, then tap Send again. Still nothing? Write to hello@oiee.io and we will help.";

async function ask(page: Page, email: string) {
  await page.goto("/auth/forgot-password");
  // A submit before React has attached is a plain browser submit that reloads and empties the field (L-050).
  await page.waitForFunction(() => {
    const form = document.querySelector("form");
    return form !== null && Object.keys(form).some((k) => k.startsWith("__reactProps$"));
  });
  await page.getByLabel("Email").fill(email);
  await page.getByRole("button", { name: "Send reset email" }).click();
}

test("429 or 500 from recover shows the same screen as an unknown address", async ({ page }) => {
  const email = "nobody-here@synthetic.test";
  // First the plain answer (an address with no account): this is the screen every other answer must match.
  await ask(page, email);
  await expect(page.getByText(SENT)).toBeVisible();
  await expect(page.getByText(HELP)).toBeVisible();
  await expectNoSeriousA11yViolations(page);

  const refusals = [
    { status: 429, body: { code: 429, error_code: "over_email_send_rate_limit", msg: "email rate limit exceeded" } },
    { status: 500, body: { code: 500, error_code: "unexpected_failure", msg: "Error sending recovery email" } },
    { status: 500, body: { msg: "Error sending recovery email" } },
  ];
  for (const r of refusals) {
    let hits = 0;
    await page.route("**/auth/v1/recover*", (route) => {
      hits += 1;
      return route.fulfill({ status: r.status, contentType: "application/json", body: JSON.stringify(r.body) });
    });
    await ask(page, email);
    await expect(page.getByText(SENT)).toBeVisible();
    expect(hits).toBe(1);
    await expect(page.getByText(/rate limit|error sending|unexpected/i)).toHaveCount(0);
    await page.unroute("**/auth/v1/recover*");
  }
});

test("a network failure on the reset form says to check the connection and keeps the address", async ({ page }) => {
  await page.route("**/auth/v1/recover*", (route) => route.abort("connectionrefused"));
  await ask(page, "nobody-here@synthetic.test");
  // By text: the route announcer is also a role="alert" on the page (L-034).
  await expect(page.getByText("Check your connection and try again.")).toBeVisible();
  await expect(page.getByLabel("Email")).toHaveValue("nobody-here@synthetic.test");
});
