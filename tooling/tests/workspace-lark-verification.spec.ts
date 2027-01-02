import { expect, test } from "@playwright/test";

import { createTestAccount } from "../../apps/server/test/accounts.ts";
import { fakeLark } from "../../apps/server/test/fake-lark.ts";
import { startService } from "../../apps/server/test/service.ts";
import { seedWorkspaces, addWorkspaceMember } from "../../apps/server/test/workspaces.ts";
import { signInAs } from "./account-fixture.ts";
import { startAccountWebHost } from "./account-web-host.ts";
import { pageUrl } from "./page-url.ts";
import { relayPort } from "./relay-port.ts";

test.use({ deviceScaleFactor: 2 });

test("A paused Member can verify with Lark and return to the same Workspace", async ({
  page,
  context,
  browser: chromium,
}) => {
  test.setTimeout(60000);
  await page.setViewportSize({ width: 1440, height: 900 });
  const web = startAccountWebHost();
  const device = await chromium.newContext();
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
    const member = await createTestAccount(db, { name: "Mina" });
    await addWorkspaceMember(db, id, member);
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
      pageUrl(webOrigin, service, {
        kind: "tasks",
        address: "payments",
        workspaceSettings: "general",
      }),
    );
    const dialog = page.getByRole("dialog", { name: "Workspace settings: Payments" });
    await dialog.getByRole("link", { name: "Lark" }).click();
    await expect(dialog.getByText(service.origin.origin + "/api/auth/callback/lark")).toBeVisible();
    await dialog.getByLabel("App ID").fill("cli_example");
    await dialog.getByLabel("App Secret").fill("test-application-key");
    const popup = page.waitForEvent("popup");
    await dialog.getByRole("button", { name: "Continue with Lark" }).click();
    const browser = await popup;
    await expect(browser.getByText("Return to Workspace settings", { exact: false })).toBeVisible();
    await browser.close();
    await dialog.getByLabel("Company name").fill("Acme");
    await dialog.getByRole("switch", { name: "Company members join automatically" }).click();
    await dialog.getByRole("button", { name: "Connect Acme" }).click();
    await expect(dialog.getByText("Acme", { exact: true })).toBeVisible();
    await expect(dialog.getByText("test-application-key")).toHaveCount(0);
    await dialog.getByRole("button", { name: "Turn on verification..." }).click();
    const review = page.getByRole("alertdialog");
    await expect(review.getByText(member.name)).toBeVisible();
    await review.getByRole("button", { name: "Turn on verification", exact: true }).click();
    await expect(dialog.getByText("Lark verification is on")).toBeVisible();
    const colleague = await context.newPage();
    await signInAs(colleague, service, member.sessionToken);
    const url = pageUrl(webOrigin, service, { kind: "tasks", address: "payments" });
    await colleague.goto(url);
    await expect(colleague.getByText("Verify with Acme in Lark", { exact: false })).toBeVisible();
    const worker = await service.miniflare.getWorker();
    await worker.scheduled({
      cron: "*/5 * * * *",
      scheduledTime: new Date(Date.now() + 7 * 86400000),
    });
    const home = webOrigin + "/?service=" + encodeURIComponent(service.origin.origin);
    await colleague.goto(home);
    const paused = "Your access to Payments is paused";
    await expect(colleague.getByText(paused)).toBeVisible();
    await colleague.goto(service.origin.origin + "/v1/lark/verify?workspaceId=" + id);
    await expect(colleague.getByText(paused)).toBeVisible();
    const otherDevice = await device.newPage();
    await signInAs(otherDevice, service, member.sessionToken);
    await otherDevice.clock.install();
    await otherDevice.goto(pageUrl(home, service, { kind: "workspaces" }));
    await expect(otherDevice.getByText(paused)).toBeVisible();
    await otherDevice.getByRole("button", { name: "Skip", exact: true }).click();
    // Someone who cannot verify can still make a Workspace of their own.
    await otherDevice
      .locator('[data-slot="workspace-top-bar"]')
      .getByRole("button")
      .first()
      .click();
    await otherDevice.getByRole("menuitem", { name: "New Workspace…" }).click();
    await expect(otherDevice.getByRole("dialog", { name: "New Workspace" })).toBeVisible();
    await otherDevice.keyboard.press("Escape");

    await colleague.bringToFront();
    // A fixture session has no provider until the Member links Lark.
    await expect(colleague.getByRole("dialog", { name: "Add a way to sign in" })).toBeVisible();
    await colleague.getByRole("button", { name: "Skip", exact: true }).click();
    lark.setUser("ou_colleague");
    await colleague.getByRole("button", { name: "Continue with Lark" }).click();
    await colleague.getByRole("button", { name: "Link Lark and verify" }).click();
    await colleague.getByRole("button", { name: "Skip", exact: true }).click();
    await expect(colleague.getByRole("button", { name: "New Task" })).toBeVisible();
    await expect(colleague.getByText(paused)).toHaveCount(0);
    await otherDevice.bringToFront();
    await otherDevice.clock.fastForward(31000);
    await expect(otherDevice.getByRole("button", { name: "New Task" })).toBeVisible();
  } finally {
    await device.close();
    await service.dispose();
    await web.dispose();
  }
});
