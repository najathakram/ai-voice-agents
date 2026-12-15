import { expect, test } from "./fixtures";
import { expectNoSeriousA11yViolations, signIn } from "./helpers";
import { loadWorld, serviceClient } from "./world";

/** Delete on request (P55, UC20), SYNTHETIC data. Each worker deletes only a customer it made itself (L-042). */
const world = loadWorld();
const BUTTON = "Delete this customer's records";

// phone(9) is this spec's own: a worker that ran the Keep test still owns that customer when a later spec in it uses phone(5) (A5 calls).
async function seed(mine: Parameters<Parameters<typeof test>[2]>[0]["mine"], name: string) {
  const contactId = await mine.customer(name, mine.phone(9));
  await mine.call({ caller_e164: mine.phone(9), contact_id: contactId, summary: "Synthetic call to delete." });
  return contactId;
}

test("an owner confirms what goes, cancels once, then deletes; the customer is gone and the toast says so", async ({ page, mine }) => {
  const name = `Delete Dana ${mine.slot}`;
  const contactId = await seed(mine, name);
  await signIn(page, world.ownerA);
  await page.goto(`/customers?filter=all&c=${contactId}`);
  const open = page.getByRole("button", { name: BUTTON, exact: true });
  await open.click();

  const dialog = page.getByRole("dialog", { name: "Delete this customer's records?" });
  await expect(dialog).toBeVisible();
  await expect(dialog).toContainText(name);
  await expect(dialog).toContainText("their calls, transcripts and recordings, text messages, jobs, visits and notes");
  await expect(dialog).toContainText("It cannot be undone.");
  await expect(dialog).toContainText("Google Calendar");
  await expect(dialog).toContainText("Calls tied to billing, text opt-in or another customer's records stay as blank entries");
  await expect(dialog).toContainText("Copies held by the phone and voice provider are not deleted here.");
  await expectNoSeriousA11yViolations(page);

  // Cancel changes nothing and puts focus back on the button that opened it.
  await dialog.getByRole("button", { name: "Cancel" }).click();
  await expect(dialog).toBeHidden();
  await expect(open).toBeFocused();
  const db = serviceClient();
  expect((await db.from("contacts").select("id").eq("id", contactId)).data).toHaveLength(1);

  await open.click();
  await dialog.getByRole("button", { name: "Delete records" }).click();
  await expect(page.getByRole("status").filter({ hasText: `Deleted the records of ${name}.` })).toContainText("Copies held by the phone and voice provider are not deleted here.");
  await expect(page).toHaveURL(/\/customers(\?|$)/);
  expect((await db.from("contacts").select("id").eq("id", contactId)).data).toHaveLength(0);
  expect((await db.from("calls").select("id").eq("contact_id", contactId)).data).toHaveLength(0);
});

test("staff do not get the delete action", async ({ page, mine }) => {
  const contactId = await seed(mine, `Keep Kim ${mine.slot}`);
  await signIn(page, world.staffA);
  await page.goto(`/customers?filter=all&c=${contactId}`);
  await expect(page.getByRole("button", { name: "Edit details" })).toBeVisible();
  await expect(page.getByRole("button", { name: BUTTON, exact: true })).toHaveCount(0);
});
