import { randomBytes } from "node:crypto";
import { expect, test, type Page } from "@playwright/test";
import { createClient } from "@supabase/supabase-js";
import { createUserWithAuthenticator, nextTotpCode } from "../support/platform";
import { confirmPath, MAILPIT, waitForMail } from "../support/team";
import { expectNoSeriousA11yViolations, signInWithForm } from "./helpers";
import { createMemberSessionCreds, createTenant, serviceClient } from "./world";

/**
 * Q25b: a person who set up an authenticator app is at aal1 after a password reset link, and Auth refuses a new password from
 * an aal1 session ("AAL2 session is required"). The update-password page asks that person for the code first. A person with no
 * authenticator app sees the password form at once. For those two the person signs in with the password, which is the same aal1
 * session a reset link gives. The last two tests follow real email links through the Continue button.
 */
function db() {
  if (!process.env.NEXT_PUBLIC_SUPABASE_URL) process.loadEnvFile(".env.local");
  return serviceClient();
}

/** A person of a business (the app needs one to sign in), at aal1, on the update-password page. */
async function openUpdatePassword(page: Page, who: { email: string; password: string }) {
  await signInWithForm(page, who);
  await page.goto("/auth/update-password");
}

/** L-050: wait until the visible form carries React's props, or a fill is wiped and a click is a plain browser submit. */
async function formReady(page: Page) {
  await page.waitForFunction(() =>
    [...document.querySelectorAll("form")].some(
      (form) => (form as HTMLElement).offsetParent !== null && Object.keys(form).some((k) => k.startsWith("__reactProps$")),
    ),
  );
}

async function canSignIn(email: string, password: string): Promise<boolean> {
  const anon = createClient(process.env.NEXT_PUBLIC_SUPABASE_URL!, process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY!, { auth: { persistSession: false, autoRefreshToken: false } });
  return (await anon.auth.signInWithPassword({ email, password })).error === null;
}

test("a person with an authenticator app gives the code, then sets the new password", async ({ page }) => {
  test.setTimeout(120_000);
  const person = await createUserWithAuthenticator(db());
  const { tenantId } = await createTenant(db(), "mfa");
  await db().from("memberships").insert({ tenant_id: tenantId, user_id: person.userId, role: "staff" });
  const newPassword = `New-${randomBytes(12).toString("base64url")}7b`;
  await openUpdatePassword(page, person);

  // The code form comes first: there is no password field yet.
  await expect(page.getByRole("heading", { level: 1, name: "Check your code" })).toBeVisible();
  await expect(page.getByLabel("New password")).toHaveCount(0);
  await expectNoSeriousA11yViolations(page);
  await formReady(page);
  const code = page.getByLabel("Code from your authenticator app").filter({ visible: true });
  await code.fill("000000");
  await page.getByRole("button", { name: "Check code" }).click();
  await expect(page.getByRole("status").filter({ visible: true }).filter({ hasText: "That code is not right" })).toBeVisible();
  await expect(page.getByLabel("New password")).toHaveCount(0);

  await code.fill(await nextTotpCode(person));
  await page.getByRole("button", { name: "Check code" }).click();
  await expect(page.getByRole("heading", { level: 1, name: "Reset your password" })).toBeVisible({ timeout: 15_000 });
  await expect(page).toHaveURL(/\/auth\/update-password$/);
  await formReady(page);
  await page.getByLabel("New password").fill(newPassword);
  await page.getByRole("button", { name: "Save new password" }).click();
  await expect(page).not.toHaveURL(/\/auth\/update-password/, { timeout: 15_000 });
  expect(await canSignIn(person.email, newPassword)).toBe(true);
  expect(await canSignIn(person.email, person.password)).toBe(false);
});

test("a person with no authenticator app sees the password form at once", async ({ page }) => {
  const { tenantId } = await createTenant(db(), "plain");
  const person = await createMemberSessionCreds(db(), tenantId, "staff");
  const newPassword = `New-${randomBytes(12).toString("base64url")}7b`;
  await openUpdatePassword(page, person);
  await expect(page.getByRole("heading", { level: 1, name: "Reset your password" })).toBeVisible();
  await expect(page.getByLabel("Code from your authenticator app")).toHaveCount(0);
  await expectNoSeriousA11yViolations(page);
  await formReady(page);
  await page.getByLabel("New password").fill(newPassword);
  await page.getByRole("button", { name: "Save new password" }).click();
  await expect(page).not.toHaveURL(/\/auth\/update-password/, { timeout: 15_000 });
  expect(await canSignIn(person.email, newPassword)).toBe(true);
});

