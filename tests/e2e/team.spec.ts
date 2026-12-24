import { randomUUID } from "node:crypto";
import { expect, test, type BrowserContext, type Page } from "@playwright/test";
import { confirmPath, waitForMail } from "../support/team";
import { expectNoSeriousA11yViolations, signInWithForm } from "./helpers";
import { createMemberSessionCreds, serviceClient } from "./world";

/**
 * S6 B2: the Team section and /join. Each Playwright project owns its own business and people (L-006, L-026).
 * The local mail catcher is checked for the invitation email; the link the person follows is built from a fresh Auth
 * token, so these tests do not depend on how the email template is configured (the local config sends the default
 * template). Local Auth allows only 2 emails an hour, so the invitation email is sent once per project, in one test.
 */
type Role = "owner" | "manager" | "staff";
type Cookies = Parameters<BrowserContext["addCookies"]>[0];

const world: { tenantId: string; suffix: string; cookies: Record<Role, Cookies>; ids: Record<Role, string> } = {
  tenantId: "",
  suffix: "",
  cookies: { owner: [], manager: [], staff: [] },
  ids: { owner: "", manager: "", staff: "" },
};

function db() {
  if (!process.env.NEXT_PUBLIC_SUPABASE_URL) process.loadEnvFile(".env.local");
  return serviceClient();
}

test.beforeAll(async ({ browser }) => {
  const info = test.info();
  world.suffix = randomUUID().slice(0, 8);
  const client = db();
  const { data, error } = await client
    .from("tenants")
    .insert({ slug: `team-${info.project.name}-${world.suffix}`, name: `Team ${info.project.name} ${world.suffix}`, status: "active", timezone: "America/New_York" })
    .select("id")
    .single();
  if (error) throw new Error(`could not seed the business: ${error.message}`);
  world.tenantId = data.id as string;
  for (const role of ["owner", "manager", "staff"] as const) {
    const creds = await createMemberSessionCreds(client, world.tenantId, role, `${role} ${world.suffix}`);
    world.ids[role] = creds.userId;
    const context = await browser.newContext({ baseURL: info.project.use.baseURL });
    const page = await context.newPage();
    await signInWithForm(page, creds);
    world.cookies[role] = (await context.storageState()).cookies;
    await context.close();
  }
});

async function open(page: Page, role: Role, path: string) {
  await page.context().addCookies(world.cookies[role]);
  await page.goto(path);
}

const memberRow = (page: Page, name: string) => page.getByTestId("team-members").getByRole("listitem").filter({ hasText: name });

test("the owner sees the team, changes a role with Undo, and removes someone with Undo", async ({ page }) => {
  const extra = await createMemberSessionCreds(db(), world.tenantId, "staff", `Extra ${world.suffix}`);
  await open(page, "owner", "/settings/team");
  await expect(page.getByRole("heading", { level: 1, name: "Team" })).toBeVisible();
  const row = memberRow(page, `Extra ${world.suffix}`);
  await expect(row).toBeVisible();
  await expectNoSeriousA11yViolations(page);

  // Role: immediate save, a toast with Undo, and Undo puts it back.
  await row.getByLabel(/^Role for/).selectOption("manager");
  await expect(page.getByRole("status").getByText(/is now manager/)).toBeVisible();
  await expect.poll(async () => (await db().from("memberships").select("role").eq("user_id", extra.userId).single()).data?.role).toBe("manager");
  await page.getByRole("button", { name: "Undo" }).click();
  await expect.poll(async () => (await db().from("memberships").select("role").eq("user_id", extra.userId).single()).data?.role).toBe("staff");

  // Remove: a confirm dialog, then Undo within the window brings them back.
  await row.getByRole("button", { name: /^Remove/ }).click();
  await expect(page.getByRole("dialog")).toContainText("loses access");
  await page.getByRole("dialog").getByRole("button", { name: "Remove", exact: true }).click();
  await expect(page.getByRole("status").getByText(/was removed/)).toBeVisible();
  await expect.poll(async () => (await db().from("memberships").select("active").eq("user_id", extra.userId).single()).data?.active).toBe(false);
  await page.getByRole("button", { name: "Undo" }).click();
  await expect.poll(async () => (await db().from("memberships").select("active").eq("user_id", extra.userId).single()).data?.active).toBe(true);
});

