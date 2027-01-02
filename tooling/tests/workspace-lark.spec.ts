import { expect, test, type BrowserContext, type Page } from "@playwright/test";
import { z } from "zod";

import { createTestAccount } from "../../apps/server/test/accounts.ts";
import { DEFAULT_GITHUB_USER, fakeGitHub } from "../../apps/server/test/fake-github.ts";
import { fakeLark } from "../../apps/server/test/fake-lark.ts";
import { startService } from "../../apps/server/test/service.ts";
import { seedWorkspaces } from "../../apps/server/test/workspaces.ts";
import { routeGitHub, signInAs } from "./account-fixture.ts";
import { startAccountWebHost } from "./account-web-host.ts";
import { recordDesignShot } from "./design-shot.ts";
import { pageUrl } from "./page-url.ts";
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
      pageUrl(webOrigin, service, {
        kind: "tasks",
        address: "payments",
        workspaceSettings: "general",
      }),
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
    const joining = dialog.getByRole("switch", { name: "Company members join automatically" });
    await expect(joining).toBeChecked();
    await recordDesignShot(page, {
      board: "DeskLarkSetup",
      state: { platform: "web", state: "company" },
      theme: "light",
    });
    await dialog.getByRole("button", { name: "Connect Acme" }).click();
    await expect(dialog.getByText("Acme", { exact: true })).toBeVisible();
    await expect(dialog.getByText("test-application-key")).toHaveCount(0);
    await expect(dialog.getByText("Lark verification is on")).toBeVisible();
    await expect(joining).toBeChecked();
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

test("A colleague signs in from an Invite link with Create account", async ({ page, context }) => {
  await signInFromLink(page, context, "Create account");
});

test("A colleague signs in from an Invite link with I already use Sigo", async ({
  page,
  context,
}) => {
  await signInFromLink(page, context, "I already use Sigo");
});

test("An abandoned Lark link cannot attach to a later GitHub sign-in", async ({
  page,
  context,
}) => {
  await signInFromLink(page, context, "abandon");
});

test("A competing Create account can switch with the replacement proof", async ({
  page,
  context,
}) => {
  await signInFromLink(page, context, "conflict");
});

