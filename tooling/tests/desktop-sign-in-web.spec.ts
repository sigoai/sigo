import { expect, test, type Page } from "@playwright/test";
import { z } from "zod";

import {
  ACCOUNT_AUTH_PATH,
  DESKTOP_AUTHORIZE_PATH,
  DESKTOP_CALLBACK_URL,
  DESKTOP_CONNECTED_PATH,
  DESKTOP_RETRY_URL,
  DESKTOP_SIGN_IN_COMPUTER_PARAM,
  DESKTOP_SIGN_IN_PATH,
  DESKTOP_SIGN_IN_REQUESTS_PATH,
  readDesktopHandoff,
} from "#test-fixtures/accounts-contract";

import { createTestAccount } from "../../apps/server/test/accounts.ts";
import { createDesktopPkce, exchangeDesktopToken } from "../../apps/server/test/desktop.ts";
import { DEFAULT_GITHUB_USER, fakeGitHub } from "../../apps/server/test/fake-github.ts";
import { signInOnWeb } from "../../apps/server/test/web-sign-in.ts";
import { routeGitHub, signInAs, startAccountSite, type AccountSite } from "./account-fixture.ts";

// Web Desktop sign-in flow (SIGO-550 / Decision 0104): Desktop opens the system browser to sign in ->
// browser completes OAuth -> lands on `/desktop/connected` (Connected to Sigo), strips credentials from
// the address bar, establishes an independent Web Account session, auto-triggers the Desktop deep link,
// keeps a persistent `Open Sigo` retry link, and handles Web exchange failure and OAuth cancellation.

let site: AccountSite | undefined;

test.afterEach(async () => {
  await site?.dispose();
  site = undefined;
});

