import { expect, test } from "@playwright/test";

import { createTestAccount } from "../../apps/server/test/accounts.ts";
import { fakeGitHub } from "../../apps/server/test/fake-github.ts";
import { fakeGoogle } from "../../apps/server/test/fake-google.ts";
import { routeGitHub, startAccountSite } from "./account-fixture.ts";
import { recordDesignShot } from "./design-shot.ts";

// ADR-0130: a provider that is new to an account with the same email names the way in, and joins the account after it.

const email = "ada@company.example";

test("A refused provider leads to the account's own sign-in and can then be added", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const github = fakeGitHub({ id: 7, login: "ada", name: "Ada", email });
  const google = fakeGoogle({ sub: "g-1", name: "Ada", email });
  const site = await startAccountSite({
    github: {
      ...github,
      outbound: (request) =>
        request.url.startsWith("https://oauth2.googleapis.com/")
          ? google.outbound(request)
          : github.outbound(request),
    },
  });
  try {
    const db = await site.service.d1();
    const account = await createTestAccount(db, { email });
    await db.batch([
      db.prepare("UPDATE accounts SET email_verified = 1 WHERE id = ?").bind(account.accountId),
      db
        .prepare(
          "INSERT INTO account_identities (id, account_id, provider_id, provider_account_id, created_at, updated_at) VALUES ('known', ?, 'google', 'g-1', 0, 0)",
        )
        .bind(account.accountId),
    ]);
    await routeGitHub(page, github);
    // Fallback: treat any real request to Google as a test bug.
    await page.route("https://accounts.google.com/**", (route) => route.abort());
    await page.route(/\/v1\/web\/sign-in\/google(?:\?.*)?$/, async (route) => {
      const response = await route.fetch({ maxRedirects: 0 });
      const authorize = new URL(response.headers()["location"] ?? "");
      expect(authorize.host).toBe("accounts.google.com");
      const callback = new URL(authorize.searchParams.get("redirect_uri") ?? "");
      callback.searchParams.set("state", authorize.searchParams.get("state") ?? "");
      callback.searchParams.set("code", google.authorize());
      await route.fulfill({
        response,
        headers: { ...response.headers(), location: callback.href },
      });
    });
    await page.route("**/v1/account/sign-in-methods/launch?*", async (route) => {
      const response = await route.fetch({ maxRedirects: 0 });
      const authorize = new URL(response.headers()["location"] ?? "");
      expect(authorize.host).toBe("github.com");
      const callback = new URL(authorize.searchParams.get("redirect_uri") ?? "");
      callback.searchParams.set("state", authorize.searchParams.get("state") ?? "");
      callback.searchParams.set("code", github.authorize());
      await route.fulfill({
        response,
        headers: { ...response.headers(), location: callback.href },
      });
    });

    await page.goto(site.entry);
    await page.getByRole("button", { name: "Continue with GitHub" }).click();
    await expect(page.getByRole("alert")).toHaveText(
      "This email already has a Sigo account. Continue with Google to use it.",
    );
    const ways = page.getByRole("button", { name: /^Continue with/ });
    await expect(ways).toHaveText(["Continue with Google", "Continue with GitHub"]);
    await recordDesignShot(page, {
      board: "WebPair",
      state: { mode: "webExists", lastUsed: "none" },
      theme: "light",
    });

    await ways.first().click();
    const offer = page.getByRole("dialog", { name: "Add GitHub to your account?" });
    await expect(offer).toContainText("Next time you can sign in with Google or GitHub.");
    await recordDesignShot(page, {
      board: "DeskSignInMethods",
      state: { platform: "web", state: "refused" },
      theme: "light",
    });
    await offer.getByRole("button", { name: "Add GitHub" }).click();
    await expect(page.getByText("GitHub added.")).toBeVisible();

    // Both ways now open the same account, and nothing is offered again.
    await page.evaluate(() => localStorage.clear());
    await page.goto(site.entry);
    await page.getByRole("button", { name: "Continue with GitHub" }).click();
    await expect(page.getByRole("complementary", { name: "Sidebar" })).toBeVisible();
    await expect(page.getByRole("dialog")).toHaveCount(0);
  } finally {
    await site.dispose();
  }
});