async function signInFromLink(
  page: Page,
  context: BrowserContext,
  choice: "Create account" | "I already use Sigo" | "abandon" | "conflict",
) {
  test.setTimeout(60000);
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
    const existing = await createTestAccount(db, {
      name: "Ada Lovelace",
      email: DEFAULT_GITHUB_USER.email,
      github: DEFAULT_GITHUB_USER,
    });
    const id = crypto.randomUUID();
    await seedWorkspaces(db, owner, [{ id, name: "Payments", key: "PAY" }]);
    const headers = {
      authorization: "Bearer " + owner.sessionToken,
      "content-type": "application/json",
    };
    const path = "/v1/workspaces/" + id;
    const setup = await service.fetch(path + "/lark", {
      method: "POST",
      headers,
      body: JSON.stringify({ appId: "cli_example", secret: "test-application-key" }),
    });
    const { attempt, launch } = z
      .object({ attempt: z.string(), launch: z.url() })
      .parse(await setup.json());
    const redirect = await service.fetch(launch);
    const cookie = z.string().parse(redirect.headers.get("set-cookie")?.split(";")[0]);
    const callback = lark.authorize(z.url().parse(redirect.headers.get("location")));
    expect((await service.fetch(callback, { headers: { cookie } })).status).toBe(200);
    expect(
      (
        await service.fetch(path + "/lark", {
          method: "PUT",
          headers,
          body: JSON.stringify({ attempt, company: "Acme" }),
        })
      ).status,
    ).toBe(200);
    const invite = await service.fetch(path + "/invite-link", {
      method: "PUT",
      headers,
      body: JSON.stringify({ enabled: true }),
    });
    const { url } = z.object({ url: z.url() }).parse(await invite.json());
    lark.setUser("ou_colleague");
    await routeGitHub(page, github);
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
    await page.setViewportSize(
      choice === "Create account" ? { width: 320, height: 640 } : { width: 1440, height: 900 },
    );
    await page.goto(url);
    await expect(page.getByRole("button", { name: "Continue with Lark" })).toBeVisible();
    const board = choice === "Create account" ? "WebLarkNarrow" : "WebLarkLogin";
    const capture = choice === "Create account" || choice === "I already use Sigo";
    if (capture) await recordDesignShot(page, { board, state: { state: "link" }, theme: "light" });
    await page.getByRole("button", { name: "Continue with Lark" }).click();
    await expect(page.getByRole("heading", { name: "New to Sigo?" })).toBeVisible();
    if (capture)
      await recordDesignShot(page, { board, state: { state: "choice" }, theme: "light" });
    if (choice === "abandon") {
      await page.getByRole("button", { name: "I already use Sigo" }).click();
      await page.route("**/v1/web/sign-in/github?*", (route) =>
        route.fulfill({ contentType: "text/html", body: "Provider sign-in" }),
      );
      await page.getByRole("button", { name: "Continue with GitHub" }).click();
      await expect(page.getByText("Provider sign-in")).toBeVisible();
      await page.unroute("**/v1/web/sign-in/github?*");
      await page.goto(new URL("/v1/web/sign-in/github", service.origin).href);
      await expect(page.getByRole("button", { name: "Join Payments" })).toBeVisible();
      await page.goto(url);
      await page.evaluate(() => localStorage.clear());
      await page.reload();
      await page.getByRole("button", { name: "Continue with Lark" }).click();
      await expect(page.getByRole("heading", { name: "New to Sigo?" })).toBeVisible();
      return;
    }
    if (choice === "conflict") {
      const other = await context.newPage();
      await other.goto(url);
      await other.getByRole("button", { name: "Continue with Lark" }).click();
      await other.getByRole("button", { name: "Create account" }).click();
      await expect(other.getByRole("button", { name: "Join Payments" })).toBeVisible();
      await other.evaluate(() => localStorage.clear());
      await other.close();
      await page.getByRole("button", { name: "Create account" }).click();
      await expect(page.getByRole("heading", { name: "Lark is already linked" })).toBeVisible();
      await expect(
        page.getByText("Switch to Lark to continue to Payments.", { exact: false }),
      ).toBeVisible();
      await recordDesignShot(page, { board, state: { state: "conflict" }, theme: "light" });
      await page.reload();
      await page.getByRole("button", { name: "Switch account" }).click();
      await expect(page.getByRole("button", { name: "Join Payments" })).toBeVisible();
      expect(page.url()).toBe(url);
      return;
    }
    await page.getByRole("button", { name: choice }).click();
    if (choice === "I already use Sigo") {
      await expect(page.getByRole("button", { name: "Continue with GitHub" })).toBeVisible();
      await recordDesignShot(page, {
        board: "WebLarkLogin",
        state: { state: "existing" },
        theme: "light",
      });
      await page.getByRole("button", { name: "Continue with GitHub" }).click();
    }
    await expect(page.getByRole("button", { name: "Join Payments" })).toBeVisible();
    expect(page.url()).toBe(url);
    await expect(page.locator("body")).not.toContainText(".invalid");
    const bearer = await page.evaluate(
      (key) => localStorage.getItem(key),
      "sigo-account:" + service.origin.origin,
    );
    const session = await service.fetch("/api/auth/get-session", {
      headers: { authorization: "Bearer " + bearer },
    });
    const account = z.object({ user: z.object({ id: z.string() }) }).parse(await session.json());
    expect(account.user.id === existing.accountId).toBe(choice === "I already use Sigo");
    const another = await context.newPage();
    await another.goto(url);
    await another.evaluate(() => localStorage.clear());
    await another.reload();
    await another.getByRole("button", { name: "Continue with Lark" }).click();
    await expect(another.getByRole("button", { name: "Join Payments" })).toBeVisible();
    expect(another.url()).toBe(url);
    await another.close();
  } finally {
    await service.dispose();
    await web.dispose();
  }
}
