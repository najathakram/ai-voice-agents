import { randomBytes, randomUUID } from "node:crypto";
import { expect, test } from "./fixtures";
import { hydrated, signIn } from "./helpers";
import { at } from "./appointments-world";
import { loadWorld, serviceClient, tenantDay } from "./world";

/**
 * Round 1 screen defects (SYNTHETIC data): Q61 an invited person with no business yet, Q65 a save after the session
 * ended, Q69 the visit's own time in a customer's history, Q70 adding a customer. Rows are the worker's own (L-042) or
 * created here with their own ids and removed at the end (L-026). Locators are visible-only or by role (L-034).
 */
const world = loadWorld();
const visible = { visible: true } as const;

function db() {
  if (!process.env.NEXT_PUBLIC_SUPABASE_URL) process.loadEnvFile(".env.local");
  return serviceClient();
}

// ---------------------------------------------------------------- Q61

/** A confirmed person with no business and one open invitation to business A. Returns their sign-in. */
async function invitee() {
  const email = `r1-invitee-${randomUUID().slice(0, 8)}@synthetic.test`;
  const password = `Syn-${randomBytes(12).toString("base64url")}9a`;
  const { error } = await db().auth.admin.createUser({ email, password, email_confirm: true });
  if (error) throw error;
  const inv = await db().from("invitations").insert({ tenant_id: world.alpha.tenantId, email, role: "staff" });
  if (inv.error) throw new Error(`invitation: ${inv.error.message}`);
  return { email, password };
}

async function signInPerson(page: import("@playwright/test").Page, who: { email: string; password: string }) {
  await page.goto("/auth/login");
  await hydrated(page, "form");
  await page.getByLabel("Email").fill(who.email);
  await page.getByLabel("Password").fill(who.password);
  await page.getByRole("button", { name: "Sign in" }).click();
}

async function setPassword(page: import("@playwright/test").Page) {
  await page.getByRole("link", { name: "Set a password so you can sign in next time" }).click();
  await expect(page).toHaveURL(/\/auth\/update-password/);
  await hydrated(page, "form");
  await page.getByLabel("New password").fill(`Syn-${randomBytes(12).toString("base64url")}9a`);
  await page.getByRole("button", { name: "Save new password" }).click();
}

const TODAY_URL = /\/(\?pane=[0-9a-f-]{36})?$/;

test("Q61: password first, then Join: saving the password returns to the invitation, not a dead end", async ({ page }) => {
  const who = await invitee();
  await signInPerson(page, who);
  await expect(page).toHaveURL(/\/join$/);
  await setPassword(page);
  await expect(page).toHaveURL(/\/join$/);
  await expect(page.getByRole("heading", { level: 1, name: "Join a business" })).toBeVisible();
  await hydrated(page, page.getByRole("button", { name: /^Join/ }));
  await page.getByRole("button", { name: /^Join/ }).click();
  await expect(page).toHaveURL(TODAY_URL);
  await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
});

test("Q61: Join first, then the password: saving it lands in the business", async ({ page }) => {
  const who = await invitee();
  await signInPerson(page, who);
  await expect(page).toHaveURL(/\/join$/);
  await hydrated(page, page.getByRole("button", { name: /^Join/ }));
  await page.getByRole("button", { name: /^Join/ }).click();
  await expect(page).toHaveURL(TODAY_URL);
  await page.goto("/auth/update-password");
  await hydrated(page, "form");
  await page.getByLabel("New password").fill(`Syn-${randomBytes(12).toString("base64url")}9a`);
  await page.getByRole("button", { name: "Save new password" }).click();
  await expect(page).toHaveURL(TODAY_URL);
  await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
});

// ---------------------------------------------------------------- Q65

const SIGNED_OUT = "You have been signed out";

test("Q65: Business settings after the session ended says so and keeps what was typed", async ({ page }) => {
  await signIn(page, world.ownerA);
  await page.goto("/settings/business");
  const name = page.getByLabel("Business name");
  await hydrated(page, name);
  await name.fill("R1 typed name");
  await page.context().clearCookies();
  await page.getByRole("button", { name: "Save changes" }).click();
  await expect(page.getByText(SIGNED_OUT).filter(visible).first()).toBeVisible();
  await expect(page.getByRole("link", { name: "Sign in" }).filter(visible).first()).toHaveAttribute("href", /\/auth\/login\?next=%2Fsettings%2Fbusiness/);
  await expect(page.getByText("not saved").filter(visible)).toHaveCount(0);
  await expect(name).toHaveValue("R1 typed name");
});

test("Q65: a note on Customers after the session ended says so and keeps the note", async ({ page, mine }) => {
  const id = await mine.customer("R1 Signed Out Customer", mine.phone(10));
  await signIn(page, world.ownerA);
  await page.goto(`/customers?filter=all&c=${id}`);
  const note = page.getByLabel("Add a note").filter(visible);
  await hydrated(page, note);
  await note.fill("Gate code is 4471");
  await page.context().clearCookies();
  await page.locator("form").filter({ has: note }).getByRole("button", { name: "Save", exact: true }).click();
  await expect(page.getByText(SIGNED_OUT).filter(visible).first()).toBeVisible();
  await expect(page.getByText("That did not save").filter(visible)).toHaveCount(0);
  await expect(note).toHaveValue("Gate code is 4471");
});