test("a reset link opened with no session says where to open it, and offers a new link", async ({ page }) => {
  // The browser that opens the link is not the one that asked for it, so the link made no session here.
  await page.goto("/auth/update-password");
  await expect(page.getByRole("heading", { level: 1, name: "This link cannot be used here" })).toBeVisible();
  await expect(page.getByText("Open the reset link in the same browser where you asked for it.")).toBeVisible();
  await expect(page.getByLabel("New password")).toHaveCount(0);
  await expectNoSeriousA11yViolations(page);
  await page.getByRole("link", { name: "Ask for a new link" }).click();
  await expect(page).toHaveURL(/\/auth\/forgot-password$/);
});

test("a reset link opened by a scanner first still works in another browser", async ({ page, browser, request }) => {
  const { tenantId } = await createTenant(db(), "reset");
  const person = await createMemberSessionCreds(db(), tenantId, "staff");
  const newPassword = `New-${randomBytes(12).toString("base64url")}7b`;
  await page.goto("/auth/forgot-password");
  await formReady(page);
  await page.getByLabel("Email").fill(person.email);
  await page.getByRole("button", { name: "Send reset email" }).click();
  await expect(page.getByRole("heading", { level: 1, name: "Check your email" })).toBeVisible();
  const mail = await waitForMail(person.email);
  const message = (await (await fetch(`${MAILPIT}/api/v1/message/${mail.id}`)).json()) as { HTML: string };
  // The local default template links to Auth itself; its `token` is what the hosted template gets as {{ .TokenHash }}.
  const token = /[?&]token=([^&"]+)/.exec(message.HTML.replaceAll("&amp;", "&"))?.[1] ?? "";
  expect(token).toMatch(/^pkce_/);
  const link = `/auth/confirm?token_hash=${encodeURIComponent(token)}&type=recovery`;
  expect((await request.head(link)).status()).toBe(200);
  expect((await request.get(link)).status()).toBe(200);

  const fresh = await browser.newContext({ baseURL: test.info().project.use.baseURL });
  try {
    const other = await fresh.newPage();
    await other.goto(link);
    await other.getByRole("button", { name: "Continue" }).click();
    await expect(other.getByRole("heading", { level: 1, name: "Reset your password" })).toBeVisible({ timeout: 15_000 });
    await formReady(other);
    await other.getByLabel("New password").fill(newPassword);
    await other.getByRole("button", { name: "Save new password" }).click();
    await expect(other).not.toHaveURL(/\/auth\/update-password/, { timeout: 15_000 });
    expect(await canSignIn(person.email, newPassword)).toBe(true);
  } finally {
    await fresh.close();
  }
});

test("the button works without JavaScript and can be pressed again after Back", async ({ page, browser }) => {
  const { tenantId } = await createTenant(db(), "nojs");
  const person = await createMemberSessionCreds(db(), tenantId, "staff");
  const noScript = await browser.newContext({ baseURL: test.info().project.use.baseURL, javaScriptEnabled: false });
  try {
    const plain = await noScript.newPage();
    await plain.goto(await confirmPath(db(), person.email, "magiclink"));
    await plain.getByRole("button", { name: "Continue" }).click();
    // /join needs a session, so staying there shows the press signed the person in.
    await expect(plain).toHaveURL(/\/join$/);
  } finally {
    await noScript.close();
  }

  await page.goto("/auth/confirm?token_hash=made-up&type=email");
  const button = page.getByRole("button", { name: "Continue" });
  await button.click();
  await expect(page).toHaveURL(/\/auth\/error\?reason=link_invalid$/);
  await page.goBack();
  await expect(button).toBeEnabled();
});

test("the error page for a dead reset link offers a new one", async ({ page }) => {
  await page.goto("/auth/error?reason=reset_invalid");
  await page.getByRole("link", { name: "Ask for a new link" }).click();
  await expect(page).toHaveURL(/\/auth\/forgot-password$/);
});
