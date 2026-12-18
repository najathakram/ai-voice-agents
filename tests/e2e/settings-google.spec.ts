import { randomUUID } from "node:crypto";
import { expect, test, type Browser, type BrowserContext, type Page } from "@playwright/test";
import { expectNoSeriousA11yViolations, signInWithForm } from "./helpers";
import { createMemberSessionCreds, serviceClient } from "./world";

/**
 * S6 B8: the Google Calendar rows on /settings/scheduling, on seeded data, and the part of the connect flow the browser can
 * prove without Google: Connect sends the browser to accounts.google.com (stopped here, nothing reaches Google) and a callback
 * that says "access denied" shows the plain sentence and saves nothing. The full round trip (code exchange, scopes, calendar id)
 * is proven in tests/integration/google-oauth.test.ts against a scripted Google; there is no fake Google server in this suite.
 * The "not set up" sentence is proven in tests/unit/google-row-model.test.ts and the integration test (this suite runs with a
 * synthetic Google configuration, see playwright.config.ts). Each Playwright project owns its own business (L-026); sign-in
 * happens once per person per project (L-021); rows are found by values this file owns (L-008). Locators on streamed content
 * carry .filter({ visible: true }) (L-034) and the page is hydrated before it is used (L-050).
 */
type Role = "owner" | "manager";
type Cookies = Parameters<BrowserContext["addCookies"]>[0];
type Creds = { email: string; password: string; userId: string };

const world = { suffix: "", tenantId: "", cookies: { owner: [], manager: [] } as Record<Role, Cookies> };

function db() {
  if (!process.env.NEXT_PUBLIC_SUPABASE_URL) process.loadEnvFile(".env.local");
  return serviceClient();
}

function must(r: { error: { message: string } | null }, what: string) {
  if (r.error) throw new Error(`${what}: ${r.error.message}`);
}

async function signedInCookies(browser: Browser, baseURL: string | undefined, creds: Creds): Promise<Cookies> {
  const context = await browser.newContext({ baseURL });
  const page = await context.newPage();
  await signInWithForm(page, creds);
  const cookies = (await context.storageState()).cookies;
  await context.close();
  return cookies;
}

test.beforeAll(async ({ browser }) => {
  const info = test.info();
  world.suffix = randomUUID().slice(0, 8);
  const client = db();
  const t = await client
    .from("tenants")
    .insert({ slug: `google-${info.project.name}-${world.suffix}`, name: `Google ${info.project.name} ${world.suffix}`, status: "active", timezone: "America/New_York" })
    .select("id")
    .single();
  if (t.error) throw new Error(`could not seed the business: ${t.error.message}`);
  world.tenantId = t.data.id as string;
  for (const role of ["owner", "manager"] as const) {
    const creds = await createMemberSessionCreds(client, world.tenantId, role, `${role} ${world.suffix}`);
    world.cookies[role] = await signedInCookies(browser, info.project.use.baseURL, creds);
  }
});

/** Back to "nobody set up": visits first, then states and connections (tokens go with them), then people and types. */
test.beforeEach(async () => {
  const c = db();
  for (const table of ["appointments", "oauth_states", "calendar_connections", "staff", "appointment_types"]) {
    must(await c.from(table).delete().eq("tenant_id", world.tenantId), `reset ${table}`);
  }
});

async function person(name: string): Promise<string> {
  const r = await db().from("staff").insert({ tenant_id: world.tenantId, name: `${name} ${world.suffix}`, color: "blue" }).select("id").single();
  if (r.error) throw new Error(`seed person: ${r.error.message}`);
  return r.data.id as string;
}

/** A live connection through the real save function (the one the callback calls), with synthetic ciphertext. */
async function connect(staffId: string, calendarId: string, email: string | null, checkedMinutesAgo = 2): Promise<string> {
  const id = randomUUID();
  const r = await db().rpc("calendar_connection_save_service", {
    p_tenant_id: world.tenantId,
    p_staff_id: staffId,
    p_connection_id: id,
    p_provider_calendar_id: calendarId,
    p_account_email: email,
    p_ciphertext: "x",
    p_iv: "x",
    p_auth_tag: "x",
    p_expires_at: new Date(Date.now() + 3600_000).toISOString(),
  });
  must(r, "connect");
  must(await db().from("calendar_connections").update({ last_checked_at: new Date(Date.now() - checkedMinutesAgo * 60_000).toISOString() }).eq("id", id), "checked time");
  return id;
}

