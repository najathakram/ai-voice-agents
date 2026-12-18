/**
 * S5-C e2e: the Billing page in every plan state, desktop and mobile, with axe. Written for CI (not run on the laptop).
 * Billing is not connected to Stripe in this environment (no keys, test data only), so the page also says so and the buttons
 * that need Stripe are disabled with a reason. Nothing here is live Stripe evidence.
 *
 * One seeded business with one owner and one manager per project. The billing rows are flipped between states through the
 * service client between steps, so the specs sign in once per role (local Auth allows 30 sign-ins per 5 minutes: L-021)
 * and assert content; the one "not found" page (a manager on /billing) also asserts its 404 status (L-090).
 */
import { randomUUID } from "node:crypto";
import { expect, test } from "@playwright/test";
import type { SupabaseClient } from "@supabase/supabase-js";
import { expectNoSeriousA11yViolations, signInWithForm } from "./helpers";
import { createMemberSessionCreds, createTenant, serviceClient } from "./world";

test.describe.configure({ mode: "serial" });

let db: SupabaseClient;
let tenantId: string;
let owner: { email: string; password: string; userId: string };
let manager: { email: string; password: string; userId: string };
let staff: { email: string; password: string; userId: string };
const n = randomUUID().slice(0, 8);
let tick = 0;
let subscribed = false;
// One billing period for every state, so flipping states never opens a second usage period.
const PERIOD_START = new Date(Date.now() - 5 * 86_400_000);

async function must<T extends { error: { message: string } | null }>(p: PromiseLike<T>, what: string): Promise<T> {
  const r = await p;
  if (r.error) throw new Error(`${what}: ${r.error.message}`);
  return r;
}

/** Puts the business's subscription into one state. Later timestamps win the compare-and-set, so each call moves it on. */
async function setSub(over: { status: string; pause?: boolean; endsAtPeriodEnd?: boolean }) {
  if (!subscribed) {
    await must(db.rpc("billing_link_customer", { p_tenant_id: tenantId, p_stripe_customer_id: `cus_e2e_${n}` }), "link");
    subscribed = true;
  }
  tick += 1;
  const start = PERIOD_START;
  await must(
    db.rpc("billing_apply_subscription", {
      p_stripe_customer_id: `cus_e2e_${n}`,
      p_stripe_subscription_id: `sub_e2e_${n}`,
      p_plan_code: "standard",
      p_status: over.status,
      p_pause_collection: over.pause ?? false,
      p_cancel_at_period_end: over.endsAtPeriodEnd ?? false,
      p_current_period_start: start.toISOString(),
      p_current_period_end: new Date(start.getTime() + 30 * 86_400_000).toISOString(),
      p_canceled_at: null,
      p_stripe_updated_at: new Date(Date.now() + tick * 1000).toISOString(),
    }),
    `apply ${over.status}`,
  );
}

test.beforeAll(async () => {
  if (!process.env.NEXT_PUBLIC_SUPABASE_URL) process.loadEnvFile(".env.local");
  db = serviceClient();
  const t = await createTenant(db, "alpha");
  tenantId = t.tenantId;
  owner = await createMemberSessionCreds(db, tenantId, "owner", "Billing Owner");
  manager = await createMemberSessionCreds(db, tenantId, "manager", "Billing Manager");
  staff = await createMemberSessionCreds(db, tenantId, "staff", "Billing Staff");
});

test.afterAll(async () => {
  if (!db) return;
  for (const u of [owner, manager, staff]) if (u) await db.auth.admin.deleteUser(u.userId);
  if (tenantId) await db.from("tenants").delete().eq("id", tenantId);
});

const STATES: Array<{ name: string; set?: Parameters<typeof setSub>[0]; state: string; title: RegExp }> = [
  { name: "no plan yet", state: "none", title: /You are not subscribed yet/ },
  { name: "payment did not finish", set: { status: "incomplete" }, state: "incomplete", title: /Your payment did not finish/ },
  { name: "active", set: { status: "active" }, state: "active", title: /Your plan is active/ },
  { name: "collection paused", set: { status: "active", pause: true }, state: "collection_paused", title: /Billing is paused/ },
  { name: "ending", set: { status: "active", endsAtPeriodEnd: true }, state: "ending", title: /ending|Your plan/i },
  { name: "grace", set: { status: "past_due" }, state: "grace", title: /Your last payment did not go through/ },
  { name: "lapsed", set: { status: "canceled" }, state: "lapsed", title: /Your plan is not active/ },
];

