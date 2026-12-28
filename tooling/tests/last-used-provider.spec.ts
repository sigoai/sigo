import { expect, test } from "@playwright/test";
import { z } from "zod";

import { DESKTOP_SIGN_IN_REQUESTS_PATH } from "#test-fixtures/accounts-contract";

import { createDesktopPkce } from "../../apps/server/test/desktop.ts";
import { fakeGitHub } from "../../apps/server/test/fake-github.ts";
import type { TestService } from "../../apps/server/test/service.ts";
import {
  routeGitHub,
  startAccountSite,
  startLocalService,
  type AccountSite,
} from "./account-fixture.ts";
import { navigationOf, signOutFromSidebar } from "./web-shell-page.ts";

// Last used OAuth provider hint on `/login` (WebPair `lastUsed` axis, SIGO-551):
// stored strictly in browser localStorage per service origin, works for Web and Desktop-initiated sign-in,
// and degrades cleanly when browser storage throws.

let site: AccountSite | undefined;
let otherService: TestService | undefined;

test.afterEach(async () => {
  try {
    await otherService?.dispose();
  } finally {
    otherService = undefined;
    await site?.dispose();
    site = undefined;
  }
});

test("sign-in page marks the last used provider per service across sign-out", async ({ page }) => {
  const github = fakeGitHub();
  site = await startAccountSite({ github });
  const secondary = await startLocalService({ webOrigin: site.webOrigin });
  otherService = secondary.service;
  await routeGitHub(page, github);

  await page.goto(site.entry);
  await expect(page.getByRole("heading", { name: "Sign in to Sigo" })).toBeVisible();
  const githubButton = page.getByRole("button", { name: "Continue with GitHub" });
  const googleButton = page.getByRole("button", { name: "Continue with Google" });
  await expect(githubButton).not.toContainText("Last used");
  await expect(googleButton).not.toContainText("Last used");

  await githubButton.click();
  await expect(page.getByRole("heading", { name: "My computers" })).toBeVisible();

  await signOutFromSidebar(page);
  await expect(page.getByRole("heading", { name: "Sign in to Sigo" })).toBeVisible();
  await expect(githubButton).toContainText("Last used");
  await expect(googleButton).not.toContainText("Last used");

  // Switching to a different service must not show the previous service's Last used hint.
  const secondLogin = new URL("/login", site.webOrigin);
  secondLogin.searchParams.set("service", otherService.origin.origin);
  await page.goto(secondLogin.href);
  await expect(page.getByRole("heading", { name: "Sign in to Sigo" })).toBeVisible();
  await expect(githubButton).toBeVisible();
  await expect(googleButton).toBeVisible();
  await expect(githubButton).not.toContainText("Last used");
  await expect(googleButton).not.toContainText("Last used");

  // Returning to the original service restores its Last used hint.
  const firstLogin = new URL("/login", site.webOrigin);
  firstLogin.searchParams.set("service", site.service.origin.origin);
  await page.goto(firstLogin.href);
  await expect(githubButton).toContainText("Last used");
  await expect(googleButton).not.toContainText("Last used");
});

test("Desktop sign-in records and displays the last used Google provider", async ({ page }) => {
  site = await startAccountSite();
  const { service } = site;
  const response = await service.fetch(DESKTOP_SIGN_IN_REQUESTS_PATH, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ version: 1, challenge: createDesktopPkce().challenge }),
  });
  expect(response.status).toBe(201);
  const { browserUrl } = z.object({ browserUrl: z.url() }).parse(await response.json());
  const googleSignIn = new URL("/v1/web/sign-in/google", service.origin);

  await page.route(
    (url) => url.origin === googleSignIn.origin && url.pathname === googleSignIn.pathname,
    (route) =>
      route.fulfill({
        status: 200,
        contentType: "text/html",
        body: "<!doctype html><title>Desktop OAuth Stub</title>",
      }),
  );

  await page.goto(browserUrl);
  await expect(page).toHaveURL(/\/desktop\/connected\?.*desktop_request=/);
  await expect(page.getByRole("heading", { name: "Sign in to Sigo Desktop" })).toBeVisible();
  const githubButton = page.getByRole("button", { name: "Continue with GitHub" });
  const googleButton = page.getByRole("button", { name: "Continue with Google" });
  await expect(googleButton).not.toContainText("Last used");

  await googleButton.click();
  await expect(page).toHaveTitle("Desktop OAuth Stub");

  // Both Desktop-initiated and regular Web `/login` visits for the same service show Google as Last used.
  await page.goto(browserUrl);
  await expect(googleButton).toContainText("Last used");
  await expect(githubButton).not.toContainText("Last used");

  const webLogin = new URL("/login", site.webOrigin);
  webLogin.searchParams.set("service", site.service.origin.origin);
  await page.goto(webLogin.href);
  await expect(googleButton).toContainText("Last used");
  await expect(githubButton).not.toContainText("Last used");
});

test("sign-in page renders and completes sign-in when browser storage throws", async ({ page }) => {
  const github = fakeGitHub();
  site = await startAccountSite({ github });
  await routeGitHub(page, github);

  const pageErrors: string[] = [];
  page.on("pageerror", (error) => pageErrors.push(error.message));

  await page.addInitScript(() => {
    if (window.location.pathname !== "/login") return;
    Object.defineProperty(window, "localStorage", {
      configurable: true,
      get() {
        throw new DOMException("Access is denied for this document.", "SecurityError");
      },
    });
  });

  const loginUrl = new URL("/login", site.webOrigin);
  loginUrl.searchParams.set("service", site.service.origin.origin);
  await page.goto(loginUrl.href);

  await expect(page.getByRole("heading", { name: "Sign in to Sigo" })).toBeVisible();
  const githubButton = page.getByRole("button", { name: "Continue with GitHub" });
  const googleButton = page.getByRole("button", { name: "Continue with Google" });
  await expect(githubButton).toBeVisible();
  await expect(googleButton).toBeVisible();
  await expect(githubButton).not.toContainText("Last used");
  await expect(googleButton).not.toContainText("Last used");

  await githubButton.click();
  await expect(page.getByRole("heading", { name: "My computers" })).toBeVisible();
  await expect(
    navigationOf(page).getByRole("button", { name: "Account: Ada Lovelace" }),
  ).toBeVisible();
  expect(pageErrors).toEqual([]);
});