async function confirmedVisit(staffId: string, connectionId: string | null, inDays: number): Promise<void> {
  const type = await db().from("appointment_types").insert({ tenant_id: world.tenantId, name: `Estimate ${randomUUID().slice(0, 6)}`, duration_minutes: 30 }).select("id").single();
  if (type.error) throw new Error(type.error.message);
  const start = new Date(Date.now() + inDays * 24 * 3600_000);
  const end = new Date(start.getTime() + 30 * 60_000);
  must(
    await db().from("appointments").insert({
      tenant_id: world.tenantId,
      staff_id: staffId,
      appointment_type_id: type.data.id,
      starts_at: start.toISOString(),
      ends_at: end.toISOString(),
      block_start: start.toISOString(),
      block_end: end.toISOString(),
      status: "confirmed",
      calendar_connection_id: connectionId,
      created_by_kind: "user",
    }),
    "seed visit",
  );
}

async function open(page: Page, role: Role, path = "/settings/scheduling") {
  await page.context().addCookies(world.cookies[role]);
  await page.goto(path);
  await expect(page.getByRole("heading", { level: 1, name: "Scheduling" })).toBeVisible();
  // The Connect button is a plain form; Check now and Disconnect are React handlers: wait until the screen has them (L-050).
  await page.waitForFunction(() => {
    const form = document.querySelector('[data-testid="sched-hours"] form');
    return form !== null && Object.keys(form).some((k) => k.startsWith("__reactProps$"));
  });
}

// A row is picked by its own name (the row's test id), never by text: Alice's row also says "Bob ... uses this calendar
// too", so a text match for Bob finds Alice's row first (the list is sorted by name). One row per name: beforeEach
// clears the people, so strict mode would catch a duplicate.
const rowOf = (page: Page, name: string) => page.getByTestId("sched-people-list").filter({ visible: true }).getByTestId(`person-${name} ${world.suffix}`);
const googleOf = (page: Page, name: string) => rowOf(page, name).getByTestId(/^google-[0-9a-f-]{36}$/);
const toast = (page: Page, text: string | RegExp) => page.getByRole("status").getByText(text).filter({ visible: true });