test("the owner sees Billing in the navigation and the page in every state, with no serious accessibility problems", async ({ page }, info) => {
  await signInWithForm(page, owner);
  const isMobile = info.project.name === "mobile";
  // Billing is not on the phone's bottom bar: the desktop sidebar carries it (on a phone it sits in the More sheet).
  if (!isMobile) await expect(page.getByRole("link", { name: "Billing" }).filter({ visible: true }).first()).toBeVisible();

  for (const s of STATES) {
    if (s.set) await setSub(s.set);
    await page.goto("/billing");
    await expect(page.getByRole("heading", { level: 1, name: "Billing" })).toBeVisible();
    // A streamed page keeps a hidden copy of the shell on a phone: CSS and test-id locators take the visible one (L-034).
    const section = page.locator(`[data-billing-state="${s.state}"]`).filter({ visible: true });
    await expect(section, s.name).toBeVisible();
    await expect(section.getByRole("heading", { level: 2 })).toHaveText(s.title);
    // Not connected here: the Subscribe button explains why it cannot be used (the plan card says it once).
    if (s.state === "none") {
      const subscribe = page.getByRole("button", { name: "Subscribe" });
      await expect(subscribe).toBeDisabled();
      await expect(page.getByText("Billing is not connected yet.").first()).toBeVisible();
    }
    // One always mounted status region for action results (L-015).
    await expect(page.getByTestId("billing-status").filter({ visible: true })).toHaveAttribute("role", "status");
    // Plain words: no dashes, no placeholder leaks, never "automatic" about the refund.
    const text = (await page.locator("main").filter({ visible: true }).innerText()).toString();
    expect(text, s.name).not.toMatch(/[–—]|automatic|undefined|null|NaN/i);
    await expectNoSeriousA11yViolations(page);
  }
});

test("touch targets are at least 44 px on the page", async ({ page }) => {
  // Own state: active shows "Manage billing", whatever the matrix test left behind.
  await setSub({ status: "active" });
  await signInWithForm(page, owner);
  await page.goto("/billing");
  await expect(page.getByRole("heading", { level: 1, name: "Billing" })).toBeVisible();
  // The billing page's own controls. The shell's navigation toggle also sits in <main> (SidebarInset) and is sized
  // `size-11 md:size-8` in src/app/(app)/layout.tsx: 44 px on a phone, 32 px on desktop by the shell's design. It is not
  // a billing control, so it is not checked here.
  const pageRoot = page.getByTestId("billing-page").filter({ visible: true });
  await expect(pageRoot).toBeVisible();
  // The heading is outside Suspense; the buttons stream in after it, so wait for one before collecting them.
  await expect(pageRoot.getByRole("button", { name: "Manage billing" })).toBeVisible();
  const controls = await pageRoot.getByRole("button").all();
  expect(controls.length, "the page has buttons to check").toBeGreaterThan(0);
  for (const control of controls) {
    const box = await control.boundingBox();
    if (box) expect(box.height, "button height").toBeGreaterThanOrEqual(44);
  }
});

