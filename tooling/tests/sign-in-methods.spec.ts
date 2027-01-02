import { expect, test } from "@playwright/test";

import { createTestAccount } from "../../apps/server/test/accounts.ts";
import { fakeGitHub } from "../../apps/server/test/fake-github.ts";
import { seedWorkspaces } from "../../apps/server/test/workspaces.ts";
import { startAccountSite } from "./account-fixture.ts";
import { recordDesignShot } from "./design-shot.ts";

test("A Lark user can skip the suggestion, add GitHub and remove it in Settings", async ({
  page,
}) => {
  test.setTimeout(60_000);
  await page.setViewportSize({ width: 1440, height: 900 });
  const capture = (state: string) =>
    recordDesignShot(page, {
      board: "DeskSignInMethods",
      state: { platform: "web", state },
      theme: "light",
    });
  const github = fakeGitHub();
  const site = await startAccountSite({ github, bindings: { SIGO_LARK_ENABLED: "true" } });
  try {
    const db = await site.service.d1();
    const account = await createTestAccount(db, { email: "placeholder@lark-sub.invalid" });
    const workspace = crypto.randomUUID();
    const connection = crypto.randomUUID();
    await seedWorkspaces(db, account, [{ id: workspace, name: "Acme", key: "AC" }]);
    await db
      .prepare(
        "INSERT INTO lark_apps (id, region, app_id, tenant_key, company, encrypted_secret) VALUES (?, 'lark', 'cli_example', 'tenant', 'Acme', 'example')",
      )
      .bind(connection)
      .run();
    await db
      .prepare("INSERT INTO workspace_lark_apps (workspace_id, connection_id) VALUES (?, ?)")
      .bind(workspace, connection)
      .run();
    await db
      .prepare(
        "INSERT INTO lark_identities (account_id, region, app_id, open_id, tenant_key) VALUES (?, 'lark', 'cli_example', 'ou_account', 'tenant')",
      )
      .bind(account.accountId)
      .run();
    await page.addInitScript(
      ({ web, origin, token }) => {
        if (location.origin === web) localStorage.setItem("sigo-account:" + origin, token);
      },
      { web: site.webOrigin, origin: site.service.origin.origin, token: account.sessionToken },
    );
    await page.route("https://github.com/**", (route) => route.abort());
    await page.route("**/v1/account/sign-in-methods/launch?*", async (route) => {
      const response = await route.fetch({ maxRedirects: 0 });
      const authorize = new URL(response.headers()["location"] ?? "");
      expect(authorize.origin).toBe("https://github.com");
      const callback = new URL(authorize.searchParams.get("redirect_uri") ?? "");
      callback.searchParams.set("state", authorize.searchParams.get("state") ?? "");
      callback.searchParams.set("code", github.authorize());
      await route.fulfill({
        response,
        headers: { ...response.headers(), location: callback.href },
      });
    });
    await page.goto(site.entry);
    await expect(page).toHaveURL(/\/workspaces(?:\?|$)|\/tasks(?:\?|$)/);
    await expect(page.getByText("Add another way to sign in")).toBeVisible();
    await capture("suggest");
    await page.getByRole("button", { name: "Skip" }).click();
    await page.reload();
    await expect(page.getByRole("complementary", { name: "Sidebar" })).toBeVisible();
    await expect(page.getByText("Add another way to sign in")).toHaveCount(0);
    const settings = new URL(site.entry);
    settings.searchParams.set("settings", "account");
    await page.goto(settings.href);
    await page.getByRole("link", { name: "Sign-in methods" }).click();
    await expect(page.getByText("Add another method before you remove this one.")).toBeVisible();
    await capture("last");
    await page.getByRole("button", { name: "Add method…" }).click();
    await capture("add");
    await page.getByRole("button", { name: "Continue with GitHub" }).click();
    await expect(page.getByText("GitHub added.")).toBeVisible();
    await capture("added");
    await page.getByRole("button", { name: "Remove GitHub…" }).click();
    await expect(page.getByText(/You can still sign in with Lark\./)).toBeVisible();
    await capture("remove");
    await page.getByRole("button", { name: "Remove GitHub", exact: true }).click();
    await expect(page.getByText("GitHub removed.")).toBeVisible();
    await capture("removed");
    await expect(page.getByRole("button", { name: "Remove Lark…" })).toBeDisabled();

    await page.route("**/v1/account/sign-in-methods", (route) =>
      route.fulfill({
        json: {
          fresh: true,
          available: [],
          lark: [],
          methods: [
            { id: "a", provider: "lark", company: "Acme", impacts: [] },
            { id: "b", provider: "lark", company: "Beta", impacts: [] },
            { id: "c", provider: "lark", impacts: [] },
          ],
        },
      }),
    );
    await page.reload();
    await page.getByRole("button", { name: "Remove Lark…" }).first().click();
    await expect(page.getByText("Remove Lark for Acme?")).toBeVisible();
    await expect(
      page.getByText(/You can still sign in with Lark for Beta or Lark\./),
    ).toBeVisible();
  } finally {
    await site.dispose();
  }
});
