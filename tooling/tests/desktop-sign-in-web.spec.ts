import { createServer } from "node:http";

import { expect, test } from "@playwright/test";
import { z } from "zod";

import { DESKTOP_SIGN_IN_REQUESTS_PATH } from "#test-fixtures/accounts-contract";

import { createDesktopPkce } from "../../apps/server/test/desktop.ts";
import { fakeGitHub } from "../../apps/server/test/fake-github.ts";
import { signInOnWeb } from "../../apps/server/test/web-sign-in.ts";
import { routeGitHub, signInAs, startAccountSite, type AccountSite } from "./account-fixture.ts";

let site: AccountSite | undefined;

test.afterEach(async () => {
  await site?.dispose();
  site = undefined;
});

test("retired Web Desktop entries show upgrade guidance and discard the previous handoff", async ({
  page,
}) => {
  const github = fakeGitHub();
  site = await startAccountSite({ github });
  const { service } = site;
  await signInAs(page, service, await signInOnWeb(service, github));
  const query = new URLSearchParams({ service: service.origin.origin });
  const requests: string[] = [];
  page.on("request", (request) => {
    if (request.method() === "POST") requests.push(new URL(request.url()).pathname);
  });

  for (const [path, suffix] of [
    ["/login", "&desktop_state=retired-state&code_challenge=retired-challenge"],
    ["/desktop/connected", "#token=retired-code&handoff=retired-handoff"],
  ]) {
    await page.goto(new URL(`${path}?${query}${suffix}`, site.webOrigin).href);
    await expect(page.getByRole("heading", { name: "Update Sigo Desktop" })).toBeVisible();
    await expect(page.getByRole("link", { name: "Download Sigo Desktop" })).toBeVisible();
    await expect(page.getByRole("button", { name: /Continue|Try again/ })).toHaveCount(0);
    await expect(page.getByRole("link", { name: "Open Sigo" })).toHaveCount(0);
    expect(new URL(page.url()).hash).toBe("");
  }
  expect(requests).toEqual([]);
});

test("an older CLI waiting on loopback leaves the complete upgrade instructions visible", async ({
  page,
}) => {
  site = await startAccountSite({ github: fakeGitHub() });
  const received: string[] = [];
  const listener = createServer((request, response) => {
    received.push(request.url ?? "");
    response.end();
  });
  await new Promise<void>((resolve) => listener.listen(0, "127.0.0.1", resolve));
  try {
    const address = listener.address();
    if (!address || typeof address === "string") throw new Error("Expected loopback listener");
    const entry = new URL("/v1/cli/sign-in", site.service.origin);
    entry.searchParams.set("state", `cli-${address.port}-${"a".repeat(43)}`);
    entry.searchParams.set("code_challenge", "b".repeat(43));
    expect((await page.goto(entry.href))?.status()).toBe(426);
    await expect(page.getByRole("heading", { name: "Update the Sigo CLI" })).toBeVisible();
    await expect(page.getByText(/press Ctrl\+C to stop the waiting sign-in/)).toBeVisible();
    await expect(page.getByRole("link", { name: "Download the Sigo CLI" })).toBeVisible();
    expect(page.url()).toBe(entry.href);
    expect(received).toEqual([]);
  } finally {
    await new Promise<void>((resolve, reject) =>
      listener.close((error) => (error ? reject(error) : resolve())),
    );
  }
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
  await expect(page.getByRole("link", { name: "Open Sigo" })).toHaveCount(0);
  expect(new URL(page.url()).hash).toBe("");
});

test("Desktop approval conflict requires a fresh status and another explicit confirmation", async ({
  page,
}) => {
  const github = fakeGitHub();
  site = await startAccountSite({ github });
  const { service } = site;
  const created = await service.fetch(DESKTOP_SIGN_IN_REQUESTS_PATH, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ version: 1, challenge: createDesktopPkce().challenge }),
  });
  const { requestId, browserUrl } = z
    .object({ requestId: z.string(), browserUrl: z.url() })
    .parse(await created.json());
  const endpoint = new URL(`${DESKTOP_SIGN_IN_REQUESTS_PATH}/${requestId}`, service.origin).href;
  let conflicting = true;
  let statusUnavailable = false;
  let approvalAttempts = 0;
  const cors = {
    "access-control-allow-origin": site.webOrigin,
    "content-type": "application/json",
  };
  await page.route(`${endpoint}/approve`, async (route) => {
    if (route.request().method() !== "POST") return route.continue();
    approvalAttempts++;
    if (!conflicting) return route.continue();
    statusUnavailable = true;
    await route.fulfill({ status: 409, headers: cors, json: { code: "account_changed" } });
  });
  await page.route(endpoint, async (route) => {
    if (!statusUnavailable) return route.continue();
    await route.fulfill({ status: 503, headers: cors, json: { code: "unavailable" } });
  });

  await signInAs(page, service, await signInOnWeb(service, github));
  await page.goto(browserUrl);
  const continueButton = page.getByRole("button", { name: "Continue as Ada Lovelace" });
  const review = page.getByRole("button", { name: "Review sign-in" });
  await continueButton.click();
  await expect(
    page.getByRole("heading", { name: "Couldn't confirm Desktop sign-in" }),
  ).toBeVisible();
  await review.click();
  await expect(
    page.getByRole("heading", { name: "Couldn't confirm Desktop sign-in" }),
  ).toBeVisible();
  await expect(continueButton).toHaveCount(0);
  await expect(page.getByRole("heading", { name: "Connected to Sigo" })).toHaveCount(0);

  statusUnavailable = false;
  conflicting = false;
  await review.click();
  await expect(continueButton).toBeVisible();
  expect(approvalAttempts).toBe(1);
  await continueButton.click();
  await expect(page.getByRole("heading", { name: "Finishing Desktop sign-in" })).toBeVisible();
  expect(approvalAttempts).toBe(2);
});

test("Review sign-in recovers a completed request after its approval response is lost", async ({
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
  const created = await post("", { version: 1, challenge: login.challenge });
  const { requestId, browserUrl } = z
    .object({ requestId: z.string(), browserUrl: z.url() })
    .parse(await created.json());
  const requestPath = `/${requestId}`;
  const approve = new URL(`${DESKTOP_SIGN_IN_REQUESTS_PATH}${requestPath}/approve`, service.origin);
  let approvalAttempts = 0;
  await page.route(approve.href, async (route) => {
    if (route.request().method() !== "POST") return route.continue();
    approvalAttempts++;
    expect((await route.fetch()).status()).toBe(200);
    await route.abort();
  });
  await signInAs(page, service, await signInOnWeb(service, github));
  await page.goto(browserUrl);
  await page.getByRole("button", { name: "Continue as Ada Lovelace" }).click();
  await expect(
    page.getByRole("heading", { name: "Couldn't confirm Desktop sign-in" }),
  ).toBeVisible();

  const proof = { verifier: login.verifier };
  expect((await post(`${requestPath}/claim`, proof)).status).toBe(200);
  expect(await (await post(`${requestPath}/confirm`, proof)).json()).toEqual({ state: "complete" });
  await page.getByRole("button", { name: "Review sign-in" }).click();
  await expect(page.getByRole("heading", { name: "Connected to Sigo" })).toBeVisible();
  expect(approvalAttempts).toBe(1);
});