function desktopSignInEntry(
  serviceOrigin: URL,
  login: { state: string; challenge: string },
  computer?: string,
) {
  const url = new URL(DESKTOP_SIGN_IN_PATH, serviceOrigin);
  url.searchParams.set("state", login.state);
  url.searchParams.set("code_challenge", login.challenge);
  if (computer !== undefined) url.searchParams.set(DESKTOP_SIGN_IN_COMPUTER_PARAM, computer);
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

  const login = createDesktopPkce();
  await page.goto(desktopSignInEntry(site.service.origin, login));

  await expect(
    page.getByRole("heading", { name: "Sign in to Sigo Desktop", exact: true }),
  ).toBeVisible();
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

  const exchanged = await exchangeDesktopToken(site.service, {
    token: desktopHandoff.code,
    state: login.state,
    code_verifier: login.verifier,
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

  const login = createDesktopPkce();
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

  const exchanged = await exchangeDesktopToken(site.service, {
    token: desktopHandoff.code,
    state: login.state,
    code_verifier: login.verifier,
  });
  expect(exchanged.status).toBe(200);
});

test("canceling Desktop GitHub OAuth lands on oauthFailed with inline error, notifies Desktop, and Try again triggers Desktop retry without bouncing even when Web is signed in", async ({
  page,
}) => {
  const github = fakeGitHub();
  site = await startAccountSite({ github });
  // Seed an active Web session to verify Try again never bounces to "/" ("My computers").
  const webToken = await signInOnWeb(site.service, github);
  await signInAs(page, site.service, webToken);
  await captureDesktopDeepLinks(page);
  await routeGitHub(page, github, false);

  let handoffLocation: string | undefined;
  page.on("response", (response) => {
    if (new URL(response.url()).pathname === "/v1/desktop/handoff") {
      handoffLocation = response.headers()["location"];
    }
  });

  const login = createDesktopPkce();
  await page.goto(desktopSignInEntry(site.service.origin, login, "Work Mac"));
  await page.getByRole("button", { name: "Use another account" }).click();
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
  await expect
    .poll(() => readCapturedDesktopDeepLinks(page))
    .toEqual([`${DESKTOP_CALLBACK_URL}#error=access_denied`, DESKTOP_RETRY_URL]);
  expect(new URL(page.url()).pathname).toBe(DESKTOP_CONNECTED_PATH);
  await expect(page.getByRole("heading", { name: "Sign-in did not complete" })).toBeVisible();
});

test("visiting /desktop/connected with credentials but without a valid service immediately strips the URL fragment", async ({
  page,
}) => {
  site = await startAccountSite();
  const token = Buffer.from(
    JSON.stringify({ identifier: "a".repeat(32), state: "state12345678" }),
  ).toString("base64url");
  await page.goto(
    `${site.webOrigin}${DESKTOP_CONNECTED_PATH}#token=${token}&handoff=secretWebHandoffToken123456`,
  );
  await expect(page.getByText("This link is missing a valid service parameter.")).toBeVisible();
  expect(new URL(page.url()).hash).toBe("");
});

test("signed-in Web Desktop sign-in shows Continue as with Computer name, never authorizes before click, and enters Connected to Sigo on click", async ({
  page,
}) => {
  const github = fakeGitHub({ ...DEFAULT_GITHUB_USER, avatarUrl: TEST_AVATAR_DATA_URI });
  site = await startAccountSite({ github });
  const webToken = await signInOnWeb(site.service, github);
  await signInAs(page, site.service, webToken);
  await captureDesktopDeepLinks(page);

  const authorizeRequests: string[] = [];
  page.on("request", (request) => {
    if (new URL(request.url()).pathname === ACCOUNT_AUTH_PATH + DESKTOP_AUTHORIZE_PATH) {
      authorizeRequests.push(request.method());
    }
  });

  const login = createDesktopPkce();
  await page.goto(desktopSignInEntry(site.service.origin, login, "MacBook Pro"));

  await expect(
    page.getByRole("heading", { name: "Sign in to Sigo Desktop on MacBook Pro", exact: true }),
  ).toBeVisible();
  await expect(
    page.getByText(
      "You are already signed in to Sigo in this browser. Confirm to connect this computer.",
    ),
  ).toBeVisible();
  await expect(page.getByText("Ada Lovelace", { exact: true })).toBeVisible();
  await expect(page.getByText("ada@example.test", { exact: true })).toBeVisible();
  await expect(page.locator('img[data-slot="avatar-image"]').first()).toHaveAttribute(
    "src",
    TEST_AVATAR_DATA_URI,
  );
  await expect(
    page.getByText(
      "Confirming here signs in only Sigo Desktop on MacBook Pro. Desktop and browser keep separate account sessions.",
    ),
  ).toBeVisible();
  const continueButton = page.getByRole("button", { name: "Continue as Ada Lovelace" });
  const anotherButton = page.getByRole("button", { name: "Use another account" });
  await expect(continueButton).toBeVisible();
  await expect(anotherButton).toBeVisible();

  // Critical security guarantee: no authorization code is issued until the user explicitly clicks Continue as.
  expect(authorizeRequests).toEqual([]);

  await continueButton.click();
  await expect(page.getByRole("heading", { name: "Connected to Sigo" })).toBeVisible();
  expect(authorizeRequests).toEqual(["POST"]);
  expect(new URL(page.url()).pathname).toBe(DESKTOP_CONNECTED_PATH);
  expect(new URL(page.url()).hash).toBe("");
  await expect(page.getByRole("banner")).toContainText("Ada Lovelace");

  const openSigo = page.getByRole("link", { name: "Open Sigo" });
  const deepLink = await openSigo.getAttribute("href");
  expect(deepLink).toBeTruthy();
  await expect.poll(() => readCapturedDesktopDeepLinks(page)).toEqual([deepLink!]);
  const desktopHandoff = readDesktopHandoff(deepLink!);
  expect(desktopHandoff?.kind).toBe("code");
  if (desktopHandoff?.kind !== "code") throw new Error("Expected desktop code handoff");
  expect(desktopHandoff.state).toBe(login.state);

  const exchanged = await exchangeDesktopToken(site.service, {
    token: desktopHandoff.code,
    state: login.state,
    code_verifier: login.verifier,
  });
  expect(exchanged.status).toBe(200);
  const { token: desktopToken } = (await exchanged.json()) as { token: string };
  expect(desktopToken).toBeTruthy();
  expect(desktopToken).not.toBe(webToken);
});

test("Continue as falls back to provider selection when the Web session expired before clicking", async ({
  page,
}) => {
  const github = fakeGitHub();
  site = await startAccountSite({ github });
  const webToken = await signInOnWeb(site.service, github);
  await signInAs(page, site.service, webToken);

  const login = createDesktopPkce();
  await page.goto(desktopSignInEntry(site.service.origin, login, "Work Mac"));
  await expect(
    page.getByRole("heading", { name: "Sign in to Sigo Desktop on Work Mac", exact: true }),
  ).toBeVisible();
  const continueButton = page.getByRole("button", { name: "Continue as Ada Lovelace" });
  await expect(continueButton).toBeVisible();

  // Expire/revoke the Web session on the server before the user clicks Continue as.
  const revoked = await site.service.fetch("/api/auth/sign-out", {
    method: "POST",
    headers: {
      Origin: site.webOrigin,
      Authorization: `Bearer ${webToken}`,
      "Content-Type": "application/json",
    },
    body: "{}",
  });
  expect(revoked.status).toBe(200);

  await continueButton.click();

  // Falls back cleanly to provider selection while keeping Desktop Computer context and clearing stale token.
  await expect(
    page.getByRole("heading", { name: "Sign in to Sigo Desktop on Work Mac", exact: true }),
  ).toBeVisible();
  await expect(page.getByRole("button", { name: "Continue with GitHub" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Continue with Google" })).toBeVisible();
  await expect(continueButton).toHaveCount(0);
  expect(new URL(page.url()).pathname).toBe("/login");
  const storedToken = await page.evaluate(
    (key) => localStorage.getItem(key),
    `sigo-account:${site.service.origin.origin}`,
  );
  expect(storedToken).toBeNull();
});

test("Continue as falls back to provider selection with inline error on non-401 failure without clearing the stored Web session", async ({
  page,
}) => {
  const github = fakeGitHub();
  site = await startAccountSite({ github });
  const webToken = await signInOnWeb(site.service, github);
  await signInAs(page, site.service, webToken);

  await page.route(`**${ACCOUNT_AUTH_PATH}${DESKTOP_AUTHORIZE_PATH}`, (route) =>
    route.fulfill({
      status: 503,
      contentType: "application/json",
      body: '{"code":"SERVICE_UNAVAILABLE"}',
    }),
  );

  const login = createDesktopPkce();
  await page.goto(desktopSignInEntry(site.service.origin, login, "Work Mac"));
  const continueButton = page.getByRole("button", { name: "Continue as Ada Lovelace" });
  await expect(continueButton).toBeVisible();

  await continueButton.click();

  await expect(
    page.getByRole("heading", { name: "Sign in to Sigo Desktop on Work Mac", exact: true }),
  ).toBeVisible();
  await expect(page.getByRole("alert")).toContainText(
    "Could not authorize Sigo Desktop with your current browser session.",
  );
  await expect(page.getByRole("button", { name: "Continue with GitHub" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Continue with Google" })).toBeVisible();
  await expect(continueButton).toHaveCount(0);
  const storedToken = await page.evaluate(
    (key) => localStorage.getItem(key),
    `sigo-account:${site.service.origin.origin}`,
  );
  expect(storedToken).toBe(webToken);
});

test("Use another account preserves Computer name and Last used, replaces Web session on completion, and invalid Computer name falls back cleanly", async ({
  page,
}) => {
  const github = fakeGitHub();
  site = await startAccountSite({ github });
  await captureDesktopDeepLinks(page);
  await routeGitHub(page, github, true);

  // Seed an existing Web session for Grace Hopper and a Last used GitHub hint.
  const grace = await createTestAccount(await site.service.d1(), {
    name: "Grace Hopper",
    email: "grace@example.test",
  });
  await signInAs(page, site.service, grace.sessionToken);
  await page.addInitScript(
    ([origin]) =>
      localStorage.setItem("sigo:last-used-provider", JSON.stringify({ [origin]: "github" })),
    [site.service.origin.origin] as const,
  );

  // First verify an invalid Computer name directly on /login falls back to "Sign in to Sigo Desktop".
  const invalidLoginUrl = new URL("/login", site.webOrigin);
  invalidLoginUrl.searchParams.set("service", site.service.origin.origin);
  invalidLoginUrl.searchParams.set("desktop_state", "desktopState1234");
  invalidLoginUrl.searchParams.set("code_challenge", "desktopChallenge1234");
  invalidLoginUrl.searchParams.set(DESKTOP_SIGN_IN_COMPUTER_PARAM, "Bad\nName");
  await page.goto(invalidLoginUrl.href);
  await expect(
    page.getByRole("heading", { name: "Sign in to Sigo Desktop", exact: true }),
  ).toBeVisible();

  // Now start a valid Desktop sign-in with Computer name -> Continue as Grace Hopper -> Use another account -> sign in as Ada.
  const login = createDesktopPkce();
  await page.goto(desktopSignInEntry(site.service.origin, login, "Studio Mac"));
  await expect(
    page.getByRole("heading", { name: "Sign in to Sigo Desktop on Studio Mac", exact: true }),
  ).toBeVisible();
  await expect(page.getByRole("button", { name: "Continue as Grace Hopper" })).toBeVisible();

  await page.getByRole("button", { name: "Use another account" }).click();
  await expect(
    page.getByRole("heading", { name: "Sign in to Sigo Desktop on Studio Mac", exact: true }),
  ).toBeVisible();
  await expect(
    page.getByText(
      "Sign in once to connect this computer and keep your account signed in on this browser.",
    ),
  ).toBeVisible();
  const githubButton = page.getByRole("button", { name: "Continue with GitHub" });
  await expect(githubButton).toContainText("Last used");

  await githubButton.click();
  await expect(page.getByRole("heading", { name: "Connected to Sigo" })).toBeVisible();
  await expect(page.getByRole("banner")).toContainText("Ada Lovelace");
  await expect(page.getByRole("region", { name: "Connected to Sigo" })).toContainText(
    "ada@example.test",
  );

  // Browser Web session was replaced with Ada Lovelace's account.
  const newWebToken = await page.evaluate(
    (key) => localStorage.getItem(key),
    `sigo-account:${site.service.origin.origin}`,
  );
  expect(newWebToken).toBeTruthy();
  expect(newWebToken).not.toBe(grace.sessionToken);
  const webSession = (await (
    await site.service.fetch("/api/auth/get-session", {
      headers: { Origin: site.webOrigin, Authorization: `Bearer ${newWebToken}` },
    })
  ).json()) as { user: { name: string; email: string } };
  expect(webSession.user.name).toBe("Ada Lovelace");
});

test("HTTPS Desktop handoff preserves account choice and waits for confirmed persistence", async ({
  page,
}) => {
  const github = fakeGitHub();
  site = await startAccountSite({ github });
  const { service } = site;
  const login = createDesktopPkce();
  const post = (suffix: string, body: object) =>
    service.fetch(DESKTOP_SIGN_IN_REQUESTS_PATH + suffix, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
  const created = await post("", { version: 1, challenge: login.challenge, computer: "Studio" });
  expect(created.status).toBe(201);
  const { requestId, browserUrl } = z
    .object({ requestId: z.string(), browserUrl: z.url() })
    .parse(await created.json());
  const proof = { verifier: login.verifier };

  await captureDesktopDeepLinks(page);
  await routeGitHub(page, github);
  await signInAs(page, service, await signInOnWeb(service, github));
  await page.goto(browserUrl);
  await expect(
    page.getByRole("heading", { name: "Sign in to Sigo Desktop on Studio" }),
  ).toBeVisible();
  await expect(page.getByRole("button", { name: "Continue as Ada Lovelace" })).toBeVisible();
  expect(await (await post(`/${requestId}/claim`, proof)).json()).toEqual({ state: "waiting" });

  await page.getByRole("button", { name: "Use another account" }).click();
  await page.getByRole("button", { name: "Continue with GitHub" }).click();
  await page.getByRole("button", { name: "Continue as Ada Lovelace" }).click();
  await expect(page.getByRole("heading", { name: "Finishing Desktop sign-in" })).toBeVisible();
  await page.reload();
  await expect(page.getByRole("heading", { name: "Finishing Desktop sign-in" })).toBeVisible();

  expect((await post(`/${requestId}/claim`, proof)).status).toBe(200);
  await expect(page.getByRole("heading", { name: "Connected to Sigo" })).toHaveCount(0);
  expect((await post(`/${requestId}/confirm`, proof)).status).toBe(200);
  await expect(page.getByRole("heading", { name: "Connected to Sigo" })).toBeVisible();
  expect(await readCapturedDesktopDeepLinks(page)).toEqual([]);
  expect(new URL(page.url()).hash).toBe("");
});