test.describe("owner", () => {
  test("a connected person: the account, when it was checked, Check now and Disconnect; the footnote once", async ({ page }) => {
    const alice = await person("Alice");
    await connect(alice, `alice-${world.suffix}@example.com`, `alice-${world.suffix}@example.com`);
    await open(page, "owner");
    const g = googleOf(page, "Alice");
    await expect(g.getByTestId("google-text")).toContainText(new RegExp(`^Connected as alice-${world.suffix}@example.com\\. Checked [23] minutes ago\\.$`));
    await expect(g.getByRole("button", { name: /^Check now/ })).toBeVisible();
    await expect(g.getByRole("button", { name: /^Disconnect/ })).toBeVisible();
    await expect(g.getByRole("button", { name: /^(Connect|Reconnect)/ })).toHaveCount(0);
    await expect(page.getByTestId("google-footnote").filter({ visible: true })).toHaveText("Bookings sync to Google Calendar and are checked and repaired every few minutes.");
    await expect(page.getByText("Bookings sync to Google Calendar and are checked and repaired every few minutes.")).toHaveCount(1);
    await expectNoSeriousA11yViolations(page);
  });

  test("Check now asks for the next check and says so", async ({ page }) => {
    const alice = await person("Alice");
    const conn = await connect(alice, `alice-${world.suffix}@example.com`, null);
    must(await db().from("calendar_connections").update({ next_reconcile_at: new Date(Date.now() + 4 * 60_000).toISOString() }).eq("id", conn), "push the check out");
    await open(page, "owner");
    await googleOf(page, "Alice").getByRole("button", { name: /^Check now/ }).click();
    await expect(toast(page, /Checking Alice .* calendar\./)).toBeVisible();
    const after = await db().from("calendar_connections").select("next_reconcile_at").eq("id", conn).single();
    expect(Date.parse(after.data!.next_reconcile_at as string)).toBeLessThanOrEqual(Date.now() + 2000);
  });

  test("M1: when another person uses the same Google account, the Disconnect dialog says who stays connected; a person on another account gets no such sentence", async ({ page }) => {
    const alice = await person("Alice");
    const bob = await person("Bob");
    const carol = await person("Carol");
    const shared = `shared-${world.suffix}@example.com`;
    await connect(alice, shared, shared);
    await connect(bob, shared, shared);
    await connect(carol, `carol-${world.suffix}@example.com`, `carol-${world.suffix}@example.com`);
    await open(page, "owner");
    await googleOf(page, "Alice").getByRole("button", { name: /^Disconnect/ }).click();
    const dialog = page.getByRole("dialog", { name: /^Disconnect Alice .* Google Calendar\?$/ });
    await expect(dialog).toContainText(`Alice ${world.suffix}'s calendar will stop syncing with oiee.`);
    await expect(dialog).toContainText(`Bob ${world.suffix} also uses this Google account here, so oiee keeps its access for Bob ${world.suffix}.`);
    await expect(dialog).not.toContainText("gives up");
    await dialog.getByRole("button", { name: "Keep connected" }).click();
    await expect(dialog).toBeHidden();
    await googleOf(page, "Carol").getByRole("button", { name: /^Disconnect/ }).click();
    const carolDialog = page.getByRole("dialog", { name: /^Disconnect Carol .* Google Calendar\?$/ });
    await expect(carolDialog).toBeVisible();
    await expect(carolDialog).toContainText(`Carol ${world.suffix}'s calendar will stop syncing with oiee.`);
    await expect(carolDialog).not.toContainText("also uses this Google account");
    await carolDialog.getByRole("button", { name: "Keep connected" }).click();
  });

  test("Disconnect asks first, then disconnects: the row says Not connected yet and the token is gone", async ({ page }) => {
    const alice = await person("Alice");
    const conn = await connect(alice, `alice-${world.suffix}@example.com`, `alice-${world.suffix}@example.com`);
    await open(page, "owner");
    await googleOf(page, "Alice").getByRole("button", { name: /^Disconnect/ }).click();
    const dialog = page.getByRole("dialog", { name: /^Disconnect Alice .* Google Calendar\?$/ });
    await expect(dialog).toBeVisible();
    // Keep connected: nothing changes.
    await dialog.getByRole("button", { name: "Keep connected" }).click();
    await expect(dialog).toBeHidden();
    expect((await db().from("calendar_connections").select("status").eq("id", conn).single()).data?.status).toBe("connected");
    await googleOf(page, "Alice").getByRole("button", { name: /^Disconnect/ }).click();
    await page.getByRole("dialog").getByRole("button", { name: "Disconnect", exact: true }).click();
    await expect(toast(page, /Alice .* Google Calendar is disconnected\./)).toBeVisible();
    await expect(googleOf(page, "Alice").getByTestId("google-text")).toHaveText("Not connected yet");
    expect((await db().from("calendar_connections").select("status").eq("id", conn).single()).data?.status).toBe("revoked");
    expect((await db().from("calendar_tokens").select("connection_id").eq("connection_id", conn)).data).toEqual([]);
  });

  test("not connected: Not connected yet and a Connect button", async ({ page }) => {
    await person("Alice");
    await open(page, "owner");
    const g = googleOf(page, "Alice");
    await expect(g.getByTestId("google-text")).toHaveText("Not connected yet");
    await expect(g.getByRole("button", { name: "Connect Google Calendar for Alice " + world.suffix })).toBeVisible();
    await expect(g.getByRole("button", { name: /^(Check now|Disconnect)/ })).toHaveCount(0);
    // Nothing is connected, so nothing syncs: the footnote that says it does stays out (Q83).
    await expect(page.getByTestId("google-footnote")).toHaveCount(0);
    await expectNoSeriousA11yViolations(page);
  });

  test("access withdrawn: the count of upcoming visits not on the calendar, and Reconnect", async ({ page }) => {
    const alice = await person("Alice");
    const conn = await connect(alice, `alice-${world.suffix}@example.com`, `alice-${world.suffix}@example.com`);
    await confirmedVisit(alice, conn, 3);
    await confirmedVisit(alice, conn, 4);
    // The connection goes into error the way the engine does it: through the service function, which flags its visits.
    must(await db().rpc("calendar_connection_set_status_service", { p_tenant_id: world.tenantId, p_connection_id: conn, p_status: "error", p_error_code: "refresh_failed" }), "withdraw");
    await open(page, "owner");
    const g = googleOf(page, "Alice");
    await expect(g.getByTestId("google-text")).toHaveText(`Access was withdrawn. 2 upcoming visits are not on Alice ${world.suffix}'s Google Calendar.`);
    await expect(g.getByRole("button", { name: /^Reconnect/ })).toBeVisible();
    await expect(g.getByRole("button", { name: /^(Check now|Disconnect)/ })).toHaveCount(0);
    await expectNoSeriousA11yViolations(page);
  });

  test("two people on one calendar: each row says who shares it", async ({ page }) => {
    const alice = await person("Alice");
    const bob = await person("Bob");
    const shared = `team-${world.suffix}@group.calendar.google.com`;
    await connect(alice, shared, `alice-${world.suffix}@example.com`);
    await connect(bob, shared, `bob-${world.suffix}@example.com`);
    await open(page, "owner");
    await expect(googleOf(page, "Alice")).toContainText(`Bob ${world.suffix} uses this calendar too. A visit for either of you blocks the time for both.`);
    await expect(googleOf(page, "Bob")).toContainText(`Alice ${world.suffix} uses this calendar too. A visit for either of you blocks the time for both.`);
  });

  test("Connect goes to Google with a state; a callback that says access denied shows the plain sentence and saves nothing", async ({ page }) => {
    const alice = await person("Alice");
    let google: URL | null = null;
    // Nothing reaches Google. A page.route on accounts.google.com never sees a redirect hop (Playwright calls a route
    // handler only for the first url of a redirect chain), so the start route's own answer is caught instead: it is
    // fetched without following the redirect (its state cookie lands in this context's jar), the Location is kept,
    // and the page gets an empty answer in place of Google.
    await page.route("**/api/integrations/google/start", async (route) => {
      const answer = await route.fetch({ maxRedirects: 0 });
      expect(answer.status()).toBe(303);
      google = new URL(answer.headers()["location"] ?? "about:blank");
      // The state cookie is passed on as well, in case the fetch jar and the page jar differ.
      const setCookie = answer.headers()["set-cookie"];
      await route.fulfill({ status: 200, contentType: "text/html", headers: setCookie ? { "set-cookie": setCookie } : {}, body: "<html><body>stopped</body></html>" });
    });
    await open(page, "owner");
    await googleOf(page, "Alice").getByRole("button", { name: /^Connect Google Calendar for/ }).click();
    await expect.poll(() => google?.pathname ?? null).toBe("/o/oauth2/v2/auth");
    const url = google!;
    expect(url.searchParams.get("redirect_uri")).toBe(`${test.info().project.use.baseURL}/api/integrations/google/callback`);
    expect(url.searchParams.get("scope")).toContain("openid");
    expect(url.searchParams.get("response_mode")).toBeNull();
    const state = url.searchParams.get("state")!;
    expect(state).toMatch(/^[A-Za-z0-9_-]{43}$/);
    const states = await db().from("oauth_states").select("used_at").eq("staff_id", alice);
    expect(states.data).toHaveLength(1);

    // Google sends the person back after they said no. The cookie set by the redirect comes with this request.
    await page.goto(`/api/integrations/google/callback?error=access_denied&state=${encodeURIComponent(state)}`);
    await expect(page.getByRole("heading", { level: 1, name: "Scheduling" })).toBeVisible();
    await expect(toast(page, "You did not allow access, so nothing was connected.")).toBeVisible();
    await expect(page).toHaveURL(/\/settings\/scheduling$/);
    expect((await db().from("calendar_connections").select("id").eq("staff_id", alice)).data).toEqual([]);
    expect((await db().from("oauth_states").select("used_at").eq("staff_id", alice)).data?.[0]?.used_at).not.toBeNull();
  });

  test("a callback with no state cookie says the link is not valid and saves nothing", async ({ page }) => {
    await person("Alice");
    await page.context().addCookies(world.cookies.owner);
    await page.goto(`/api/integrations/google/callback?code=not-a-real-code&state=${"a".repeat(43)}`);
    await expect(page.getByRole("heading", { level: 1, name: "Scheduling" })).toBeVisible();
    await expect(toast(page, "That connection could not be checked. Press Connect to start again.")).toBeVisible();
  });
});

