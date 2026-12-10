import { expect, test } from "@playwright/test";
import { signInWithForm } from "./helpers";
import { loadWorld } from "./world";

const world = loadWorld();

// The one place besides the setup step that uses the sign-in form: it is the thing under test here.
test("signing in with the form opens Today", async ({ page }) => {
  await signInWithForm(page, world.ownerA);
  await expect(page.getByRole("heading", { level: 1, name: /callers? needs? you|all caught up/ })).toBeVisible();
  await expect(page.getByRole("navigation", { name: "Show calls" })).toBeVisible();
});