test("Q65: the timed refresh on Customers does not leave for sign-in and lose the typed note", async ({ page, mine }) => {
  const id = await mine.customer("R1 Refresh Customer", mine.phone(11));
  await signIn(page, world.ownerA);
  await page.goto(`/customers?filter=all&c=${id}`);
  const note = page.getByLabel("Add a note").filter(visible);
  await hydrated(page, note);
  await note.fill("Call after 5");
  await page.context().clearCookies();
  // The screen refreshes itself when the tab becomes visible again (and every 60 seconds).
  await page.evaluate(() => document.dispatchEvent(new Event("visibilitychange")));
  await expect(page.getByText(SIGNED_OUT).filter(visible).first()).toBeVisible();
  await expect(page).toHaveURL(/\/customers/);
  await expect(note).toHaveValue("Call after 5");
});

// ---------------------------------------------------------------- Q69

test("Q69: a customer's history says when the visit is, in the business time zone, and an old line does not take the new time", async ({ page, mine }) => {
  const d = db();
  const tenantId = world.alpha.tenantId;
  const day = tenantDay(30);
  const moveDay = tenantDay(31);
  const label = (plain: string) => new Intl.DateTimeFormat("en-US", { timeZone: "UTC", month: "short", day: "numeric" }).format(new Date(`${plain}T00:00:00Z`));
  const staff = await d.from("staff").insert({ tenant_id: tenantId, name: `R1 Person ${randomUUID().slice(0, 6)}`, color: "blue" }).select("id").single();
  const type = await d.from("appointment_types").insert({ tenant_id: tenantId, name: `R1 Type ${randomUUID().slice(0, 6)}`, duration_minutes: 60, min_lead_minutes: 120, horizon_days: 90 }).select("id").single();
  expect(staff.error).toBeNull();
  expect(type.error).toBeNull();
  const visitIds: string[] = [];
  const seed = async (contactId: string, startsAt: string) => {
    const id = randomUUID();
    const r = await d.from("appointments").insert({
      id,
      tenant_id: tenantId,
      staff_id: staff.data!.id,
      appointment_type_id: type.data!.id,
      contact_id: contactId,
      starts_at: startsAt,
      ends_at: new Date(Date.parse(startsAt) + 3600_000).toISOString(),
      block_start: startsAt,
      block_end: new Date(Date.parse(startsAt) + 3600_000).toISOString(),
      created_by_kind: "user",
      status: "confirmed",
    });
    expect(r.error).toBeNull();
    visitIds.push(id);
    return id;
  };
  const event = async (contactId: string, kind: string, appointmentId: string, minutesAgo: number) => {
    const r = await d.from("contact_events").insert({
      tenant_id: tenantId,
      contact_id: contactId,
      kind,
      meta: { appointment_id: appointmentId },
      created_at: new Date(Date.now() - minutesAgo * 60_000).toISOString(),
    });
    expect(r.error).toBeNull();
  };
  try {
    // One customer with a booked visit; one whose visit was booked for `day` at 2:30 PM and then moved to `moveDay` 9:00 AM.
    const plain = await mine.customer("R1 Booked Customer", mine.phone(12));
    await event(plain, "visit_booked", await seed(plain, at(day, "14:30")), 120);
    const moved = await mine.customer("R1 Moved Customer", mine.phone(13));
    const movedVisit = await seed(moved, at(moveDay, "09:00"));
    await event(moved, "visit_booked", movedVisit, 120);
    await event(moved, "visit_moved", movedVisit, 60);

    await signIn(page, world.ownerA);
    await page.goto(`/customers?filter=all&c=${plain}`);
    const history = page.getByRole("list", { name: "History, newest first" }).filter(visible);
    await expect(history).toContainText(`Visit booked for ${label(day)}, 2:30 PM`);

    await page.goto(`/customers?filter=all&c=${moved}`);
    await expect(history).toContainText(`Visit moved to ${label(moveDay)}, 9:00 AM`);
    // The booked line comes before the move: it must not claim the new time.
    const booked = history.getByRole("listitem").filter({ hasText: "Visit booked" });
    await expect(booked).toHaveCount(1);
    await expect(booked).not.toContainText("9:00 AM");
    await expect(booked).not.toContainText(label(moveDay));
  } finally {
    await d.from("contact_events").delete().eq("tenant_id", tenantId).in("meta->>appointment_id", visitIds);
    if (visitIds.length) await d.from("appointments").delete().in("id", visitIds);
    await d.from("appointment_types").delete().eq("id", type.data!.id);
    await d.from("staff").delete().eq("id", staff.data!.id);
  }
});

// ---------------------------------------------------------------- Q67

