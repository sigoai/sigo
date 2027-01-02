import { expect, test } from "@playwright/test";

import { createTestAccount } from "../../apps/server/test/accounts.ts";
import { seedWorkspaces } from "../../apps/server/test/workspaces.ts";
import { signInAs, startAccountSite } from "./account-fixture.ts";

test("a former query address opens what the home page opens, with no error", async ({ page }) => {
  const site = await startAccountSite();
  try {
    const db = await site.service.d1();
    const owner = await createTestAccount(db);
    const id = crypto.randomUUID();
    await seedWorkspaces(db, owner, [{ id, name: "Payments", key: "PAY" }]);
    await signInAs(page, site.service, owner.sessionToken);
    const errors: string[] = [];
    page.on("pageerror", (error) => errors.push(error.message));

    await page.goto(site.entry);
    const heading = page.getByRole("heading").first();
    await expect(heading).toBeVisible();
    await expect(page).not.toHaveURL((url) => url.pathname === "/login");
    const home = new URL(page.url()).pathname;
    const title = await heading.innerText();

    for (const former of [
      `workspaces=${id}&task=PAY-1`,
      `workspaces=${id}&tab=projects`,
      "explainers=list",
      "bot=iris&env=env-1",
    ]) {
      // Each starts without a last place, as the first visit did.
      await page.evaluate(() => {
        for (const key of Object.keys(localStorage))
          if (key.startsWith("sigo:last-location:")) localStorage.removeItem(key);
      });
      await page.goto(`${site.entry}&${former}`);
      await expect(heading, former).toHaveText(title);
      await expect(page, former).toHaveURL((url) => url.pathname === home);
      await expect(page.getByText("does not exist"), former).toHaveCount(0);
      await expect(page.getByRole("alert"), former).toHaveCount(0);
    }
    expect(errors).toEqual([]);
  } finally {
    await site.dispose();
  }
});