test.describe("manager", () => {
  test("not connected: Ask an owner to connect, no Connect button", async ({ page }) => {
    await person("Alice");
    await open(page, "manager");
    const g = googleOf(page, "Alice");
    await expect(g.getByTestId("google-text")).toHaveText("Not connected yet");
    await expect(g).toContainText("Ask an owner to connect.");
    await expect(g.getByRole("button")).toHaveCount(0);
  });

  test("connected: the status line and no button (Check now and Disconnect are for owners)", async ({ page }) => {
    const alice = await person("Alice");
    await connect(alice, `alice-${world.suffix}@example.com`, `alice-${world.suffix}@example.com`);
    await open(page, "manager");
    const g = googleOf(page, "Alice");
    await expect(g.getByTestId("google-text")).toContainText(`Connected as alice-${world.suffix}@example.com.`);
    await expect(g.getByRole("button", { name: /^Check now/ })).toHaveCount(0);
    await expect(g.getByRole("button", { name: /^Disconnect/ })).toHaveCount(0);
    await expect(g.getByRole("button")).toHaveCount(0);
  });

  test("the start route refuses a manager and leaves no state row", async ({ page }) => {
    const alice = await person("Alice");
    await page.context().addCookies(world.cookies.manager);
    // A browser form post says it comes from the usual address; without that the route refuses for another reason.
    const res = await page.request.post("/api/integrations/google/start", { form: { tenantId: world.tenantId, staffId: alice }, headers: { "sec-fetch-site": "same-origin" }, maxRedirects: 0 });
    expect(res.status()).toBe(303);
    expect(res.headers()["location"]).toContain("google=refused");
    expect((await db().from("oauth_states").select("id").eq("staff_id", alice)).data).toEqual([]);
  });
});