test("Q67: closing a day that still has booked visits says how many, with a link to that day", async ({ page, mine }, info) => {
  const d = db();
  const tenantId = world.alpha.tenantId;
  const day = tenantDay(info.project.name === "mobile" ? 41 : 40);
  const staff = await d.from("staff").insert({ tenant_id: tenantId, name: `R1 Closer ${randomUUID().slice(0, 6)}`, color: "green" }).select("id").single();
  const type = await d.from("appointment_types").insert({ tenant_id: tenantId, name: `R1 Closed ${randomUUID().slice(0, 6)}`, duration_minutes: 60, min_lead_minutes: 120, horizon_days: 90 }).select("id").single();
  expect(staff.error).toBeNull();
  expect(type.error).toBeNull();
  const contact = await mine.customer("R1 Closed Day Customer", mine.phone(15));
  const visits = [at(day, "10:00"), at(day, "13:00")].map((startsAt) => ({
    id: randomUUID(),
    tenant_id: tenantId,
    staff_id: staff.data!.id,
    appointment_type_id: type.data!.id,
    contact_id: contact,
    starts_at: startsAt,
    ends_at: new Date(Date.parse(startsAt) + 3600_000).toISOString(),
    block_start: startsAt,
    block_end: new Date(Date.parse(startsAt) + 3600_000).toISOString(),
    created_by_kind: "user",
    status: "confirmed",
  }));
  try {
    expect((await d.from("appointments").insert(visits)).error).toBeNull();
    await signIn(page, world.ownerA);
    await page.goto("/settings/scheduling");
    const closed = page.getByTestId("sched-closed");
    await hydrated(page, closed.getByLabel("Day"));
    await closed.getByLabel("Day").fill(day);
    await closed.getByRole("button", { name: "Add closed day" }).click();
    const note = page.getByTestId("sched-closed-booked");
    await expect(note).toContainText("2 visits are still booked that day");
    await expect(note.getByRole("link", { name: /See visits on/ })).toHaveAttribute("href", `/appointments?view=day&date=${day}`);
  } finally {
    await d.from("closed_dates").delete().eq("tenant_id", tenantId).eq("day", day);
    await d.from("appointments").delete().in("id", visits.map((v) => v.id));
    await d.from("appointment_types").delete().eq("id", type.data!.id);
    await d.from("staff").delete().eq("id", staff.data!.id);
  }
});

// ---------------------------------------------------------------- Q70

test("Q70: Add customer creates one, opens it, and a number that is taken links to its owner", async ({ page, mine }) => {
  const d = db();
  const phone = mine.phone(14);
  const national = `(${phone.slice(2, 5)}) ${phone.slice(5, 8)}-${phone.slice(8)}`;
  try {
    await signIn(page, world.ownerA);
    await page.goto("/customers?filter=all");
    await hydrated(page, page.getByRole("button", { name: "Add customer" }));
    await page.getByRole("button", { name: "Add customer" }).click();
    const dialog = page.getByRole("dialog");
    await expect(dialog.getByRole("heading", { name: "Add customer" })).toBeVisible();
    await dialog.getByLabel("Name").fill("R1 Added Customer");
    await dialog.getByLabel("Phone").fill(phone);
    await dialog.getByRole("button", { name: "Save" }).click();
    await expect(page.getByRole("status").getByText("Customer added.")).toBeVisible();
    await expect(page).toHaveURL(/[?&]c=[0-9a-f-]{36}/);
    const created = await d.from("contacts").select("id, name").eq("tenant_id", world.alpha.tenantId).eq("phone_e164", phone).single();
    expect(created.data?.name).toBe("R1 Added Customer");
    await expect(page.getByRole("region", { name: "Customer details" }).getByRole("heading", { name: "R1 Added Customer" })).toBeVisible();

    // The same number again: refused, with a way to the customer who has it.
    await page.getByRole("button", { name: "Add customer" }).click();
    await dialog.getByLabel("Name").fill("R1 Second Customer");
    await dialog.getByLabel("Phone").fill(national);
    await dialog.getByRole("button", { name: "Save" }).click();
    const taken = dialog.getByRole("alert").filter({ hasText: "already has that number" });
    await expect(taken).toBeVisible();
    await expect(taken.getByRole("link", { name: /R1 Added Customer/ })).toHaveAttribute("href", new RegExp(`c=${created.data!.id as string}`));
    const count = await d.from("contacts").select("id", { count: "exact", head: true }).eq("tenant_id", world.alpha.tenantId).eq("name", "R1 Second Customer");
    expect(count.count).toBe(0);
  } finally {
    const rows = await d.from("contacts").select("id").eq("tenant_id", world.alpha.tenantId).eq("phone_e164", phone);
    const ids = (rows.data ?? []).map((r) => r.id as string);
    if (ids.length) {
      await d.from("contact_events").delete().eq("tenant_id", world.alpha.tenantId).in("contact_id", ids);
      await d.from("contacts").delete().eq("tenant_id", world.alpha.tenantId).in("id", ids);
    }
  }
});

test("Q70: a business with no customers still offers Add customer", async ({ page }) => {
  await signIn(page, world.ownerC);
  await page.goto("/customers?filter=all");
  await expect(page.getByText("No customers yet.").filter(visible)).toBeVisible();
  await expect(page.getByRole("button", { name: "Add customer" })).toBeVisible();
});
