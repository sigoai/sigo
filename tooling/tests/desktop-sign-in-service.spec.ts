import { expect, test } from "@playwright/test";
import { z } from "zod";

import {
  DESKTOP_SIGN_IN_PATH,
  DESKTOP_SIGN_IN_REQUESTS_PATH,
} from "#test-fixtures/accounts-contract";

import { createDesktopPkce } from "../../apps/server/test/desktop.ts";
import { fakeGitHub } from "../../apps/server/test/fake-github.ts";
import { routeGitHub, startLocalSelfHost } from "./account-fixture.ts";
import { startAccountWebHost } from "./account-web-host.ts";
import { noBotToOpen } from "./web-shell-page.ts";

test.describe.configure({ timeout: 90_000 });
test.use({ deviceScaleFactor: 2, viewport: { width: 1440, height: 900 } });

test("Service-only browser approval waits for Desktop confirmation", async ({ page }, testInfo) => {
  await page.emulateMedia({ colorScheme: "dark" });
  const github = fakeGitHub();
  const service = await startLocalSelfHost({ github });
  try {
    const login = createDesktopPkce();
    const post = (suffix: string, body: object) =>
      fetch(new URL(DESKTOP_SIGN_IN_REQUESTS_PATH + suffix, service.origin), {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
    const created = await post("", { version: 1, challenge: login.challenge, computer: "Studio" });
    expect(created.status).toBe(201);
    const { requestId, browserUrl } = z
      .object({ requestId: z.string(), browserUrl: z.url() })
      .parse(await created.json());
    expect(new URL(browserUrl).origin).toBe(service.origin.origin);
    const proof = { verifier: login.verifier };

    await routeGitHub(page, github);
    await page.goto(browserUrl);
    await expect(
      page.getByRole("heading", { name: "Sign in to Sigo Desktop on Studio" }),
    ).toBeVisible();
    await expect(page.getByRole("link", { name: "Continue with Google" })).toHaveCount(0);
    await page.getByRole("link", { name: "Continue with GitHub" }).click();
    await expect(page.getByRole("button", { name: "Continue as Ada Lovelace" })).toBeVisible();
    await expect(page.getByText("ada@example.test")).toBeVisible();
    await page.screenshot({ path: testInfo.outputPath("account-approval.dark.png") });
    expect(await (await post(`/${requestId}/claim`, proof)).json()).toEqual({ state: "waiting" });

    const crossOrigin = await page.request.post(browserUrl, {
      headers: { Origin: "https://unrelated.example" },
      form: { accountId: await page.locator('input[name="accountId"]').inputValue() },
    });
    expect(crossOrigin.status()).toBe(403);
    await page.getByRole("link", { name: "Use another account" }).click();
    await page.getByRole("link", { name: "Continue with GitHub" }).click();
    await page.getByRole("button", { name: "Continue as Ada Lovelace" }).click();
    await expect(page.getByRole("heading", { name: "Finishing Desktop sign-in" })).toBeVisible();
    await page.reload();
    await expect(page.getByRole("heading", { name: "Finishing Desktop sign-in" })).toBeVisible();

    const claimed = await post(`/${requestId}/claim`, proof);
    expect(claimed.status).toBe(200);
    expect(await claimed.json()).toMatchObject({ state: "claimed" });
    await expect(page.getByRole("heading", { name: "Connected to Sigo" })).toHaveCount(0);
    expect(await (await post(`/${requestId}/confirm`, proof)).json()).toEqual({
      state: "complete",
    });
    await expect(page.getByRole("heading", { name: "Connected to Sigo" })).toBeVisible();
    expect(page.url()).toBe(browserUrl);
    await page.screenshot({ path: testInfo.outputPath("complete.dark.png") });
  } finally {
    await service.dispose();
  }
});

for (const webOrigin of [undefined, "https://web.example.test"]) {
  test(`older Desktop clients get upgrade guidance with ${webOrigin ? "separate Web" : "Service only"}`, async ({
    page,
  }) => {
    const service = await startLocalSelfHost({
      ...(webOrigin && { webOrigin }),
      github: fakeGitHub(),
    });
    try {
      const login = createDesktopPkce();
      const entry = new URL(DESKTOP_SIGN_IN_PATH, service.origin);
      entry.search = new URLSearchParams({
        state: "retired-desktop-state",
        code_challenge: login.challenge,
      }).toString();
      for (const suffix of ["", "/github"]) {
        const legacy = new URL(entry);
        legacy.pathname += suffix;
        expect((await page.goto(legacy.href))?.status()).toBe(426);
        await expect(page.getByRole("heading", { name: "Update Sigo Desktop" })).toBeVisible();
        await expect(page.getByRole("link", { name: "Download Sigo Desktop" })).toHaveAttribute(
          "href",
          "https://github.com/sigoai/sigo/releases/latest",
        );
        expect(new URL(page.url()).origin).toBe(service.origin.origin);
      }
      const upgraded = await fetch(new URL(DESKTOP_SIGN_IN_REQUESTS_PATH, service.origin), {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ version: 1, challenge: login.challenge }),
      });
      expect(upgraded.status).toBe(201);
    } finally {
      await service.dispose();
    }
  });
}

test("a combined Service with separate Web creates independent browser and Desktop sessions", async ({
  page,
}) => {
  const webHost = startAccountWebHost();
  try {
    const github = fakeGitHub();
    const webOrigin = await webHost.ready;
    const service = await startLocalSelfHost({ github, webOrigin });
    try {
      const login = createDesktopPkce();
      const post = (suffix: string, body: object) =>
        fetch(new URL(DESKTOP_SIGN_IN_REQUESTS_PATH + suffix, service.origin), {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(body),
        });
      const created = await post("", { version: 1, challenge: login.challenge });
      expect(created.status).toBe(201);
      const { requestId, browserUrl } = z
        .object({ requestId: z.string(), browserUrl: z.url() })
        .parse(await created.json());
      const proof = { verifier: login.verifier };

      await routeGitHub(page, github);
      await page.goto(browserUrl);
      await page.getByRole("button", { name: "Continue with GitHub" }).click();
      await page.getByRole("button", { name: "Continue as Ada Lovelace" }).click();
      await expect(page.getByRole("heading", { name: "Finishing Desktop sign-in" })).toBeVisible();
      const claimed = await post(`/${requestId}/claim`, proof);
      expect(claimed.status).toBe(200);
      const { bearer } = z.object({ bearer: z.string() }).parse(await claimed.json());
      await expect(page.getByRole("heading", { name: "Connected to Sigo" })).toHaveCount(0);
      expect(await (await post(`/${requestId}/confirm`, proof)).json()).toEqual({
        state: "complete",
      });
      await expect(page.getByRole("heading", { name: "Connected to Sigo" })).toBeVisible();

      const web = new URL("/", webOrigin);
      web.searchParams.set("service", service.origin.origin);
      await page.goto(web.href);
      await expect(noBotToOpen(page)).toBeVisible();
      const webSession = await page.evaluate(
        (key) => localStorage.getItem(key),
        `sigo-account:${service.origin.origin}`,
      );
      expect(Boolean(webSession)).toBe(true);
      expect(webSession === bearer).toBe(false);
    } finally {
      await service.dispose();
    }
  } finally {
    await webHost.dispose();
  }
});
