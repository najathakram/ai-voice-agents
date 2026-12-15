import { randomUUID } from "node:crypto";
import { expect, test, type BrowserContext, type Page } from "@playwright/test";
import { createPlatformAdmin, nextTotpCode, type AdminPerson } from "../support/platform";
import { expectNoSeriousA11yViolations } from "./helpers";
import { serviceClient } from "./world";

/**
 * Q51: the setup fee refund card on /admin/tenants/[id]. One business per Playwright project, paid long enough ago that the
 * 14 days and the settle time are over, one real looking call and one call too short. Pick the call, end the refund, check
 * again, then approve. The job's own move (eligible to proposed) is a service call here, standing in for the billing job. Needs
 * the same local stack as admin.spec.ts (TOTP on). Synthetic data only; Stripe is never called.
 */
test.describe.configure({ mode: "serial" });

type Cookies = Parameters<BrowserContext["addCookies"]>[0];
const world: { admin: AdminPerson | null; aal1: Cookies; aal2: Cookies; tenantId: string; name: string; refundId: string } = {
  admin: null, aal1: [], aal2: [], tenantId: "", name: "", refundId: "",
};

function db() {
  if (!process.env.NEXT_PUBLIC_SUPABASE_URL) process.loadEnvFile(".env.local");
  return serviceClient();
}
async function ok<T extends { error: { message: string } | null }>(p: PromiseLike<T>, what: string): Promise<T> {
  const r = await p;
  if (r.error) throw new Error(`${what}: ${r.error.message}`);
  return r;
}
async function reactReady(page: Page) {
  await page.waitForFunction(() => [...document.querySelectorAll("button")].some((b) => Object.keys(b).some((k) => k.startsWith("__reactProps$"))));
}

test.beforeAll(async ({ browser }) => {
  test.setTimeout(120_000);
  const info = test.info();
  const n = `${info.project.name}${randomUUID().slice(0, 8)}`;
  world.admin = await createPlatformAdmin(db());
  const tenant = await ok(db().from("tenants").insert({ slug: `refund-${n}`, name: `Refund ${n}`, status: "active", timezone: "America/New_York" }).select("id, name").single(), "tenant");
  world.tenantId = tenant.data!.id as string;
  world.name = tenant.data!.name as string;
  const agent = await ok(db().from("agents").insert({ tenant_id: world.tenantId, provider_agent_id: `agent_${n}`, provider_project_id: `proj_${n}`, name: "receptionist", status: "active" }).select("id").single(), "agent");
  const rpc = async (fn: string, args: Record<string, unknown>) => ok(db().rpc(fn, args), fn);
  await rpc("billing_link_customer", { p_tenant_id: world.tenantId, p_stripe_customer_id: `cus_${n}` });
  await rpc("billing_record_checkout_terms", { p_tenant_id: world.tenantId, p_setup_cents: 59_900 });
  const now = Date.now();
  await rpc("billing_apply_subscription", {
    p_stripe_customer_id: `cus_${n}`, p_stripe_subscription_id: `sub_${n}`, p_plan_code: "standard", p_status: "active", p_pause_collection: false,
    p_cancel_at_period_end: false, p_current_period_start: new Date(now - 15 * 864e5).toISOString(), p_current_period_end: new Date(now + 15 * 864e5).toISOString(),
    p_canceled_at: null, p_stripe_updated_at: new Date().toISOString(),
  });
  const paid = await rpc("billing_record_first_payment", {
    p_stripe_customer_id: `cus_${n}`, p_stripe_subscription_id: `sub_${n}`, p_stripe_invoice_id: `in_${n}`, p_payment_intent_id: `pi_${n}`, p_charge_id: `ch_${n}`,
    p_currency: "usd", p_setup_line_cents: 59_900, p_setup_tax_cents: 0, p_amount_captured_cents: 89_800, p_amount_refunded_cents: 0, p_paid_at: new Date(now).toISOString(),
  });
  world.refundId = (paid.data as { d4_id: string }).d4_id;
  await ok(db().from("billing_payments").update({ paid_at: new Date(now - 15 * 864e5).toISOString() }).eq("tenant_id", world.tenantId), "paid_at");
  await ok(db().from("setup_fee_refunds").update({ window_ends_at: new Date(now - 3 * 36e5).toISOString() }).eq("id", world.refundId), "window");
  const snap = (conv: string, call: Record<string, unknown>) =>
    rpc("apply_call_snapshot", { p_tenant_id: world.tenantId, p_agent_id: agent.data!.id, p_provider_conversation_id: `e2e-${n}-${conv}`, p_call: call, p_turns: [], p_full: true, p_event_at: new Date().toISOString() });
  const started = new Date(now - 5 * 864e5).toISOString();
  await snap("real", { status: "completed", started_at: started, duration_seconds: 95, caller_e164: "+15550001234", dialed_e164: "+15550009999" });
  await snap("short", { status: "completed", started_at: started, duration_seconds: 4, caller_e164: "+15550001235", dialed_e164: "+15550009999" });
  await rpc("refund_transition", { p_id: world.refundId, p_from: "eligible", p_to: "proposed", p_evidence: { completed_calls: 2 } });
  // Sign in once (aal1) and keep the cookies, as admin.spec.ts does.
  const context = await browser.newContext({ baseURL: info.project.use.baseURL });
  const page = await context.newPage();
  await page.goto("/auth/login");
  await page.waitForFunction(() => {
    const form = document.querySelector("form");
    return form !== null && Object.keys(form).some((k) => k.startsWith("__reactProps$"));
  });
  await page.getByLabel("Email").fill(world.admin.email);
  await page.getByLabel("Password").fill(world.admin.password);
  await page.getByRole("button", { name: "Sign in" }).click();
  await page.waitForURL((url) => !url.pathname.startsWith("/auth/login"), { timeout: 15_000 });
  world.aal1 = (await context.storageState()).cookies;
  await context.close();
});

