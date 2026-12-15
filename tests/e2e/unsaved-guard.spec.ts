import { expect, test, type Page } from "@playwright/test";
import { hydrated, resetCustomers, signIn } from "./helpers";
import { bugs1Project, loadWorld, type Project } from "./world";

/**
 * C01-UXFIX3 (SYNTHETIC data): a reload with typed, unsaved text asks first; a reload with nothing typed does not.
 * The browser only shows its prompt after the page has had a user gesture, so each test types with real key presses.
 */
const world = loadWorld();
const customerOf = (info: { project: { name: string } }) => world.customers[bugs1Project(info.project.name as Project)].needs;

/** Reloads and reports the dialog types seen; a beforeunload prompt is accepted so the reload goes on. */
function reloader(page: Page) {
  let seen: string[] = [];
  page.on("dialog", (d) => {
    seen.push(d.type());
    void d.accept();
  });
  return async () => {
    seen = [];
    await page.reload();
    return seen;
  };
}

async function openNextStep(page: Page, id: string) {
  await signIn(page, world.ownerA);
  await page.goto(`/customers?filter=all&c=${id}`);
  const step = page.getByRole("region", { name: "Customer details" }).getByLabel("Change the next step");
  await expect(step).toBeVisible();
  return step;
}

test.beforeEach(async ({}, info) => {
  await resetCustomers(bugs1Project(info.project.name as Project));
});

test("Invite someone: a reload with an email typed asks first; with nothing typed it does not", async ({ page }) => {
  const reload = reloader(page);
  await signIn(page, world.ownerA);
  await page.goto("/settings/team");
  await page.getByRole("button", { name: "Invite someone" }).click();
  expect(await reload()).toEqual([]);

  await page.getByRole("button", { name: "Invite someone" }).click();
  await page.getByRole("dialog").getByLabel("Email address").pressSequentially("typed@synthetic.test");
  expect(await reload()).toEqual(["beforeunload"]);
});

test("Next step: a reload with a step typed asks first; with nothing typed it does not", async ({ page }, info) => {
  const reload = reloader(page);
  const step = await openNextStep(page, customerOf(info));
  await step.click();
  expect(await reload()).toEqual([]);

  await step.click();
  await step.pressSequentially(" and more");
  expect(await reload()).toEqual(["beforeunload"]);
});

test("Next step: after saving text that ends in a space, a reload does not ask", async ({ page }, info) => {
  const reload = reloader(page);
  const step = await openNextStep(page, customerOf(info));
  await step.click();
  await step.press("End");
  await step.pressSequentially(" and more ");
  await page.getByRole("button", { name: "Save next step" }).click();
  await expect(page.getByRole("status")).toContainText("Next step saved.");
  await expect(page.getByRole("button", { name: "Save next step" })).toBeVisible(); // the save has settled
  expect(await reload()).toEqual([]);
});

test("Opening hours (Q71): a reload with an unsaved change asks first; with nothing changed it does not", async ({ page }) => {
  const reload = reloader(page);
  await signIn(page, world.ownerA);
  await page.goto("/settings/scheduling");
  const day = page.getByTestId("hours-Sunday").getByRole("checkbox");
  await hydrated(page, day);
  expect(await reload()).toEqual([]);

  await hydrated(page, day);
  await day.click();
  expect(await reload()).toEqual(["beforeunload"]);
});
