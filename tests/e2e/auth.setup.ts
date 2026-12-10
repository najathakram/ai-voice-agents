import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { test as setup } from "@playwright/test";
import { PROJECTS, ROLES, authFile, signInWithForm } from "./helpers";
import { loadWorld } from "./world";

/**
 * Signs each seeded role in once per Playwright project and saves the browser state (Playwright's storageState),
 * so the other tests reuse it instead of using the sign-in form. Local Supabase Auth allows 30 sign-ins per
 * 5 minutes per IP and nearly every test used to sign in. Each project keeps its own session, so projects
 * that run at the same time never share or refresh the same one.
 */
const world = loadWorld();

for (const project of PROJECTS) {
  for (const role of ROLES) {
    setup(`sign in ${role} for ${project}`, async ({ page }) => {
      await signInWithForm(page, world[role]);
      const file = authFile(project, role);
      mkdirSync(dirname(file), { recursive: true });
      await page.context().storageState({ path: file });
    });
  }
}
