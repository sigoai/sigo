import { expect, test } from "@playwright/test";

import { createTestAccount } from "../../apps/server/test/accounts.ts";
import { fakeGitHub } from "../../apps/server/test/fake-github.ts";
import { routeGitHub, signInAs, startAccountSite, type AccountSite } from "./account-fixture.ts";
import { signOutFromSidebar } from "./web-shell-page.ts";

// Path routing for account flows (ADR-0011): auth guard redirects to sign-in and returns, `service` persists across in-app links,
// and an invalid `service` shows an error instead of a blank screen. Test builds inject no official service, so the local Worker acts as self-hosted.

let site: AccountSite | undefined;

test.afterEach(async () => {
  await site?.dispose();
  site = undefined;
});

/** Verification page URL in the shape issued by the Service (`/device?service=...&user_code=...`). Missing code makes it report expired. */
function deviceUrl(started: AccountSite, userCode: string) {
  const url = new URL("/device", started.webOrigin);
  url.searchParams.set("service", started.service.origin.origin);
  url.searchParams.set("user_code", userCode);
  return url;
}

test("unauthenticated access to a protected URL redirects to sign-in and returns", async ({
  page,
}) => {
  const github = fakeGitHub();
  site = await startAccountSite({ github });
  await routeGitHub(page, github);
  const target = deviceUrl(site, "ABCD2345");

  await page.goto(target.href);
  await expect(page.getByRole("heading", { name: "Sign in to Sigo" })).toBeVisible();
  const login = new URL(page.url());
  expect(login.pathname).toBe("/login");
  expect(login.searchParams.get("service")).toBe(site.service.origin.origin);
  expect(login.searchParams.get("redirect")).toBe(target.pathname + target.search);

  await page.getByRole("button", { name: "Continue with GitHub" }).click();
  await expect(page.getByRole("heading", { name: "Device code expired" })).toBeVisible();
  const back = new URL(page.url());
  expect(back.pathname + back.search).toBe(target.pathname + target.search);
  expect(back.hash).toBe("");
});

test("the Web build serves app associations as JSON without a redirect or SPA fallback", async () => {
  site = await startAccountSite();
  const origin = site.webOrigin;
  const read = async (name: string) => {
    const response = await fetch(new URL(`/.well-known/${name}`, origin), { redirect: "manual" });
    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toMatch(/^application\/json\b/);
    return response.json();
  };
  expect(await read("apple-app-site-association")).toMatchObject({
    applinks: {
      details: [
        {
          appIDs: ["724DYNL74A.sh.sigo.app"],
          components: [
            {
              "/": "/computers/*/bots/*",
              "?": { decision: "?*" },
            },
          ],
        },
      ],
    },
  });
  const android = await read("assetlinks.json");
  expect(Array.isArray(android)).toBe(true);
  if (android.length) {
    expect(android).toMatchObject([
      {
        relation: ["delegate_permission/common.handle_all_urls"],
        target: {
          namespace: "android_app",
          package_name: "sh.sigo.app",
          sha256_cert_fingerprints: [expect.stringMatching(/^(?:[0-9A-F]{2}:){31}[0-9A-F]{2}$/)],
        },
      },
    ]);
  }
});

test("sign-in preserves the exact decision link", async ({ page }) => {
  const github = fakeGitHub();
  site = await startAccountSite({ github });
  await routeGitHub(page, github);
  const target = new URL(
    "/computers/01234567-89ab-cdef-0123-456789abcdef/bots/iris",
    site.webOrigin,
  );
  target.searchParams.set("service", site.service.origin.origin);
  target.searchParams.set("decision", "task:t1:request:Q +&#/雪");
  await page.goto(target.href);
  await page.getByRole("button", { name: "Continue with GitHub" }).click();
  await expect(page).toHaveURL(target.href);
});

test("in-app links preserve the self-hosted service query param", async ({ page }) => {
  site = await startAccountSite();
  const account = await createTestAccount(await site.service.d1());
  await signInAs(page, site.service, account.sessionToken);
  const service = site.service.origin.origin;

  await page.goto(deviceUrl(site, "ABCD2345").href);
  await expect(page.getByRole("heading", { name: "Device code expired" })).toBeVisible();
  await page.getByRole("link", { name: "Open Devices" }).click();
  await expect(page.getByRole("heading", { name: "Devices" })).toBeVisible();
  let url = new URL(page.url());
  expect(url.pathname).toBe("/");
  expect(url.searchParams.get("service")).toBe(service);

  await page.getByRole("button", { name: "Close Settings" }).click();
  await signOutFromSidebar(page);
  await expect(page.getByRole("heading", { name: "Sign in to Sigo" })).toBeVisible();
  url = new URL(page.url());
  expect(url.pathname).toBe("/login");
  expect(url.searchParams.get("service")).toBe(service);
  // Service is unchanged: sign-in footer still shows this self-hosted server.
  await expect(page.getByRole("contentinfo")).toContainText(`Server · ${site.service.origin.host}`);
});

test("invalid service URLs show an explicit message instead of a blank screen", async ({
  page,
}) => {
  site = await startAccountSite();
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));

  for (const path of [
    "/?service=not-a-url",
    "/login?service=ftp%3A%2F%2Frelay.example.com",
    "/device?service=https%3A%2F%2Frelay.example.com%2Fsigo&user_code=ABCD2345",
  ]) {
    await page.goto(new URL(path, site.webOrigin).href);
    await expect(page.getByRole("heading", { name: "Open Sigo" })).toBeVisible();
    await expect(page.getByRole("main")).toContainText("missing a valid service parameter");
  }
  expect(errors).toEqual([]);
});
