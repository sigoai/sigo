import { expect, test } from "@playwright/test";

import { createEnvironment, link, unlink } from "../../apps/server/test/environments.ts";
import { fakeGitHub } from "../../apps/server/test/fake-github.ts";
import type { TestService } from "../../apps/server/test/service.ts";
import { routeGitHub, startAccountSite, type AccountSite } from "./account-fixture.ts";
import { axeViolations } from "./axe-check.ts";
import { recordDesignShot } from "./design-shot.ts";
import {
  myComputers,
  navigationOf,
  noBotToOpen,
  openMyComputers,
  openPlace,
  sidebarOf,
  signOutFromSidebar,
} from "./web-shell-page.ts";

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

test("Web signs in with GitHub to Bots without a computer, stays signed in on reload, and invalidates session on sign out", async ({
  page,
}) => {
  const github = fakeGitHub();
  const entry = await start(github);
  await routeGitHub(page, github);

  await page.goto(entry);
  await expect(page.getByRole("heading", { name: "Sign in to Sigo" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Continue with Google" })).toBeVisible();
  await page.getByRole("button", { name: "Continue with GitHub" }).click();

  await expect(noBotToOpen(page)).toContainText("Your Bots work on your computer");
  await expect(noBotToOpen(page)).toContainText("sign in there as Ada Lovelace");
  await expect(page.getByRole("link", { name: "Download for Mac" })).toBeVisible();
  await expect(sidebarOf(page)).toContainText("They work while you are away.");
  await expect(
    navigationOf(page).getByRole("button", { name: "Account: Ada Lovelace" }),
  ).toBeVisible();
  for (const theme of ["light", "dark"] as const) {
    await page.emulateMedia({ colorScheme: theme });
    expect(await axeViolations(page, '[data-slot="bots-home"]')).toEqual([]);
    await recordDesignShot(page, {
      board: "DeskNavigation",
      state: { place: "bots", state: "noComputer" },
      theme,
    });
  }
  await openPlace(page, "Terminals");
  await expect(myComputers(page)).toBeVisible();
  await expect(page.getByRole("region", { name: "Computers" })).toHaveText(
    "No computers linked to this account yet.",
  );
  // One-time token does not stay in the URL hash.
  expect(new URL(page.url()).hash).toBe("");

  await page.reload();
  await expect(myComputers(page)).toBeVisible();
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

test("Web My computers removes an offline computer after confirming and refuses a stale list without removing it", async ({
  page,
}) => {
  const github = fakeGitHub();
  const entry = await start(github);
  await routeGitHub(page, github);
  await page.goto(entry);
  await page.getByRole("button", { name: "Continue with GitHub" }).click();
  await expect(noBotToOpen(page)).toContainText("It shows up here by itself.");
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
  // The page says so, and nobody loads it again.
  await expect(page.getByRole("link", { name: "Open home-mini" })).toBeVisible({ timeout: 15_000 });
  expect((await link(service!, owner, back, "studio-linux")).status).toBe(200);
  await openMyComputers(page);

  const computers = page.getByRole("list", { name: "Computers" });
  const lostRow = computers.getByRole("listitem", { name: "home-mini" });
  await expect(lostRow).toContainText("Offline");
  await lostRow.getByRole("button", { name: "Remove home-mini" }).click();
  const dialog = page.getByRole("alertdialog", { name: "Remove home-mini?" });
  await expect(dialog).toContainText("frees a slot");
  await dialog.getByRole("button", { name: "Remove computer" }).click();
  await expect(dialog).toHaveCount(0);
  await expect(lostRow).toHaveCount(0);
  await expect(page.getByText("1 / 3 computers")).toBeVisible();

  // The computer links again after the list loaded: its old generation must not remove it.
  await computers
    .getByRole("listitem", { name: "studio-linux" })
    .getByRole("button", { name: "Remove studio-linux" })
    .click();
  expect((await unlink(service!, owner, back.id)).status).toBe(204);
  expect((await link(service!, owner, back, "studio-linux")).status).toBe(200);
  const stale = page.getByRole("alertdialog", { name: "Remove studio-linux?" });
  await stale.getByRole("button", { name: "Remove computer" }).click();
  await expect(stale.getByRole("alert")).toContainText(
    "studio-linux came back online just now, so it was not removed.",
  );
  await stale.getByRole("button", { name: "Cancel" }).click();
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
