import { randomBytes } from "node:crypto";
import { mkdirSync } from "node:fs";
import { dirname, join } from "node:path";

import { expect, test, type TestInfo } from "@playwright/test";

import { createTestAccount } from "../../apps/server/test/accounts.ts";
import { createEnvironment, link } from "../../apps/server/test/environments.ts";
import { signInAs, startAccountSite } from "./account-fixture.ts";
import { recordDesignShot } from "./design-shot.ts";

// Settings > Devices on Web (board DeskDevices view=development): the Service keeps the origin that each computer signed,
// and the page groups by it, not by the name. The Service is the local API Worker with the real D1 migrations.

function evidence(testInfo: TestInfo, filename: string) {
  const path = process.env.SIGO_EVIDENCE_DIR
    ? join(process.env.SIGO_EVIDENCE_DIR, filename)
    : testInfo.outputPath(filename);
  mkdirSync(dirname(path), { recursive: true });
  return path;
}

test.setTimeout(90_000);

for (const theme of ["dark", "light"] as const)
  test(`Settings lists development instances under Development and removes one: ${theme}`, async ({
    browser,
  }, testInfo) => {
    const context = await browser.newContext({
      viewport: { width: 1440, height: 900 },
      deviceScaleFactor: 2,
      colorScheme: theme,
    });
    const page = await context.newPage();
    const site = await startAccountSite();
    try {
      const { service } = site;
      const account = await createTestAccount(await service.d1(), { name: "Ada Lovelace" });
      const hostKey = randomBytes(32).toString("base64url");
      const worktree = (label: string) => ({
        ...createEnvironment(),
        origin: { kind: "development" as const, hostKey, label },
      });
      const add = async (environment: ReturnType<typeof createEnvironment>, name: string) =>
        expect((await link(service, account, environment, name)).status).toBe(200);
      // Its name looks like a worktree, but it is an installed computer.
      await add(createEnvironment(), "Mac mini (main)");
      await add(worktree("MacBook Pro (main)"), "MacBook Pro (main)");
      await add(worktree("MacBook Pro (feat-sigo-13)"), "MacBook Pro (feat-sigo-13)");

      await signInAs(page, service, account.sessionToken);
      await page.goto(`${site.entry}&settings=devices`, { waitUntil: "domcontentloaded" });
      const settings = page.getByRole("dialog", { name: "Settings", exact: true });
      const computers = settings.getByRole("list", { name: "Computers" });
      const development = settings.getByRole("list", { name: "Development" });
      await expect(computers.getByRole("listitem")).toHaveText([/^Mac mini \(main\)/]);
      await expect(development.getByRole("listitem")).toHaveCount(2);
      await expect(settings.getByText("3 of 3")).toBeVisible();
      await development.scrollIntoViewIfNeeded();
      const nav = settings.getByRole("navigation", { name: "Settings" });
      await expect(nav.getByRole("link")).toHaveText([
        "Appearance",
        "Keyboard",
        "Devices",
        "Models",
        "Connectors",
        /Ada Lovelace$/,
      ]);
      await page.screenshot({
        path: evidence(testInfo, `DeskDevices--web-development.${theme}.png`),
      });
      await recordDesignShot(page, {
        board: "DeskDevices",
        state: { platform: "web", view: "development" },
        theme,
      });

      await nav.getByRole("link", { name: "Ada Lovelace" }).click();
      await expect(settings.getByRole("link", { name: "Sign-in methods" })).toBeVisible();
      await expect(settings.getByRole("link", { name: "Plan" })).toBeVisible();
      await expect(settings.getByRole("link", { name: "Personal access tokens" })).toBeVisible();
      await page.screenshot({ path: evidence(testInfo, `DeskAccount--web.${theme}.png`) });
      await settings.getByRole("button", { name: "More", exact: true }).click();
      await expect(page.getByRole("menuitem", { name: "Delete account…" })).toBeVisible();
      await page.screenshot({ path: evidence(testInfo, `DeskAccount--web-menu.${theme}.png`) });
      await page.keyboard.press("Escape");
      await nav.getByRole("link", { name: "Devices" }).click();

      for (const name of ["MacBook Pro (feat-sigo-13)", "MacBook Pro (main)"]) {
        await development.getByRole("button", { name, exact: true }).click();
        const remove = settings.getByRole("button", { name: "Remove…" });
        await expect(remove).toBeVisible();
        await page.screenshot({
          path: evidence(testInfo, `DeskDevices--web-offline.${theme}.png`),
        });
        await remove.click();
        const dialog = page.getByRole("alertdialog", { name: `Remove ${name}?` });
        await dialog.getByRole("button", { name: "Remove computer" }).click();
        await expect(dialog).toBeHidden();
        await expect(settings.getByRole("listitem", { name, exact: true })).toHaveCount(0);
      }
      await expect(development).toHaveCount(0);
      await expect(computers.getByRole("listitem")).toHaveCount(1);
    } finally {
      await context.close();
      await site.dispose();
    }
  });
