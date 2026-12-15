import { mkdtempSync, rmSync } from "node:fs";
import { hostname } from "node:os";
import { join } from "node:path";

import { expect, test, type ElectronApplication } from "@playwright/test";

import { fakeGitHub } from "../../apps/server/test/fake-github.ts";
import { routeGitHub, startAccountSite, type AccountSite } from "./account-fixture.ts";
import { launchDesktop, signInDesktop } from "./desktop-fixture.ts";
import { runLogin } from "./host-daemon-fixture.ts";

// SIGO-66: Link this computer to an account with `sigo computer link` first, then launch desktop. Desktop has no account session, so "Account and devices" shows
// "Linked to account; desktop signed out" with a sign-in button; managed Host daemon still connects to the relay via the environment link. Signing into the same account on desktop
// reuses the existing EnvironmentLink: the server still has only one link and quota count stays unchanged.

let site: AccountSite | undefined;
let root: string | undefined;
let app: ElectronApplication | undefined;
let login: ReturnType<typeof runLogin> | undefined;

test.afterEach(async () => {
  login?.stop();
  await app?.close();
  await site?.dispose();
  if (root) rmSync(root, { recursive: true, force: true });
  login = undefined;
  app = undefined;
  site = undefined;
  root = undefined;
});

async function environmentLinks(site: AccountSite) {
  const { results } = await (
    await site.service.d1()
  )
    .prepare("SELECT environment_id, account_id FROM environment_links")
    .all<{ environment_id: string; account_id: string }>();
  return results;
}

test("computer linked via sigo computer link shows signed-out notice on desktop and keeps a single link after signing in @desktop", async ({
  page,
}) => {
  test.skip(process.env.SIGO_TEST_DESKTOP !== "1", "Requires a graphical session for Electron.");
  test.setTimeout(120_000);
  root = mkdtempSync("/tmp/hbdl-");
  const github = fakeGitHub();
  site = await startAccountSite({ github });
  const { service } = site;

  // Link via CLI and approve device code in Web.
  await routeGitHub(page, github);
  login = runLogin({
    ...process.env,
    HOME: root,
    SIGO_STATE_DIR: join(root, "state"),
    SIGO_SERVICE_ORIGIN: service.origin.origin,
  });
  await page.goto((await login.verification).href);
  await page.getByRole("button", { name: "Continue with GitHub" }).click();
  await page.getByRole("button", { name: "Confirm sign-in" }).click();
  const result = await login.exit;
  expect(result.code, result.output).toBe(0);
  const linked = await environmentLinks(site);
  expect(linked).toHaveLength(1);

  // Launch desktop with same state dir and open Account and devices.
  app = await launchDesktop(root, service.origin);
  const window = await app.firstWindow({ timeout: 10_000 });
  await window.goto(new URL("/?settings=account", window.url()).href);
  const account = window.getByRole("region", { name: "Account" });
  const linkedNotice =
    "Already linked to Ada Lovelace with sigo computer link. Sign in to manage it here.";
  await expect(window.getByRole("heading", { name: "Not Signed In" })).toBeVisible();
  await expect(account).toContainText(linkedNotice);
  await expect(account.getByRole("button", { name: "Sign in" })).toBeVisible();
  await expect(account.getByRole("button", { name: /GitHub/i })).toHaveCount(0);
  await expect(
    window.getByRole("region", { name: "Devices that can access this computer" }),
  ).toHaveCount(0);

  // Host daemon still connects to relay while desktop is signed out.
  await page.getByRole("link", { name: "View my computers" }).click();
  const computers = page.getByRole("list", { name: "Computers" });
  await expect(computers.getByRole("listitem")).toHaveCount(1);
  await expect(computers.getByRole("listitem")).toContainText(hostname());
  await expect(computers.getByRole("listitem")).toContainText(/Online · \d+ ms/, {
    timeout: 20_000,
  });
  await expect(page.getByText("1 / 3 computers")).toBeVisible();

  // Signing in on desktop reuses the existing link without duplicating quota usage.
  await signInDesktop(app, window, service, github);
  await expect(account).toContainText("Ada Lovelace");
  await expect(account).not.toContainText(linkedNotice);
  await expect(account.getByRole("alert")).toHaveCount(0);
  const myComputers = window.getByRole("region", { name: "My computers" });
  const mine = myComputers.getByRole("list").filter({ hasText: "This computer" });
  await expect(mine.getByRole("listitem")).toHaveCount(1);
  await expect(myComputers.getByText(/^1 of 3\b/)).toBeVisible();
  expect(await environmentLinks(site)).toEqual(linked);
  await page.reload();
  await expect(computers.getByRole("listitem")).toHaveCount(1);
  await expect(page.getByText("1 / 3 computers")).toBeVisible();
});