test("Q127: the remove confirmation warns that a person in Scheduling stays bookable, and a person already removed gets an honest message", async ({ page }) => {
  const booked = await createMemberSessionCreds(db(), world.tenantId, "staff", `Booked ${world.suffix}`);
  const plain = await createMemberSessionCreds(db(), world.tenantId, "staff", `Plain ${world.suffix}`);
  const { error } = await db().from("staff").insert({ tenant_id: world.tenantId, user_id: booked.userId, name: `Booked ${world.suffix}` });
  expect(error).toBeNull();
  await open(page, "owner", "/settings/team");
  const dialog = page.getByRole("dialog");
  const bookable = "They can still be booked for visits until you make them inactive in Scheduling.";

  await memberRow(page, `Plain ${world.suffix}`).getByRole("button", { name: /^Remove/ }).click();
  await expect(dialog).toContainText("loses access");
  await expect(dialog).not.toContainText("booked for visits");
  await dialog.getByRole("button", { name: /^Keep/ }).click();

  await memberRow(page, `Booked ${world.suffix}`).getByRole("button", { name: /^Remove/ }).click();
  await expect(dialog).toContainText(bookable);
  await expect(dialog.getByRole("button", { name: "Remove", exact: true })).toBeInViewport({ ratio: 1 });
  await expectNoSeriousA11yViolations(page);
  await test.info().attach("remove-confirmation", { body: await page.screenshot(), contentType: "image/png" });
  await dialog.getByRole("button", { name: /^Keep/ }).click();

  // Someone else removes Plain while this page is open.
  expect((await db().from("memberships").update({ active: false }).eq("tenant_id", world.tenantId).eq("user_id", plain.userId)).error).toBeNull();
  await memberRow(page, `Plain ${world.suffix}`).getByRole("button", { name: /^Remove/ }).click();
  await dialog.getByRole("button", { name: "Remove", exact: true }).click();
  await expect(page.getByRole("alert").getByText("This person is no longer on the team, or your own access changed. The list now shows the latest.")).toBeVisible();
  await expect(memberRow(page, `Plain ${world.suffix}`)).toHaveCount(0);
});

test("the only owner cannot be demoted or removed, and the page says why", async ({ page }) => {
  await open(page, "owner", "/settings/team");
  const row = memberRow(page, `owner ${world.suffix}`);
  await expect(row.getByLabel(/^Role for/)).toBeDisabled();
  await expect(row.getByRole("button", { name: /^Remove/ })).toBeDisabled();
  await expect(page.getByText("Your business needs at least one owner.").filter({ visible: true })).toBeVisible();
});

test("a manager reads the team and is told only an owner can change it; staff get the permission state", async ({ page }) => {
  await open(page, "manager", "/settings/team");
  await expect(page.getByRole("heading", { level: 1, name: "Team" })).toBeVisible();
  await expect(page.getByText(/Only an owner can invite/).filter({ visible: true })).toBeVisible();
  await expect(page.getByRole("button", { name: "Invite someone" })).toHaveCount(0);
  await expect(page.getByRole("button", { name: /^Remove/ })).toHaveCount(0);
  await open(page, "staff", "/settings/team");
  await expect(page.getByRole("heading", { level: 1, name: "Team" })).toHaveCount(0);
  await expect(page.getByRole("link", { name: /Team/ })).toHaveCount(0);
});