test("the setup fee refund shows the right sentence for each state, and amounts only once sent", async ({ page }) => {
  await setSub({ status: "active" });
  const { data, error } = await db.rpc("billing_record_first_payment", {
    p_stripe_customer_id: `cus_e2e_${n}`, p_stripe_subscription_id: `sub_e2e_${n}`, p_stripe_invoice_id: `in_e2e_${n}`,
    p_payment_intent_id: `pi_e2e_${n}`, p_charge_id: `ch_e2e_${n}`, p_currency: "usd", p_setup_line_cents: 29_950,
    p_setup_tax_cents: 1_500, p_amount_captured_cents: 61_350, p_amount_refunded_cents: 0, p_paid_at: new Date().toISOString(),
  });
  expect(error).toBeNull();
  const refundId = (data as { d4_id?: string }).d4_id;
  // The checkout terms were never recorded in this fixture: the row may be held, which is also a state to see. Put it where
  // each step needs it directly (fixture only; the guarded moves are covered by the integration and pgTAP tests).
  expect(refundId).toBeTruthy();
  const setState = async (state: string) =>
    must(db.from("setup_fee_refunds").update({ state, hold_reason: state === "held" ? "setup_mismatch" : null, amount_cents: 31_450 }).eq("id", refundId!), `refund ${state}`);

  await signInWithForm(page, owner);
  const cases: Array<{ state: string; contains: string[]; absent: string[] }> = [
    { state: "eligible", contains: ["we refund your setup fee in full."], absent: ["$314.50", "$299.50"] },
    { state: "proposed", contains: ["A person is checking your setup fee refund. We will email you the result."], absent: ["$314.50", "$299.50"] },
    { state: "approved", contains: ["A person is checking your setup fee refund. We will email you the result."], absent: ["$314.50"] },
    { state: "held", contains: ["Our team needs to check your setup fee refund."], absent: ["$314.50"] },
    { state: "ended_live", contains: ["We answered a real customer call for you", "Was it a test call?"], absent: ["$314.50"] },
    { state: "submitted", contains: ["$314.50"], absent: [] },
    { state: "succeeded", contains: ["$314.50"], absent: [] },
    { state: "canceled", contains: ["We closed your setup fee refund and did not send a new refund."], absent: ["$314.50", "not approved"] },
  ];
  for (const c of cases) {
    await setState(c.state);
    await page.goto("/billing");
    const panel = page.locator(`[data-refund-state="${c.state}"]`).filter({ visible: true });
    await expect(panel, c.state).toBeVisible();
    for (const s of c.contains) await expect(panel).toContainText(s);
    for (const s of c.absent) await expect(panel).not.toContainText(s);
    expect(await panel.innerText()).not.toMatch(/[–—]|automatic/i);
    await expectNoSeriousA11yViolations(page);
  }
  // No setup fee paid: nothing at all.
  await setState("not_offered");
  await page.goto("/billing");
  await expect(page.getByRole("heading", { level: 1, name: "Billing" })).toBeVisible();
  await expect(page.locator("[data-refund-state]")).toHaveCount(0);
});

test("a manager has no Billing link and gets the not found page", async ({ page }, info) => {
  await signInWithForm(page, manager);
  if (info.project.name !== "mobile") await expect(page.getByRole("link", { name: "Billing" })).toHaveCount(0);
  // Q95 B4: the proxy refuses before anything streams, so this is a real 404 with the neutral title (not "Billing").
  const response = await page.goto("/billing");
  expect(response?.status()).toBe(404);
  await expect(page).toHaveTitle(/Page not found/);
  await expect(page.getByText("Page not found").first()).toBeVisible();
  await expect(page.getByRole("heading", { level: 1, name: "Billing" })).toHaveCount(0);
  await expect(page.locator("[data-billing-state]")).toHaveCount(0);
});

test("Billing is in the phone More sheet for the owner only", async ({ page }, info) => {
  test.skip(info.project.name !== "mobile", "the More sheet is the phone navigation");
  const openMore = async () => {
    await page.getByRole("button", { name: "More" }).filter({ visible: true }).click();
    await expect(page.getByRole("heading", { name: "More" })).toBeVisible();
  };
  // Owner: Billing is there, beside Settings.
  await signInWithForm(page, owner);
  await openMore();
  await expect(page.getByRole("link", { name: "Billing" }).filter({ visible: true })).toBeVisible();
  await expect(page.getByRole("link", { name: "Settings", exact: true }).filter({ visible: true })).toBeVisible();
  // Manager: Settings, no Billing. Absence checks are never filtered by visible (L-034).
  await page.context().clearCookies();
  await signInWithForm(page, manager);
  await openMore();
  await expect(page.getByRole("link", { name: "Settings", exact: true }).filter({ visible: true })).toBeVisible();
  await expect(page.getByRole("link", { name: "Billing" })).toHaveCount(0);
  // Staff: neither Settings nor Billing.
  await page.context().clearCookies();
  await signInWithForm(page, staff);
  await openMore();
  await expect(page.getByRole("link", { name: "Appointments" }).filter({ visible: true })).toBeVisible();
  await expect(page.getByRole("link", { name: "Billing" })).toHaveCount(0);
  await expect(page.getByRole("link", { name: "Settings", exact: true })).toHaveCount(0);
});

test("people who are signed out are sent to sign in", async ({ page }) => {
  await page.goto("/billing");
  await expect(page).toHaveURL(/\/auth\/login\?next=%2Fbilling$/);
});
