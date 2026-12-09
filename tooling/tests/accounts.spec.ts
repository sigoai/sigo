import { expect, test } from "@playwright/test";

import { fakeGitHub } from "../../apps/server/test/fake-github.ts";
import type { TestService } from "../../apps/server/test/service.ts";
import { routeGitHub, startAccountSite, type AccountSite } from "./account-fixture.ts";

// Web account sign-in: standalone hosted Web site + local Worker (Account Service), with a fake GitHub instead of real OAuth.

let site: AccountSite | undefined;
let service: TestService | undefined;

test.afterEach(async () => {
  await site?.dispose();
  site = undefined;
  service = undefined;
});

async function start(github: ReturnType<typeof fakeGitHub>) {
  site = await startAccountSite({ github });
  service = site.service;
  return site.entry;
}

test("Web signs in with GitHub to empty My computers, stays signed in on reload, and invalidates session on sign out", async ({
  page,
}) => {
  const github = fakeGitHub();
  const entry = await start(github);
  await routeGitHub(page, github);

  await page.goto(entry);
  await expect(page.getByRole("heading", { name: "Sign in to Sigo" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Continue with Google" })).toBeVisible();
  await page.getByRole("button", { name: "Continue with GitHub" }).click();

  await expect(page.getByRole("heading", { name: "My computers" })).toBeVisible();
  await expect(page.getByRole("banner")).toContainText("Ada Lovelace");
  await expect(page.getByRole("region", { name: "Computers" })).toHaveText(
    "No computers linked to this account yet.",
  );
  // One-time token does not stay in the URL hash.
  expect(new URL(page.url()).hash).toBe("");

  await page.reload();
  await expect(page.getByRole("heading", { name: "My computers" })).toBeVisible();
  const token = await page.evaluate(
    (key) => localStorage.getItem(key),
    `sigo-account:${service!.origin.origin}`,
  );
  expect(token).toBeTruthy();

  const keys = await page.evaluate((origin) => {
    const owned = `sigo:snapshot-key-v2:${encodeURIComponent(origin)}:same-computer`;
    const sibling = `sigo:snapshot-key-v2:${encodeURIComponent("https://another-service.test")}:same-computer`;
    localStorage.setItem(owned, "A".repeat(43));
    localStorage.setItem(sibling, "B".repeat(43));
    return { owned, sibling };
  }, service!.origin.origin);
  await page.getByRole("button", { name: "Sign out" }).click();
  await expect(page.getByRole("heading", { name: "Sign in to Sigo" })).toBeVisible();
  const session = await service!.fetch("/api/auth/get-session", {
    headers: { Authorization: `Bearer ${token}` },
  });
  expect(await session.json()).toBeNull();
  const snapshots = await page.evaluate(
    ({ owned, sibling }) => ({
      owned: localStorage.getItem(owned),
      sibling: localStorage.getItem(sibling),
    }),
    keys,
  );
  expect(snapshots).toEqual({ owned: null, sibling: "B".repeat(43) });
  await page.reload();
  await expect(page.getByRole("heading", { name: "Sign in to Sigo" })).toBeVisible();
});

test("canceling GitHub authorization returns to sign-in with retry notice", async ({ page }) => {
  const github = fakeGitHub();
  const entry = await start(github);
  await routeGitHub(page, github, false);

  await page.goto(entry);
  await page.getByRole("button", { name: "Continue with GitHub" }).click();
  await expect(page.getByText("Sign-in did not complete. Please try again.")).toBeVisible();
  await expect(page.getByRole("heading", { name: "Sign in to Sigo" })).toBeVisible();
  expect(new URL(page.url()).hash).toBe("");
});
