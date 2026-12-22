import { randomUUID } from "node:crypto";
import { expect, test, type Page } from "@playwright/test";
import { expectNoSeriousA11yViolations, signInWithForm } from "./helpers";
import { createMemberSessionCreds, serviceClient } from "./world";

/**
 * X9: what a business that is not live yet is told. Each Playwright project (desktop 1440, mobile 390) owns one business that
 * signed itself up (signed_up_by set) and has not paid, so the same page shows the not-live Today, the setup marks and the invite hold.
 */
// Streamed (Suspense) pages briefly hold a hidden copy of the content: match visible elements only.
const visible = { visible: true } as const;
const world = { tenantId: "", ownerId: "", creds: { email: "", password: "" } };

function db() {
  if (!process.env.NEXT_PUBLIC_SUPABASE_URL) process.loadEnvFile(".env.local");
  return serviceClient();
}

test.beforeAll(async () => {
  const suffix = randomUUID().slice(0, 8);
  const client = db();
  const { data, error } = await client
    .from("tenants")
    .insert({ slug: `x9-${test.info().project.name}-${suffix}`, name: `First Run ${test.info().project.name} ${suffix}`, status: "onboarding", timezone: "America/New_York" })
    .select("id")
    .single();
  if (error) throw new Error(`could not seed the business: ${error.message}`);
  world.tenantId = data.id as string;
  const creds = await createMemberSessionCreds(client, world.tenantId, "owner", `Owner ${suffix}`);
  world.creds = creds;
  world.ownerId = creds.userId;
  // The unpaid, self-created case: the one the invite hold applies to.
  const { error: sError } = await client.from("tenants").update({ signed_up_by: creds.userId }).eq("id", world.tenantId);
  if (sError) throw new Error(`could not mark the business self-created: ${sError.message}`);
});

async function open(page: Page, path: string) {
  await signInWithForm(page, world.creds);
  await page.goto(path);
}

test("Today: a business that is not live never says all caught up, and points to setup", async ({ page }) => {
  await open(page, "/");
  const heading = page.getByRole("heading", { level: 1, name: "You are not live yet" });
  await expect(heading).toBeVisible();
  await expect(page.getByText("Calls show here once you are live.").filter({ visible: true })).toBeVisible();
  await expect(page.getByText(/all caught up/i)).toHaveCount(0);
  await expect(page.getByText("Nobody is waiting on you.")).toHaveCount(0);
  await expect(page.getByRole("link", { name: "Continue setting up oiee" })).toHaveAttribute("href", "/setup");
  await expectNoSeriousA11yViolations(page);
  // Once the business is live, the same page is all caught up again.
  await db().from("tenants").update({ status: "active" }).eq("id", world.tenantId);
  try {
    await page.reload();
    await expect(page.getByRole("heading", { level: 1, name: "You are all caught up" })).toBeVisible();
  } finally {
    await db().from("tenants").update({ status: "onboarding" }).eq("id", world.tenantId);
  }
});

test("Setup: steps show Done only from real records, and the count follows", async ({ page }) => {
  const client = db();
  await client.from("business_hours").delete().eq("tenant_id", world.tenantId);
  await open(page, "/setup");
  await expect(page.getByTestId("setup-progress").filter(visible)).toHaveText("0 of 5 steps done.");
  await expect(page.getByText("Done", { exact: true }).filter(visible)).toHaveCount(0);
  await expectNoSeriousA11yViolations(page);

  const { error } = await client.from("business_hours").insert({ tenant_id: world.tenantId, weekday: 1, opens: "08:00", closes: "17:00" });
  if (error) throw error;
  try {
    await page.reload();
    await expect(page.getByTestId("setup-progress").filter(visible)).toHaveText("1 of 5 steps done.");
    await expect(page.getByTestId("step-0-done").filter(visible)).toHaveText("Done");
    for (const i of [1, 2, 3, 4]) await expect(page.getByTestId(`step-${i}-done`).filter(visible)).toHaveCount(0);
    await expect(page.getByRole("heading", { level: 2, name: /Step 1\. Your business\s*Done/ })).toBeVisible();
    await expectNoSeriousA11yViolations(page);
  } finally {
    await client.from("business_hours").delete().eq("tenant_id", world.tenantId);
  }
});

test("Team: an owner is told invites wait for payment before the form, and the form says it is saved, not sent", async ({ page }) => {
  await open(page, "/settings/team");
  const held = page.getByTestId("invites-held").filter(visible);
  await expect(held).toHaveText("You can send invites once you've paid at Go live.");
  await expect(page.getByRole("button", { name: "Invite someone" })).toHaveAccessibleDescription("You can send invites once you've paid at Go live.");
  await page.getByRole("button", { name: "Invite someone" }).click();
  const dialog = page.getByRole("dialog");
  await expect(dialog).toContainText("Save the invite now. After you pay at Go live, press Resend to email it. They open the link and press Join.");
  await expect(dialog.getByRole("button", { name: "Save invite" })).toBeVisible();
  await expect(dialog.getByRole("button", { name: "Send invite" })).toHaveCount(0);
  await expectNoSeriousA11yViolations(page);
  await page.keyboard.press("Escape");
  await expect(page.getByRole("button", { name: "Invite someone" })).toBeFocused();
});

test("Team: a business that may send invites shows no hold", async ({ page }) => {
  await db().from("tenants").update({ signed_up_by: null }).eq("id", world.tenantId);
  try {
    await open(page, "/settings/team");
    await expect(page.getByRole("button", { name: "Invite someone" })).toBeVisible();
    await expect(page.getByTestId("invites-held")).toHaveCount(0);
    await page.getByRole("button", { name: "Invite someone" }).click();
    await expect(page.getByRole("dialog").getByRole("button", { name: "Send invite" })).toBeVisible();
  } finally {
    await db().from("tenants").update({ signed_up_by: world.ownerId }).eq("id", world.tenantId);
  }
});

test("Today: a lapsed business is told its receptionist is not taking calls, a manager too", async ({ page }) => {
  const client = db();
  const suffix = randomUUID().slice(0, 8);
  const must = <T>(r: { data: T | null; error: { message: string } | null }) => {
    if (r.error || !r.data) throw new Error(`could not seed the lapsed business: ${r.error?.message}`);
    return r.data;
  };
  const tenant = must(await client.from("tenants").insert({ slug: `q104-${suffix}`, name: `Lapsed ${suffix}`, status: "active", timezone: "America/New_York" }).select("id").single()) as { id: string };
  const creds = await createMemberSessionCreds(client, tenant.id, "manager", `Manager ${suffix}`);
  const customer = must(await client.from("billing_customers").insert({ tenant_id: tenant.id, stripe_customer_id: `cus_${suffix}` }).select("id").single()) as { id: string };
  must(await client.from("billing_subscriptions").insert({ tenant_id: tenant.id, customer_id: customer.id, stripe_subscription_id: `sub_${suffix}`, plan_code: "standard", status: "canceled", stripe_updated_at: new Date().toISOString() }).select("id").single());

  await signInWithForm(page, creds);
  await expect(page.getByRole("heading", { level: 1, name: "Your receptionist is not taking calls" })).toBeVisible();
  await expect(page.getByText("Callers are told to try again later. Owners can open Billing, or write to hello@oiee.io.").filter(visible)).toBeVisible();
  await expect(page.getByText(/all caught up|Nobody is waiting on you/)).toHaveCount(0);
  await expectNoSeriousA11yViolations(page);
});
