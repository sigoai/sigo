import { createHash, randomBytes } from "node:crypto";

import { expect, test, type Page } from "@playwright/test";

import {
  DESKTOP_CALLBACK_URL,
  DESKTOP_CONNECTED_PATH,
  DESKTOP_SIGN_IN_PATH,
  readDesktopHandoff,
} from "#test-fixtures/accounts-contract";

import { DEFAULT_GITHUB_USER, fakeGitHub } from "../../apps/server/test/fake-github.ts";
import { routeGitHub, startAccountSite, type AccountSite } from "./account-fixture.ts";

// Web Desktop sign-in flow (SIGO-550 / Decision 0101): Desktop opens the system browser to sign in ->
// browser completes OAuth -> lands on `/desktop/connected` (Connected to Sigo), strips credentials from
// the address bar, establishes an independent Web Account session, auto-triggers the Desktop deep link,
// keeps a persistent `Open Sigo` retry link, and handles Web exchange failure and OAuth cancellation.

let site: AccountSite | undefined;

test.afterEach(async () => {
  await site?.dispose();
  site = undefined;
});

function pkce() {
  const verifier = randomBytes(32).toString("base64url");
  return {
    verifier,
    challenge: createHash("sha256").update(verifier).digest("base64url"),
    state: randomBytes(12).toString("base64url"),
  };
}

function desktopSignInEntry(serviceOrigin: URL, login: { state: string; challenge: string }) {
  const url = new URL(DESKTOP_SIGN_IN_PATH, serviceOrigin);
  url.searchParams.set("state", login.state);
  url.searchParams.set("code_challenge", login.challenge);
  return url.href;
}

async function captureDesktopDeepLinks(page: Page) {
  await page.addInitScript(() => {
    Reflect.set(window, "__sigoDesktopDeepLinks", []);
  });
}

function readCapturedDesktopDeepLinks(page: Page) {
  return page.evaluate(() => [
    ...((Reflect.get(window, "__sigoDesktopDeepLinks") as string[]) ?? []),
  ]);
}

const TEST_AVATAR_DATA_URI =
  "data:image/svg+xml;utf8," +
  encodeURIComponent(
    '<svg xmlns="http://www.w3.org/2000/svg" width="64" height="64"><rect width="64" height="64" fill="#4f57d9"/></svg>',
  );

test("Desktop sign-in lands on Connected to Sigo with account name and avatar, strips URL credentials, stays signed in on reload, and yields independent Desktop and Web sessions", async ({
  page,
}) => {
  const github = fakeGitHub({ ...DEFAULT_GITHUB_USER, avatarUrl: TEST_AVATAR_DATA_URI });
  site = await startAccountSite({ github });
  await captureDesktopDeepLinks(page);
  await routeGitHub(page, github, true);

  const login = pkce();
  await page.goto(desktopSignInEntry(site.service.origin, login));

  await expect(page.getByRole("heading", { name: "Sign in to Sigo" })).toBeVisible();
  await page.getByRole("button", { name: "Continue with GitHub" }).click();

  await expect(page.getByRole("heading", { name: "Connected to Sigo" })).toBeVisible();
  expect(new URL(page.url()).pathname).toBe(DESKTOP_CONNECTED_PATH);
  // Credentials must never stay in the URL hash.
  expect(new URL(page.url()).hash).toBe("");

  // Top bar and card show account name, email, and avatar.
  const banner = page.getByRole("banner");
  await expect(banner).toContainText("Ada Lovelace");
  await expect(banner.locator('img[data-slot="avatar-image"]')).toHaveAttribute(
    "src",
    TEST_AVATAR_DATA_URI,
  );
  const card = page.getByRole("region", { name: "Connected to Sigo" });
  await expect(card).toContainText("Ada Lovelace");
  await expect(card).toContainText("ada@example.test");
  await expect(card.locator('img[data-slot="avatar-image"]')).toHaveAttribute(
    "src",
    TEST_AVATAR_DATA_URI,
  );
  await expect(card.getByRole("link", { name: "Download Sigo" })).toHaveAttribute(
    "href",
    "https://github.com/sigoai/sigo/releases/latest",
  );
  await expect(card).toContainText("You can close this tab.");

  // Persistent Open Sigo link carries the valid Desktop callback deep link.
  const openSigo = card.getByRole("link", { name: "Open Sigo" });
  await expect(openSigo).toBeVisible();
  const deepLink = await openSigo.getAttribute("href");
  expect(deepLink).toBeTruthy();
  expect(deepLink!.startsWith(`${DESKTOP_CALLBACK_URL}#token=`)).toBe(true);
  await expect.poll(() => readCapturedDesktopDeepLinks(page)).toEqual([deepLink!]);

  // Desktop can redeem that deep link with its PKCE verifier for an independent Desktop session.
  const desktopHandoff = readDesktopHandoff(deepLink!);
  expect(desktopHandoff?.kind).toBe("code");
  if (desktopHandoff?.kind !== "code") throw new Error("Expected desktop code handoff");
  expect(desktopHandoff.state).toBe(login.state);
  expect(desktopHandoff.provider).toBe("github");

  const exchanged = await site.service.fetch("/api/auth/electron/token", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      token: desktopHandoff.code,
      state: login.state,
      code_verifier: login.verifier,
    }),
  });
  expect(exchanged.status).toBe(200);
  const { token: desktopToken } = (await exchanged.json()) as { token: string };

  // Web holds its own distinct Bearer session token and stays signed in across reload.
  const webToken = await page.evaluate(
    (key) => localStorage.getItem(key),
    `sigo-account:${site.service.origin.origin}`,
  );
  expect(webToken).toBeTruthy();
  expect(webToken).not.toBe(desktopToken);

  await page.reload();
  await expect(page.getByRole("heading", { name: "Connected to Sigo" })).toBeVisible();
  await expect(page.getByRole("banner")).toContainText("Ada Lovelace");
  // Reloading does not auto-trigger the Desktop deep link again.
  expect(await readCapturedDesktopDeepLinks(page)).toEqual([]);

  // Navigating to Web home ("My computers") works without signing in again.
  await page.getByRole("banner").getByRole("link", { name: "Ada Lovelace" }).click();
  await expect(page.getByRole("heading", { name: "My computers" })).toBeVisible();
});