test.afterAll(async () => {
  // The audit trail is append-only, so the business stays; its refund row must not stay in the job's way.
  if (world.refundId) await db().from("setup_fee_refunds").delete().eq("id", world.refundId);
});

async function state() {
  return (await db().from("setup_fee_refunds").select("state, first_real_call_id, decided_by").eq("id", world.refundId).single()).data!;
}

test("the code check saves the admin session the later tests reuse", async ({ page }) => {
  test.setTimeout(120_000);
  await page.context().addCookies(world.aal1);
  await page.goto("/admin/verify");
  await page.waitForFunction(() => [...document.querySelectorAll("form")].some((f) => Object.keys(f).some((k) => k.startsWith("__reactProps$"))));
  await page.getByLabel("Code from your authenticator app").filter({ visible: true }).fill(await nextTotpCode(world.admin!));
  await page.getByRole("button", { name: "Check code" }).click();
  await expect(page).toHaveURL(/\/admin$/, { timeout: 15_000 });
  world.aal2 = (await page.context().storageState()).cookies;
});

test("pick a call, end the refund, check again, then approve", async ({ page }) => {
  await page.context().addCookies(world.aal2);
  await page.goto(`/admin/tenants/${world.tenantId}`);
  const card = page.getByTestId("refund-card");
  await expect(card.getByRole("heading", { name: "Setup fee refund" })).toBeVisible();
  await reactReady(page);
  await expect(card).toContainText("Waiting for your decision. $599.00 with tax.");
  // Only the 95 second call may be real; no caller number is on the page.
  await expect(card.getByText("Calls that may be real (1)")).toBeVisible();
  expect(await card.innerText()).not.toMatch(/\+1555|transcript|summary/i);
  const noRefund = card.getByRole("button", { name: "No refund: this was a real call" });
  await expect(noRefund).toBeDisabled();
  await expect(card).toContainText("Pick the call first");
  await expectNoSeriousA11yViolations(page);

  await card.getByRole("radio").first().check();
  await noRefund.click();
  const dialog = page.getByRole("dialog");
  await expect(dialog).toContainText(`End the refund for ${world.name}?`);
  await dialog.getByRole("button", { name: "End the refund" }).click();
  await expect(card.getByRole("button", { name: "Check again" })).toBeVisible();
  expect((await state()).state).toBe("ended_live");
  await expectNoSeriousA11yViolations(page);

  await card.getByRole("button", { name: "Check again" }).click();
  await page.getByRole("dialog").getByRole("button", { name: "Check again" }).click();
  await expect(card).toContainText("Nothing to decide yet");
  expect(await state()).toMatchObject({ state: "eligible", first_real_call_id: null, decided_by: null });

  // The billing job proposes it again (standing in for it here), then a person approves.
  await ok(db().rpc("refund_transition", { p_id: world.refundId, p_from: "eligible", p_to: "proposed", p_evidence: { completed_calls: 2 } }), "propose again");
  await page.reload();
  await reactReady(page);
  await card.getByRole("button", { name: "Approve refund of $599.00" }).click();
  await expect(page.getByRole("dialog")).toContainText(`Refund $599.00 to ${world.name}?`);
  await expect(page.getByRole("dialog")).toContainText("You cannot undo this here");
  await page.getByRole("dialog").getByRole("button", { name: "Refund $599.00" }).click();
  await expect(card).toContainText("approved", { timeout: 15_000 });
  expect((await state()).state).toBe("approved");
  await expectNoSeriousA11yViolations(page);
});
