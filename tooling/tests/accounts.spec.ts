import { expect, test } from "@playwright/test";

import { createEnvironment, link, unlink } from "../../apps/server/test/environments.ts";
import { fakeGitHub } from "../../apps/server/test/fake-github.ts";
import type { TestService } from "../../apps/server/test/service.ts";
import { routeGitHub, startAccountSite, type AccountSite } from "./account-fixture.ts";
import { sidebarOf, signOutFromSidebar } from "./web-shell-page.ts";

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

test("Web signs in with GitHub to first use, stays signed in on reload, and invalidates session on sign out", async ({
  page,
}) => {
  const github = fakeGitHub();
  const entry = await start(github);
  await routeGitHub(page, github);

  await page.goto(entry);
  await expect(page.getByRole("heading", { name: "Sign in to Sigo" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Continue with Google" })).toBeVisible();
  await page.getByRole("button", { name: "Continue with GitHub" }).click();

  await expect(page.getByRole("heading", { name: "Put your agents to work" })).toBeVisible();
  await expect(sidebarOf(page)).toContainText("Ada Lovelace");
  await expect(page.getByRole("link", { name: "Get Sigo for Mac" })).toBeVisible();
  // One-time token does not stay in the URL hash.
  expect(new URL(page.url()).hash).toBe("");

  await page.reload();
  await expect(page.getByRole("heading", { name: "Put your agents to work" })).toBeVisible();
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
  await signOutFromSidebar(page);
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

test("Web Devices removes an offline computer after confirming and refuses a stale list without removing it", async ({
  page,
}) => {
  const github = fakeGitHub();
  const entry = await start(github);
  await routeGitHub(page, github);
  await page.goto(entry);
  await page.getByRole("button", { name: "Continue with GitHub" }).click();
  await expect(page.getByRole("heading", { name: "Put your agents to work" })).toBeVisible();
  const sessionToken = await page.evaluate(
    (key) => localStorage.getItem(key) ?? "",
    `sigo-account:${service!.origin.origin}`,
  );
  const session = (await (
    await service!.fetch("/api/auth/get-session", {
      headers: { Authorization: `Bearer ${sessionToken}` },
    })
  ).json()) as { user: { id: string } };
  const owner = { accountId: session.user.id, name: "", email: "", sessionToken };
  // Linked computers that never connect to the Relay stay offline.
  const lost = createEnvironment();
  const back = createEnvironment();
  expect((await link(service!, owner, lost, "home-mini")).status).toBe(200);
  expect((await link(service!, owner, back, "studio-linux")).status).toBe(200);
  await page.reload();

  await sidebarOf(page).getByRole("link", { name: "Settings", exact: true }).click();
  const settings = page.getByRole("dialog", { name: "Settings" });
  await settings.getByRole("link", { name: "Devices" }).click();
  const computers = settings.getByRole("list", { name: "Computers" });
  const lostRow = computers.getByRole("listitem", { name: "home-mini" });
  await expect(lostRow).toContainText("Offline");
  await lostRow.getByRole("button", { name: "home-mini" }).click();
  await settings.getByRole("button", { name: "Remove…" }).click();
  const dialog = page.getByRole("alertdialog", { name: "Remove home-mini?" });
  await expect(dialog).toContainText("frees a slot");
  await dialog.getByRole("button", { name: "Remove computer" }).click();
  await expect(dialog).toHaveCount(0);
  await expect(lostRow).toHaveCount(0);
  await expect(page.getByText("1 of 3")).toBeVisible();

  // The computer links again after the list loaded: its old generation must not remove it.
  await computers
    .getByRole("listitem", { name: "studio-linux" })
    .getByRole("button", { name: "studio-linux" })
    .click();
  await settings.getByRole("button", { name: "Remove…" }).click();
  expect((await unlink(service!, owner, back.id)).status).toBe(204);
  expect((await link(service!, owner, back, "studio-linux")).status).toBe(200);
  const stale = page.getByRole("alertdialog", { name: "Remove studio-linux?" });
  await stale.getByRole("button", { name: "Remove computer" }).click();
  await expect(stale.getByRole("alert")).toContainText(
    "studio-linux came back online just now, so it was not removed.",
  );
  await stale.getByRole("button", { name: "Cancel" }).click();
  await settings.getByRole("button", { name: "Back to Devices" }).click();
  await expect(computers.getByRole("listitem", { name: "studio-linux" })).toBeVisible();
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
