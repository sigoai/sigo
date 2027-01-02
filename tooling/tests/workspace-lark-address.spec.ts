import { expect, test, type Page } from "@playwright/test";
import { z } from "zod";

import { createDesktopPkce } from "../../apps/server/test/desktop.ts";
import { routeGitHub, signInAs } from "./account-fixture.ts";
import { recordDesignShot } from "./design-shot.ts";
import { connectLark, startLarkService } from "./lark-fixture.ts";
import { pageUrl } from "./page-url.ts";

test.use({ deviceScaleFactor: 2 });

// The Owner starts with a test session and can be prompted to add a sign-in method.
function dismissSignInSuggestion(page: Page) {
  const skip = page.getByRole("button", { name: "Skip", exact: true });
  // Settings that open from a link can cover the suggestion while this clicks. The page behind them needs no click.
  return page.addLocatorHandler(skip, () => skip.click({ timeout: 1000 }).catch(() => undefined), {
    noWaitAfter: true,
  });
}

test("Sign in with a Workspace URL and remember it on this Service", async ({
  browser,
  page,
  context,
}) => {
  test.setTimeout(90000);
  const setup = await startLarkService(context);
  const { github, home, lark, service } = setup;
  try {
    const settings = await context.newPage();
    await dismissSignInSuggestion(settings);
    const dialog = await connectLark(settings, setup);
    await dialog.getByRole("switch", { name: "Company members join automatically" }).click();
    await dialog.getByRole("button", { name: "Connect Acme" }).click();
    await expect(dialog.getByText(setup.link("payments"))).toBeVisible();
    await dialog.getByText("General", { exact: true }).click();
    const url = settings.getByLabel("Workspace URL", { exact: true });
    await expect(url).toHaveValue("payments");
    await url.fill("edgex-2");
    await expect(dialog.getByText("Available", { exact: true })).toBeVisible();
    await url.press("Enter");
    await expect(dialog.getByText("Earlier links keep working.")).toBeVisible();
    await dialog.getByText("Lark", { exact: true }).click();
    await expect(dialog.getByText(setup.link("edgex-2"))).toBeVisible();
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
    const site = new URL(home);
    site.pathname = "/edgex-2";
    await desktop.getByLabel("Workspace URL").fill(site.href.slice(site.protocol.length + 2));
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
    await expect(existing.getByRole("complementary", { name: "Sidebar" })).toBeVisible();
    await existing.evaluate(() => localStorage.clear());
    const existingProof = createDesktopPkce();
    const existingRequest = z
      .object({ browserUrl: z.url(), requestId: z.string() })
      .parse(await (await post("", { version: 1, challenge: existingProof.challenge })).json());
    lark.setUser("ou_existing");
    await existing.goto(existingRequest.browserUrl);
    const existingLark = existing.getByRole("button", { name: "Continue with Lark" });
    await existingLark.click();
    await existing.getByLabel("Workspace URL").fill(site.href);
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
    await cli.getByLabel("Workspace URL").fill(setup.link("edgex-2"));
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
    const address = page.getByLabel("Workspace URL");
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
    for (const invalid of [
      "Edgex 2",
      "Edgex-2!",
      "支付",
      site.href.replace("/edgex-2", "/other/../edgex-2"),
      setup.link("edgex-2").replace(site.host, "other.example"),
      setup.link("edgex-2") + "&service=https://other.example",
    ]) {
      await address.fill(invalid);
      await continueLark.click();
      await expect(address).toHaveValue(invalid);
      await expect(page.getByRole("alert")).toContainText("Workspace settings > General");
    }
    await address.fill("missing");
    await continueLark.click();
    await expect(page.getByText("Check the Workspace URL", { exact: false })).toBeVisible();
    await address.fill("edgex-2");
    await continueLark.click();
    await page.getByRole("button", { name: "Create account" }).click();
    await page.getByRole("button", { name: "Skip", exact: true }).click();
    await expect(page.getByRole("heading", { name: "You need access" })).toBeVisible();
    await expect(page.getByRole("button", { name: "Request access" })).toBeVisible();
    await page.evaluate(
      (key) => localStorage.removeItem(key),
      "sigo-account:" + service.origin.origin,
    );
    // The saved URL still points to the same Workspace after its Owner changes it.
    const owner = await browser.newPage();
    await signInAs(owner, service, setup.owner.sessionToken);
    await owner.goto(
      pageUrl(home, service, {
        kind: "tasks",
        address: "edgex-2",
        workspaceSettings: "general",
      }),
    );
    await dismissSignInSuggestion(owner);
    const currentUrl = owner.getByLabel("Workspace URL", { exact: true });
    await expect(currentUrl).toHaveValue("edgex-2");
    await currentUrl.fill("payments-new");
    await expect(owner.getByText("Available", { exact: true })).toBeVisible();
    await currentUrl.press("Enter");
    await expect(owner.getByText("Earlier links keep working.")).toBeVisible();
    await owner.close();
    await page.setViewportSize({ width: 320, height: 640 });
    await page.goto(home);
    await expect(page.getByText("Lark signs you in to Payments.")).toBeVisible();
    await expect(page.getByRole("button", { name: /Continue with/ }).first()).toHaveText(
      /Continue with Lark.*Last used/,
    );
    await recordDesignShot(page, {
      board: "WebLarkNarrow",
      state: { state: "returning" },
      theme: "light",
    });
    await page.getByRole("button", { name: "Use another Workspace" }).click();
    await expect(address).toHaveValue("edgex-2");
    await recordDesignShot(page, {
      board: "WebLarkNarrow",
      state: { state: "remembered" },
      theme: "light",
    });
    // Pasting a sign-in link keeps the whole link visible.
    await address.fill(setup.link("another"));
    await expect(address).toHaveValue(setup.link("another"));
    await page.getByRole("button", { name: "Back" }).click();
    await continueLark.click();
    await expect(page.getByRole("heading", { name: "You need access" })).toBeVisible();
  } finally {
    await setup.dispose();
  }
});
