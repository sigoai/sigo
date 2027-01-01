import { expect, test } from "@playwright/test";
import { z } from "zod";

import { createTestAccount } from "../../apps/server/test/accounts.ts";
import { createDesktopPkce } from "../../apps/server/test/desktop.ts";
import { fakeGitHub } from "../../apps/server/test/fake-github.ts";
import { fakeLark } from "../../apps/server/test/fake-lark.ts";
import { startService } from "../../apps/server/test/service.ts";
import { seedWorkspaces } from "../../apps/server/test/workspaces.ts";
import { routeGitHub, signInAs } from "./account-fixture.ts";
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
  const github = fakeGitHub();
  const port = await relayPort();
  const webOrigin = await web.ready;
  const service = await startService({
    origin: "http://127.0.0.1:" + port,
    webOrigin,
    port,
    relayPort: await relayPort(),
    outbound: (request) =>
      request.url.includes("larksuite.com") ? lark.outbound(request) : github.outbound(request),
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
    await dialog.getByRole("switch", { name: "Company members join automatically" }).click();
    await dialog.getByRole("button", { name: "Connect Acme" }).click();
    await dialog.getByRole("button", { name: "Set address" }).click();
    await settings.getByRole("textbox", { name: "Workspace address", exact: true }).fill("acme");
    await settings.getByRole("button", { name: "Save address" }).click();
    await expect(dialog.getByRole("button", { name: "acme", exact: true })).toBeVisible();
    await settings.evaluate(() => localStorage.clear());
    await settings.close();
    const desktop = await context.newPage();
    const { verifier, challenge } = createDesktopPkce();
    const path = "/v1/desktop/sign-in-requests";
    const post = (suffix: string, body: object) =>
      service.fetch(path + suffix, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body),
      });
    const { browserUrl, requestId } = z
      .object({ browserUrl: z.url(), requestId: z.string() })
      .parse(await (await post("", { version: 1, challenge, computer: "Studio" })).json());
    lark.setUser("ou_desktop");
    await desktop.goto(browserUrl);
    const desktopLark = desktop.getByRole("button", { name: "Continue with Lark" });
    await desktopLark.click();
    await desktop.getByLabel("Workspace address").fill("acme");
    await desktopLark.click();
    await desktop.getByRole("button", { name: "Create account" }).click();
    const approve = desktop.getByRole("button", { name: /^Continue as/ });
    await expect(approve).toBeVisible();
    const claim = () => post(`/${requestId}/claim`, { verifier });
    expect(await (await claim()).json()).toEqual({ state: "waiting" });
    await approve.click();
    await expect(desktop.getByRole("heading", { name: "Finishing Desktop sign-in" })).toBeVisible();
    expect((await claim()).status).toBe(200);
    expect((await post(`/${requestId}/confirm`, { verifier })).status).toBe(200);
    await expect(desktop.getByText("Sigo Desktop is signed in", { exact: false })).toBeVisible();
    await desktop.evaluate(() => localStorage.clear());
    await desktop.close();
    const existing = await context.newPage();
    await routeGitHub(existing, github);
    await existing.goto(home);
    await existing.getByRole("button", { name: "Continue with GitHub" }).click();
    await expect(existing.getByRole("heading", { name: "My computers" })).toBeVisible();
    await existing.evaluate(() => localStorage.clear());
    const existingProof = createDesktopPkce();
    const existingRequest = z
      .object({ browserUrl: z.url(), requestId: z.string() })
      .parse(await (await post("", { version: 1, challenge: existingProof.challenge })).json());
    lark.setUser("ou_existing");
    await existing.goto(existingRequest.browserUrl);
    const existingLark = existing.getByRole("button", { name: "Continue with Lark" });
    await existingLark.click();
    await existing.getByLabel("Workspace address").fill("acme");
    await existingLark.click();
    await existing.getByRole("button", { name: "I already use Sigo" }).click();
    await existing.getByRole("button", { name: "Continue with GitHub" }).click();
    await existing.getByRole("button", { name: "Continue as Ada Lovelace" }).click();
    const existingClaim = await post(`/${existingRequest.requestId}/claim`, {
      verifier: existingProof.verifier,
    });
    expect(await existingClaim.json()).toMatchObject({
      state: "claimed",
      account: { name: "Ada Lovelace" },
    });
    expect(
      (await post(`/${existingRequest.requestId}/confirm`, { verifier: existingProof.verifier }))
        .status,
    ).toBe(200);
    await existing.evaluate(() => localStorage.clear());
    await existing.close();
    const cli = await context.newPage();
    const cliPath = "/v1/cli/sign-in-requests";
    const cliProof = createDesktopPkce();
    const cliRequest = await service.fetch(cliPath, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ version: 1, challenge: cliProof.challenge }),
    });
    const cliStart = z
      .object({ browserUrl: z.url(), requestId: z.string() })
      .parse(await cliRequest.json());
    lark.setUser("ou_cli");
    await cli.goto(cliStart.browserUrl);
    const cliLark = cli.getByRole("button", { name: "Continue with Lark" });
    await cliLark.click();
    await cli.getByLabel("Workspace address").fill("acme");
    await cliLark.click();
    await cli.getByRole("button", { name: "Create account" }).click();
    await cli.getByRole("button", { name: /^Continue as/ }).click();
    await expect(cli.getByText("Return to your terminal", { exact: false })).toBeVisible();
    const cliClaim = await service.fetch(cliPath + "/" + cliStart.requestId + "/claim", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ verifier: cliProof.verifier }),
    });
    expect(await cliClaim.json()).toMatchObject({ state: "claimed" });
    await cli.evaluate(() => localStorage.clear());
    await cli.close();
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
