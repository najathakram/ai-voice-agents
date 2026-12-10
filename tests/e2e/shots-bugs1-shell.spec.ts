import { randomUUID } from "node:crypto";
import { mkdirSync } from "node:fs";
import { expect, test } from "@playwright/test";
import { resetFollowUp, signIn } from "./helpers";
import { loadWorld, serviceClient } from "./world";

/** Evidence screenshots for bug batch 1, shell job (SYNTHETIC data). Images are written only when capturing evidence. */
const world = loadWorld();
const OUT = "factory/evidence/screenshots/BUGS-1";
const CAPTURE = process.env.CAPTURE_EVIDENCE === "1";

test("capture the shell job at desktop and phone widths", async ({ page }, info) => {
  test.skip(info.project.name !== "desktop", "screenshots run once");
  test.setTimeout(300_000);
  if (CAPTURE) mkdirSync(OUT, { recursive: true });
  if (!process.env.NEXT_PUBLIC_SUPABASE_URL) process.loadEnvFile(".env.local");
  const db = serviceClient();
  const alpha = world.alpha.tenantId;
  const seed = async (over: Record<string, unknown>) => {
    const { data, error } = await db
      .from("calls")
      .insert({ tenant_id: alpha, provider_conversation_id: `e2e-shot-${randomUUID()}`, status: "completed", disposition: "unknown", follow_up_status: "none", summary: "Synthetic call for the evidence screenshots.", started_at: new Date(Date.now() - 9 * 60_000).toISOString(), ...over })
      .select("id")
      .single();
    if (error) throw new Error(error.message);
    return data.id as string;
  };
  const lost = await seed({ caller_e164: "+15550106001", recording_state: "available", duration_seconds: 75 });
  const good = await seed({ caller_e164: "+15550106002", recording_state: "available", duration_seconds: null });
  const key = `${alpha}/${good}/audio.wav`;
  await db.storage.from("recordings").upload(key, new Blob([new Uint8Array(44)], { type: "audio/wav" }), { upsert: true, contentType: "audio/wav" });
  await db.from("calls").update({ audio_object_key: key }).eq("id", good);
  await db.from("calls").update({ audio_object_key: `${alpha}/${lost}/audio.wav` }).eq("id", lost);
  const contactId = randomUUID();
  await db.from("contacts").insert({ id: contactId, tenant_id: alpha, name: "Zelda Quillshot", phone_e164: "+15550106003" });
  await seed({ caller_e164: "+15550106003", contact_id: contactId, disposition: "info_only" });
  const g = world.groupCallIds.desktop;
  await resetFollowUp(g.older);
  await resetFollowUp(g.newest);

  const shotsOut = async (name: string, width: number, settle = true) => {
    if (settle) await page.waitForLoadState("networkidle");
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
    expect(overflow, `${name} at ${width}px has horizontal overflow`).toBeLessThanOrEqual(0);
    if (CAPTURE) await page.screenshot({ path: `${OUT}/${name}-${width}.png`, fullPage: true });
  };

  await signIn(page, world.ownerA);
  for (const [width, height] of [[1440, 900], [390, 844]] as const) {
    await page.setViewportSize({ width, height });
    for (const [name, path] of [
      ["shell-not-found", "/this-page-does-not-exist"],
      ["shell-calls-name-search", "/calls?q=quillshot"],
      ["shell-calls-too-short", "/calls?q=zq"],
      ["shell-calls-chips", "/calls"],
      ["shell-recording-unavailable", `/calls/${lost}`],
      ["shell-recording-no-duration", `/calls/${good}`],
      ["shell-today-pane-reason", `/?call=${g.newest}`],
    ] as const) {
      await page.goto(path);
      await expect(page.getByRole("heading", { level: 1 }).first()).toBeVisible();
      await shotsOut(name, width);
    }
    // Signed-out save notice.
    await page.goto(`/calls/${lost}`);
    await page.context().clearCookies();
    await page.getByRole("button", { name: "Mark done" }).click();
    await expect(page.getByRole("alert").filter({ hasText: "You have been signed out." })).toBeVisible();
    await shotsOut("shell-signed-out-save", width, false);
    await signIn(page, world.ownerA);
  }

  // Pages with no session of their own: the no-access page.
  await page.context().clearCookies();
  const email = `e2e-shotaccess-${randomUUID().slice(0, 8)}@synthetic.test`;
  const password = `Syn-${randomUUID()}9a`;
  const made = await db.auth.admin.createUser({ email, password, email_confirm: true });
  if (made.error) throw made.error;
  for (const [width, height] of [[1440, 900], [390, 844]] as const) {
    await page.setViewportSize({ width, height });
    await page.context().clearCookies();
    await page.goto("/auth/login");
    await page.waitForFunction(() => {
      const form = document.querySelector("form");
      return form !== null && Object.keys(form).some((k) => k.startsWith("__reactProps$"));
    });
    await page.getByLabel("Email").fill(email);
    await page.getByLabel("Password").fill(password);
    await page.getByRole("button", { name: "Sign in" }).click();
    await expect(page.getByRole("heading", { level: 1, name: "You no longer have access to this business" })).toBeVisible({ timeout: 15_000 });
    await shotsOut("shell-no-access", width);
  }
});
