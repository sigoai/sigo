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

test("Sign in with a Workspace address and remember it on this Service", async ({
  page,
  context,
}) => {
  test.setTimeout(90000);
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
    const home = webOrigin + "/?service=" + encodeURIComponent(service.origin.origin);
    await context.route("https://accounts.larksuite.com/**", (route) => route.abort());
    await context.route("**/v1/lark/authorize?*", async (route) => {
      const response = await route.fetch({ maxRedirects: 0 });
      const callback = new URL(
        lark.authorize(response.headers()["location"] ?? ""),
        service.origin,
      );
      await route.fulfill({
        response,
        headers: { ...response.headers(), location: callback.href },
      });
    });
    const settings = await context.newPage();
    await signInAs(settings, service, owner.sessionToken);
    await settings.goto(home + "&workspaces=" + id + "&workspaceSettings=general");
    const dialog = settings.getByRole("dialog", { name: "Workspace settings: Payments" });
    await dialog.getByRole("link", { name: "Lark" }).click();
    await dialog.getByLabel("App ID").fill("cli_example");
    await dialog.getByLabel("App Secret").fill("test-application-key");
    const popup = settings.waitForEvent("popup");
    await dialog.getByRole("button", { name: "Continue with Lark" }).click();
    const browser = await popup;
    await expect(browser.getByText("Return to Workspace settings", { exact: false })).toBeVisible();
    await browser.close();
    await dialog.getByLabel("Company name").fill("Acme");
    await dialog.getByRole("button", { name: "Connect Acme" }).click();
    await dialog.getByRole("button", { name: "Set address" }).click();
    await settings.getByRole("textbox", { name: "Workspace address", exact: true }).fill("acme");
    await settings.getByRole("button", { name: "Save address" }).click();
    await expect(dialog.getByRole("button", { name: "acme", exact: true })).toBeVisible();
    await settings.evaluate(() => localStorage.clear());
    await settings.close();
    await page.goto(home);
    lark.setUser("ou_colleague");
    const continueLark = page.getByRole("button", { name: "Continue with Lark" });
    const address = page.getByLabel("Workspace address");
    await page.setViewportSize({ width: 1440, height: 900 });
    await expect(continueLark).toBeVisible();
    await recordDesignShot(page, {
      board: "WebLarkLogin",
      state: { state: "login" },
      theme: "light",
    });
    await continueLark.click();
    await expect(address).toHaveValue("");
    await recordDesignShot(page, {
      board: "WebLarkLogin",
      state: { state: "address" },
      theme: "light",
    });
    await address.fill("missing");
    await continueLark.click();
    await expect(
      page.getByText("Check the spelling or ask the Owner", { exact: false }),
    ).toBeVisible();
    await address.fill("acme");
    await continueLark.click();
    await page.getByRole("button", { name: "Create account" }).click();
    await page.getByRole("button", { name: "Skip", exact: true }).click();
    await expect(page.getByRole("heading", { name: "You need access" })).toBeVisible();
    await expect(page.getByRole("button", { name: "Request access" })).toBeVisible();
    await page.evaluate(
      (key) => localStorage.removeItem(key),
      "sigo-account:" + service.origin.origin,
    );
    await page.setViewportSize({ width: 320, height: 640 });
    await page.goto(home);
    await continueLark.click();
    await expect(address).toHaveValue("acme");
    await recordDesignShot(page, {
      board: "WebLarkNarrow",
      state: { state: "remembered" },
      theme: "light",
    });
    await address.fill("another");
    await expect(address).toHaveValue("another");
    await address.fill("acme");
    await continueLark.click();
    await expect(page.getByRole("heading", { name: "You need access" })).toBeVisible();
  } finally {
    await service.dispose();
    await web.dispose();
  }
});