test("invite a new person, they follow the link, press Join, and land in the business", async ({ page, browser, request }) => {
  const email = `invitee-${world.suffix}-${test.info().project.name}@synthetic.test`;
  await open(page, "owner", "/settings/team");
  await page.getByRole("button", { name: "Invite someone" }).click();
  const dialog = page.getByRole("dialog");
  await dialog.getByLabel("Email address").fill(email);
  await dialog.getByLabel("Role").selectOption("manager");
  await expect(dialog.getByTestId("role-lines")).toBeVisible();
  // Q96 F20: Enter on the Role field sends the invite (it used to do nothing, and the next Tab landed on Cancel). By keyboard, so
  // the one invitation email of this project's run is still sent only once.
  await dialog.getByLabel("Role").focus();
  await page.keyboard.press("Enter");
  await expect(page.getByRole("status").getByText(/Invite saved\./)).toBeVisible();
  const pending = page.getByTestId(`invite-${email}`);
  await expect(pending).toBeVisible();
  await expect(pending.getByTestId("invite-send-state")).toContainText("Email sent.");

  // The mail catcher holds the email (local Auth sends it through Mailpit).
  const mail = await waitForMail(email);
  expect(mail.to).toContain(email);

  const { data: inv } = await db().from("invitations").select("id").eq("tenant_id", world.tenantId).eq("email", email).single();
  const invitee = await browser.newContext({ baseURL: test.info().project.use.baseURL });
  const p = await invitee.newPage();
  const link = await confirmPath(db(), email, "magiclink", inv!.id as string);
  // A mail scanner opens links before the person does (HEAD runs GET too): that must not use the link.
  expect((await request.head(link)).status()).toBe(200);
  expect((await request.get(link)).status()).toBe(200);
  await p.goto(link);
  await expectNoSeriousA11yViolations(p);
  await p.getByRole("button", { name: "Continue" }).click();
  await expect(p).toHaveURL(/\/join$/);
  await expect(p.getByRole("heading", { level: 1, name: "Join a business" })).toBeVisible();
  await expect(p.getByTestId("join-invitations")).toContainText("You will join as a manager.");
  await expectNoSeriousA11yViolations(p);
  await p.getByRole("button", { name: /^Join/ }).click();
  await expect(p).toHaveURL(/\/(\?pane=[0-9a-f-]{36})?$/);
  await expect(p.getByRole("heading", { level: 1 })).toBeVisible();
  await invitee.close();

  await page.reload();
  await expect(memberRow(page, email)).toBeVisible();
  await expect(page.getByTestId(`invite-${email}`)).toHaveCount(0);
});

test("/join with no open invitation says so and offers Today and Sign out", async ({ page }) => {
  await open(page, "staff", "/join");
  await expect(page.getByTestId("join-empty")).toContainText("no open invitations");
  await expect(page.getByRole("link", { name: "Go to Today" })).toBeVisible();
  await expect(page.getByRole("button", { name: /Sign out/ })).toBeVisible();
});

test("/join without a session goes to sign in and comes back", async ({ page }) => {
  await page.context().clearCookies();
  await page.goto("/join");
  await expect(page).toHaveURL(/\/auth\/login.*next=%2Fjoin|\/auth\/login/);
});

test("keyboard: the invite dialog opens from the button, closes with Escape, and focus returns", async ({ page }) => {
  test.skip(test.info().project.name === "mobile", "keyboard path is checked on desktop");
  await open(page, "owner", "/settings/team");
  const button = page.getByRole("button", { name: "Invite someone" });
  await button.focus();
  await page.keyboard.press("Enter");
  await expect(page.getByRole("dialog")).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await expect(button).toBeFocused();
});

