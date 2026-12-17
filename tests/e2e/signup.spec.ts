import { randomBytes, randomUUID } from "node:crypto";
import { expect, test, type Page } from "@playwright/test";
import { MAILPIT, waitForMail } from "../support/team";
import { expectNoSeriousA11yViolations } from "./helpers";
import { createTenant, serviceClient } from "./world";

/**
 * Self sign-up, in the browser: the form, the one neutral "Check your email" screen, and the link opened in a browser that
 * never saw the form (the Gmail app, another device). Synthetic people only; each test uses its own address.
 */
function db() {
  if (!process.env.NEXT_PUBLIC_SUPABASE_URL) process.loadEnvFile(".env.local");
  return serviceClient();
}

const password = () => `Syn-${randomBytes(12).toString("base64url")}9a`;

async function fillAndSubmit(page: Page, v: { business: string; email: string; password: string }) {
  await page.goto("/auth/sign-up");
  // A submit before React has attached is a plain browser submit that reloads and empties the fields (L-050).
  await page.waitForFunction(() => {
    const form = document.querySelector("form");
    return form !== null && Object.keys(form).some((k) => k.startsWith("__reactProps$"));
  });
  await page.getByLabel("Business name").fill(v.business);
  await page.getByLabel("Email").fill(v.email);
  await page.getByLabel("Password", { exact: true }).fill(v.password);
  await page.getByRole("button", { name: "Get started" }).click();
  await expect(page.getByRole("heading", { level: 1, name: "Check your email" })).toBeVisible();
}

/** The confirmation link from the caught email, as a person would open it. */
async function linkFromMail(email: string): Promise<string> {
  const mail = await waitForMail(email);
  const message = (await (await fetch(`${MAILPIT}/api/v1/message/${mail.id}`)).json()) as { HTML: string };
  const href = /href="([^"]*\/auth\/confirm\?[^"]*)"/.exec(message.HTML)?.[1];
  if (!href) throw new Error("no confirmation link in the email");
  // The email carries the Site URL (port 3000 locally); the suite's server is elsewhere, so keep only the path and query.
  const url = new URL(href.replaceAll("&amp;", "&"));
  return `${url.pathname}${url.search}`;
}

test("the form has three fields, the price line and the agreement line, and no serious accessibility problems", async ({ page }) => {
  await page.goto("/auth/sign-up");
  await expect(page.getByRole("heading", { level: 1, name: "Create your account" })).toBeVisible();
  // Business name, Email and Password (a password box reads as a textbox to the browser): no fourth field.
  await expect(page.getByRole("textbox")).toHaveCount(3);
  await expect(page.getByLabel("Password", { exact: true })).toBeVisible();
  await expect(page.getByText("No payment until you go live.")).toBeVisible();
  await expect(page.getByText("By continuing you agree to the")).toBeVisible();
  await expect(page.getByRole("link", { name: "Terms" })).toBeVisible();
  await expect(page.getByRole("link", { name: "Privacy Policy" })).toBeVisible();
  await page.getByLabel("Password", { exact: true }).fill("a-long-enough-pw");
  await page.getByRole("button", { name: "Show" }).click();
  await expect(page.getByLabel("Password", { exact: true })).toHaveAttribute("type", "text");
  await expectNoSeriousA11yViolations(page);
});

test("the sign-in page offers to create an account, and an expired link offers to start again", async ({ page }) => {
  await page.goto("/auth/login");
  await page.getByRole("link", { name: "Create an account" }).click();
  await expect(page).toHaveURL(/\/auth\/sign-up$/);
  await page.goto("/auth/error?reason=link_invalid");
  await page.getByRole("link", { name: "Start again" }).click();
  await expect(page).toHaveURL(/\/auth\/sign-up$/);
});

test("confirmation link opened in a fresh browser context lands on /setup with the new business active", async ({ page, browser }) => {
  const email = `signup-${randomUUID().slice(0, 8)}@synthetic.test`;
  const business = `Fresh Context Plumbing ${randomUUID().slice(0, 6)}`;
  await fillAndSubmit(page, { business, email, password: password() });
  const link = await linkFromMail(email);

  const fresh = await browser.newContext({ baseURL: test.info().project.use.baseURL });
  try {
    const other = await fresh.newPage();
    await other.goto(link);
    // /setup is built in its own change; what matters here is where /welcome sent the person and which business is open.
    await expect(other).toHaveURL(/\/setup$/);
    const { data: tenant } = await db().from("tenants").select("id, status").eq("name", business).single();
    expect(tenant?.status).toBe("onboarding");
    const cookie = (await fresh.cookies()).find((c) => c.name === "active_tenant");
    expect(cookie?.value).toBe(tenant?.id);

    // Today names the new business as the open one and offers the next step.
    await other.goto("/");
    await expect(other.getByText(business).first()).toBeVisible();
    await expect(other.getByRole("link", { name: "Continue setting up oiee" })).toBeVisible();
  } finally {
    await fresh.close();
  }
});

test("an existing account's sign-up shows the same check-email screen with Sign in and Forgot password", async ({ page }) => {
  const email = `signup-${randomUUID().slice(0, 8)}@synthetic.test`;
  const { error } = await db().auth.admin.createUser({ email, password: password(), email_confirm: true });
  if (error) throw error;
  await fillAndSubmit(page, { business: "Already Here Co", email, password: password() });
  await expect(page.getByText(email)).toBeVisible();
  await expect(page.getByRole("link", { name: "Sign in" })).toBeVisible();
  await expect(page.getByRole("link", { name: "Forgot password" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Send again" })).toBeVisible();
  // Nothing on the screen says the address was already registered.
  await expect(page.getByText(/already (registered|exists|in use)/i)).toHaveCount(0);
});

test("an invited address that signs up and confirms lands on /join with no new business", async ({ page, browser }) => {
  const email = `signup-${randomUUID().slice(0, 8)}@synthetic.test`;
  const business = `Invited Sign Up Co ${randomUUID().slice(0, 6)}`;
  const client = db();
  const host = await createTenant(client, "alpha");
  const { error } = await client.from("invitations").insert({ tenant_id: host.tenantId, email, role: "staff" });
  if (error) throw error;
  await fillAndSubmit(page, { business, email, password: password() });
  const link = await linkFromMail(email);

  const fresh = await browser.newContext({ baseURL: test.info().project.use.baseURL });
  try {
    const other = await fresh.newPage();
    await other.goto(link);
    await expect(other).toHaveURL(/\/join$/);
    const { count } = await client.from("tenants").select("id", { count: "exact", head: true }).eq("name", business);
    expect(count).toBe(0);
  } finally {
    await fresh.close();
  }
});
