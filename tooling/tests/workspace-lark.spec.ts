import { expect, test } from "@playwright/test";

import { createTestAccount } from "../../apps/server/test/accounts.ts";
import { fakeLark } from "../../apps/server/test/fake-lark.ts";
import { startService } from "../../apps/server/test/service.ts";
import { seedWorkspaces } from "../../apps/server/test/workspaces.ts";
import { signInAs } from "./account-fixture.ts";
import { startAccountWebHost } from "./account-web-host.ts";
import { recordDesignShot } from "./design-shot.ts";
import { relayPort } from "./relay-port.ts";

test.use({ deviceScaleFactor: 2 });

test("An Owner connects a Lark app after confirming the company", async ({ page, context }) => {
  test.setTimeout(60000);
  await page.setViewportSize({ width: 1440, height: 900 });
  const web = startAccountWebHost();
  const lark = fakeLark();
  const port = await relayPort();
  const webOrigin = await web.ready;
  const service = await startService({
    origin: "http://127.0.0.1:" + port,
    webOrigin,
    port,
    relayPort: await relayPort(),
    outbound: lark.outbound,
    bindings: { SIGO_LARK_ENABLED: "true" },
  });
  try {
    const db = await service.d1();
    const owner = await createTestAccount(db);
    const id = crypto.randomUUID();
    await seedWorkspaces(db, owner, [{ id, name: "Payments", key: "PAY" }]);
    await signInAs(page, service, owner.sessionToken);
    await context.route("https://accounts.larksuite.com/**", (route) => route.abort());
    await context.route("**/v1/lark/authorize?*", async (route) => {
      const response = await route.fetch({ maxRedirects: 0 });
      const authorize = response.headers()["location"] ?? "";
      const callback = new URL(lark.authorize(authorize), service.origin);
      await route.fulfill({
        response,
        headers: { ...response.headers(), location: callback.href },
      });
    });
    await page.goto(
      webOrigin +
        "/?service=" +
        encodeURIComponent(service.origin.origin) +
        "&workspaces=" +
        id +
        "&workspaceSettings=general",
    );
    const dialog = page.getByRole("dialog", { name: "Workspace settings: Payments" });
    await dialog.getByRole("link", { name: "Lark" }).click();
    await expect(dialog.getByText(service.origin.origin + "/api/auth/callback/lark")).toBeVisible();
    await recordDesignShot(page, {
      board: "DeskLarkSetup",
      state: { platform: "web", state: "empty" },
      theme: "light",
    });
    await dialog.getByLabel("App ID").fill("cli_example");
    await dialog.getByLabel("App Secret").fill("test-application-key");
    const popup = page.waitForEvent("popup");
    await dialog.getByRole("button", { name: "Continue with Lark" }).click();
    const browser = await popup;
    await expect(browser.getByText("Return to Workspace settings", { exact: false })).toBeVisible();
    await browser.close();
    await dialog.getByLabel("Company name").fill("Acme");
    await dialog.getByRole("button", { name: "Connect Acme" }).click();
    await expect(dialog.getByText("Acme", { exact: true })).toBeVisible();
    await expect(dialog.getByText("test-application-key")).toHaveCount(0);
    await recordDesignShot(page, {
      board: "DeskLarkSetup",
      state: { platform: "web", state: "connected" },
      theme: "light",
    });
  } finally {
    await service.dispose();
    await web.dispose();
  }
});