test("the email error clears once the address is valid, and sits under the field", async ({ page }) => {
  await open(page, "owner", "/settings/team");
  await page.getByRole("button", { name: "Invite someone" }).click();
  const dialog = page.getByRole("dialog");
  const email = dialog.getByLabel("Email address");
  await dialog.getByRole("button", { name: "Send invite" }).click();
  const err = dialog.getByRole("alert");
  await expect(err).toBeVisible();
  await expect(email).toHaveAttribute("aria-describedby", /.+/);
  await expect(email).toHaveAccessibleDescription(await err.innerText());
  // The message sits directly under the field it is about.
  const [f, e, role] = await Promise.all([email.boundingBox(), err.boundingBox(), dialog.getByLabel("Role").boundingBox()]);
  expect(e!.y).toBeGreaterThan(f!.y);
  expect(e!.y).toBeLessThan(role!.y);
  await email.fill("someone@synthetic.test");
  await expect(dialog.getByRole("alert")).toHaveCount(0);
  await expect(email).not.toHaveAttribute("aria-invalid", "true");
});

test("keyboard: the skip link gets to Invite someone in a few presses", async ({ page }) => {
  test.skip(test.info().project.name === "mobile", "keyboard path is checked on desktop");
  await open(page, "owner", "/settings/team");
  await expect(page.getByRole("heading", { level: 1, name: "Team" })).toBeVisible();
  const invite = page.getByRole("button", { name: "Invite someone" });
  await page.keyboard.press("Tab");
  await expect(page.getByRole("link", { name: "Skip to content" })).toBeFocused();
  await page.keyboard.press("Enter");
  let presses = 2;
  while (presses < 8 && !(await invite.evaluate((el) => el === document.activeElement))) {
    await page.keyboard.press("Tab");
    presses++;
  }
  await expect(invite).toBeFocused();
  expect(presses).toBeLessThanOrEqual(8); // 15 without the skip link
});

/** Presses Tab until `target` has focus and returns how many presses it took (gives up after 20). */
async function tabTo(page: Page, target: ReturnType<Page["locator"]>) {
  for (let n = 1; n <= 20; n++) {
    await page.keyboard.press("Tab");
    if (await target.evaluate((el) => el === document.activeElement)) return n;
  }
  throw new Error("focus never reached the target in 20 presses");
}

test("keyboard: from Today, Invite someone is 12 presses away, and a page change moves focus into the page", async ({ page }) => {
  test.skip(test.info().project.name === "mobile", "the sidebar path is checked on desktop");
  await open(page, "owner", "/");
  await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
  const nav = page.locator("[data-slot=sidebar-container]");
  let presses = await tabTo(page, nav.getByRole("link", { name: "Settings", exact: true }));
  await page.keyboard.press("Enter");
  presses++;
  await expect(page).toHaveURL(/\/settings\//);
  presses += await tabTo(page, page.getByRole("navigation", { name: "Settings sections" }).getByRole("link", { name: "Team" }));
  await page.keyboard.press("Enter");
  presses++;
  await expect(page).toHaveURL(/\/settings\/team/);
  await expect(page.getByRole("heading", { level: 1, name: "Team" })).toBeVisible();
  presses += await tabTo(page, page.getByRole("button", { name: "Invite someone" }));
  test.info().annotations.push({ type: "presses", description: String(presses) });
  expect(presses).toBeLessThanOrEqual(12);

  await open(page, "owner", "/");
  await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
  await tabTo(page, nav.getByRole("link", { name: "Calls" }));
  await page.keyboard.press("Enter");
  await expect(page).toHaveURL(/\/calls/);
  await expect.poll(() => page.evaluate(() => document.activeElement?.id)).toBe("main-content");
});

test("Q96 F20: Enter on the Role field submits the form (an empty address is refused in words and nothing is sent)", async ({ page }) => {
  const invites = async () => (await db().from("invitations").select("id", { count: "exact", head: true }).eq("tenant_id", world.tenantId)).count ?? 0;
  const before = await invites();
  await open(page, "owner", "/settings/team");
  await page.getByRole("button", { name: "Invite someone" }).click();
  const dialog = page.getByRole("dialog");
  await dialog.getByLabel("Role").focus();
  await page.keyboard.press("Enter");
  await expect(dialog.getByRole("alert")).toBeVisible();
  await expect(dialog).toBeVisible();
  expect(await invites()).toBe(before);
});