test("Desktop sign-in falls back to webFailed notice when Web token exchange fails while keeping Open Sigo usable", async ({
  page,
}) => {
  const github = fakeGitHub();
  site = await startAccountSite({ github });
  await captureDesktopDeepLinks(page);
  await routeGitHub(page, github, true);
  await page.route("**/api/auth/one-time-token/verify", (route) =>
    route.fulfill({
      status: 400,
      contentType: "application/json",
      body: '{"code":"INVALID_TOKEN"}',
    }),
  );

  const login = pkce();
  await page.goto(desktopSignInEntry(site.service.origin, login));
  await page.getByRole("button", { name: "Continue with GitHub" }).click();

  await expect(page.getByRole("heading", { name: "Connected to Sigo" })).toBeVisible();
  expect(new URL(page.url()).hash).toBe("");
  await expect(page.getByRole("banner")).not.toContainText("Ada Lovelace");
  await expect(page.getByRole("status")).toContainText(
    "Browser sign-in did not complete. Your desktop app can still finish signing in, and you can sign in to Sigo on the web later.",
  );

  const openSigo = page.getByRole("link", { name: "Open Sigo" });
  const deepLink = await openSigo.getAttribute("href");
  expect(deepLink).toBeTruthy();
  await expect.poll(() => readCapturedDesktopDeepLinks(page)).toEqual([deepLink!]);
  const desktopHandoff = readDesktopHandoff(deepLink!);
  expect(desktopHandoff?.kind).toBe("code");
  if (desktopHandoff?.kind !== "code") throw new Error("Expected desktop code handoff");

  const exchanged = await site.service.fetch("/api/auth/electron/token", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      token: desktopHandoff.code,
      state: login.state,
      code_verifier: login.verifier,
    }),
  });
  expect(exchanged.status).toBe(200);
});

test("canceling Desktop GitHub OAuth lands on oauthFailed with inline error, notifies Desktop, and Try again returns to login preserving service", async ({
  page,
}) => {
  const github = fakeGitHub();
  site = await startAccountSite({ github });
  await captureDesktopDeepLinks(page);
  await routeGitHub(page, github, false);

  let handoffLocation: string | undefined;
  page.on("response", (response) => {
    if (new URL(response.url()).pathname === "/v1/desktop/handoff") {
      handoffLocation = response.headers()["location"];
    }
  });

  const login = pkce();
  await page.goto(desktopSignInEntry(site.service.origin, login));
  await page.getByRole("button", { name: "Continue with GitHub" }).click();

  await expect(page.getByRole("heading", { name: "Sign-in did not complete" })).toBeVisible();
  expect(new URL(page.url()).pathname).toBe(DESKTOP_CONNECTED_PATH);
  expect(new URL(page.url()).hash).toBe("");
  await expect(page.getByRole("banner")).not.toContainText("Ada Lovelace");
  await expect(page.getByRole("alert")).toContainText(
    "Authorization was canceled or could not be verified. Sigo Desktop was notified so it stopped waiting.",
  );
  expect(handoffLocation).toBeTruthy();
  const handoffUrl = new URL(handoffLocation!);
  expect(handoffUrl.pathname).toBe(DESKTOP_CONNECTED_PATH);
  expect(new URLSearchParams(handoffUrl.hash.slice(1)).get("error")).toBe("access_denied");
  await expect
    .poll(() => readCapturedDesktopDeepLinks(page))
    .toEqual([`${DESKTOP_CALLBACK_URL}#error=access_denied`]);

  await page.getByRole("button", { name: "Try again" }).click();
  await expect(page.getByRole("heading", { name: "Sign in to Sigo" })).toBeVisible();
  const loginUrl = new URL(page.url());
  expect(loginUrl.pathname).toBe("/login");
  expect(loginUrl.searchParams.get("service")).toBe(site.service.origin.origin);
});
