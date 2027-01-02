import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";

import { expect, test, type Page } from "@playwright/test";

import { DESKTOP_SIGN_IN_REQUESTS_PATH } from "#test-fixtures/accounts-contract";

import { createTestAccount } from "../../apps/server/test/accounts.ts";
import { createDesktopPkce } from "../../apps/server/test/desktop.ts";
import { DEFAULT_GITHUB_USER, fakeGitHub } from "../../apps/server/test/fake-github.ts";
import { routeGitHub, startAccountSite, type AccountSite } from "./account-fixture.ts";
import { cleanUp, startCore } from "./core-fixture.ts";
import { runSigo } from "./host-daemon-fixture.ts";
import { startLinkedEnvironment, type LinkedEnvironment } from "./linked-environment.ts";
import { openSettings, sidebarOf, signOutFromSidebar } from "./web-shell-page.ts";
import { space, writeSpaces } from "./web-spaces.ts";

// Signing out ends this browser's trust (ADR-0098, SIGO-1272): each reachable computer drops the
// device, the browser deletes its keys, and an unreachable computer is named instead of blocking.
// An expired session is not a sign-out and keeps the key.

let root: string;
let core: Awaited<ReturnType<typeof startCore>> | undefined;
let site: AccountSite | undefined;
let linked: LinkedEnvironment | undefined;

test.beforeEach(async ({ browser, page }) => {
  test.setTimeout(120_000);
  root = mkdtempSync("/tmp/hb-sign-out-");
  core = await startCore(join(root, "core"), "sign-out-probe");
  await writeSpaces(core.socketPath, [space("private-space", "t7")]);
  const github = fakeGitHub();
  site = await startAccountSite({ persistRoot: join(root, "service"), github, email: "recording" });
  const owner = await createTestAccount(await site.service.d1(), {
    name: "ada",
    email: DEFAULT_GITHUB_USER.email,
    github: DEFAULT_GITHUB_USER,
  });
  linked = await startLinkedEnvironment({
    browser,
    root,
    coreSocket: core.socketPath,
    account: { site, owner },
    newDevices: "trust",
  });
  await routeGitHub(page, github);
});

test.afterEach(async () => {
  await cleanUp(
    () => linked?.dispose(),
    () => site?.dispose(),
    () => core?.stop(),
  );
  linked = undefined;
  site = undefined;
  core = undefined;
  rmSync(root, { recursive: true, force: true });
});

function trustedDevices(): string[] {
  const listed = runSigo(linked!.env, "device", "list", "--json");
  expect(listed.code, listed.output).toBe(0);
  const { devices } = JSON.parse(listed.output.trim()) as { devices: { id: string }[] };
  return devices.map(({ id }) => id);
}

/** Scopes of the device keys this browser holds. */
async function deviceKeyScopes(page: Page): Promise<string[]> {
  return page.evaluate(
    () =>
      new Promise<string[]>((resolve, reject) => {
        const request = indexedDB.open("sigo-device", 1);
        request.addEventListener("upgradeneeded", () => request.result.createObjectStore("keys"));
        request.addEventListener("error", () => reject(request.error));
        request.addEventListener("success", () => {
          const keys = request.result.transaction("keys").objectStore("keys").getAllKeys();
          keys.addEventListener("error", () => reject(keys.error));
          keys.addEventListener("success", () => {
            request.result.close();
            resolve(keys.result.map(String));
          });
        });
      }),
  );
}

const connected = (page: Page) =>
  page.locator('[data-slot="computer-surface"][data-connected="true"]');

function countGrants(page: Page): () => number {
  let grants = 0;
  page.on("request", (request) => {
    if (request.method() === "POST" && new URL(request.url()).pathname.endsWith("/grant")) grants++;
  });
  return () => grants;
}

/** Signs in through the page, as a user does, and waits for the computer to connect. */
async function openComputer(page: Page): Promise<void> {
  await page.goto(linked!.remoteHref);
  await page.getByRole("button", { name: "Continue with GitHub" }).click();
  await expect(connected(page)).toBeVisible({ timeout: 20_000 });
}

for (const phase of ["notify", "session", "keys", "close"] as const) {
  test(`sign-out survives interruption during ${phase} without showing the workbench`, async ({
    page,
    context,
  }) => {
    await openComputer(page);
    const origin = linked!.site.service.origin.origin;
    const tokenKey = `sigo-account:${origin}`;
    const other = phase === "notify" ? await context.newPage() : undefined;
    if (other) {
      await other.goto(linked!.site.entry);
      await expect(
        sidebarOf(other).getByRole("button", { name: "Agents", exact: true }),
      ).toBeVisible();
    }

    await page.getByRole("link", { name: "private-space" }).click();
    await expect(page.getByRole("tab", { name: "Shell" })).toBeVisible({ timeout: 20_000 });
    // Hold the first operation of the selected phase until this document is gone.
    if (phase === "keys") {
      await page.evaluate((key) => {
        const open = indexedDB.open.bind(indexedDB);
        indexedDB.open = (name, version) => {
          if (name === "sigo-device" && !localStorage.getItem(key)) {
            document.body.dataset.deletingKeys = "true";
            const request = open(name, version);
            Object.defineProperty(request, "onsuccess", { set() {} });
            return request;
          }
          return open(name, version);
        };
      }, tokenKey);
    } else {
      const path = phase === "session" ? "/api/auth/sign-out" : "/v1/account/environments";
      // Either tab may acquire the sign-out lock. Hold its request until the initiating tab leaves.
      await context.route(
        `**${path}`,
        async (route) => {
          await page.evaluate(() => {
            document.body.dataset.paused = "true";
          });
          await page.waitForEvent("framenavigated").catch(() => undefined);
          await route.continue().catch(() => undefined);
        },
        { times: 1 },
      );
    }
    await signOutFromSidebar(page);
    await expect(page.getByRole("status").filter({ hasText: "Signing out" })).toBeVisible();
    await expect(sidebarOf(page)).toHaveCount(0);
    await expect(connected(page)).toHaveCount(0);
    await expect(page.getByRole("tab", { name: "Shell" })).toHaveCount(0);
    await expect(
      page.locator(phase === "keys" ? "body[data-deleting-keys]" : "body[data-paused]"),
    ).toHaveCount(1);
    if (other) {
      await expect(sidebarOf(other)).toHaveCount(0);
      await expect(other.getByRole("button", { name: "Agents", exact: true })).toHaveCount(0);
      await expect(other.getByText("Signing out...")).toBeVisible();
    }
    if (phase === "close") {
      await page.close();
      page = await context.newPage();
    }
    await page.addInitScript(() => {
      const observer = new MutationObserver(() => {
        if (document.querySelector('[data-slot="computer-surface"], [data-slot="space-row"]')) {
          document.documentElement.dataset.exposedAccount = "true";
        }
      });
      observer.observe(document, { childList: true, subtree: true });
    });
    if (phase === "close") await page.goto(linked!.remoteHref);
    else await page.reload();
    await expect(page.getByRole("heading", { name: "Sign in to Sigo" })).toBeVisible({
      timeout: 20_000,
    });
    if (other) await expect(other.getByRole("heading", { name: "Sign in to Sigo" })).toBeVisible();
    await expect(page.locator("html[data-exposed-account]")).toHaveCount(0);
    expect(await page.evaluate((key) => localStorage.getItem(key), tokenKey)).toBeNull();
    expect(await deviceKeyScopes(page)).toEqual([]);
    expect(trustedDevices()).toEqual([]);
  });
}

test("signing out from Settings revokes this browser and deletes its key; signing in again enrolls a new device", async ({
  page,
}) => {
  const grants = countGrants(page);
  await openComputer(page);
  const before = trustedDevices();
  expect(before).toHaveLength(1);
  expect(await deviceKeyScopes(page)).toHaveLength(1);

  await openSettings(page);
  await page.locator('[data-slot="settings-account-card"]').click();
  await page.getByRole("button", { name: "Sign out", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Sign in to Sigo" })).toBeVisible({
    timeout: 20_000,
  });
  await expect(page.getByText("stays in the device list")).toHaveCount(0);
  expect(trustedDevices()).toEqual([]);
  expect(await deviceKeyScopes(page)).toEqual([]);

  await openComputer(page);
  expect(grants()).toBe(2);
  const after = trustedDevices();
  expect(after).toHaveLength(1);
  expect(after).not.toEqual(before);
});

test("signing out from the account page finishes while a computer is offline and names it", async ({
  page,
}) => {
  await openComputer(page);
  const before = trustedDevices();
  const site = linked!.site;
  const { environments } = (await (
    await site.service.fetch("/v1/account/environments", {
      headers: { Authorization: `Bearer ${linked!.owner.sessionToken}` },
    })
  ).json()) as { environments: { name: string }[] };
  await linked!.hostDaemon.stop();

  await page.goto(site.entry);
  await signOutFromSidebar(page);
  await expect(page.getByRole("heading", { name: "Sign in to Sigo" })).toBeVisible({
    timeout: 20_000,
  });
  await expect(
    page
      .getByRole("status")
      .filter({ hasText: `can no longer connect to ${environments[0]!.name}` }),
  ).toBeVisible();
  expect(await deviceKeyScopes(page)).toEqual([]);
  // The computer was not told, so the row stays there for the user to remove.
  expect(trustedDevices()).toEqual(before);
});

test("an expired session keeps the key, so signing in again needs no new approval", async ({
  page,
}) => {
  const grants = countGrants(page);
  await openComputer(page);
  const before = trustedDevices();
  const scopes = await deviceKeyScopes(page);
  const service = linked!.site.service;
  const token = await page.evaluate(
    (key) => localStorage.getItem(key),
    `sigo-account:${service.origin.origin}`,
  );
  const ended = await service.fetch("/api/auth/sign-out", {
    method: "POST",
    headers: { Authorization: `Bearer ${token}` },
  });
  expect(ended.status).toBe(200);
  await page.reload();
  await expect(page.getByRole("heading", { name: "Sign in to Sigo" })).toBeVisible({
    timeout: 20_000,
  });
  expect(await deviceKeyScopes(page)).toEqual(scopes);

  await openComputer(page);
  expect(grants()).toBe(1);
  expect(trustedDevices()).toEqual(before);
});

test("switching accounts, from Desktop sign-in, a Workspace without access or an invitation, ends trust as signing out does", async ({
  page,
}) => {
  const { service, entry } = site!;
  const other = await createTestAccount(await service.d1(), {
    name: "Leen",
    email: "leen@example.com",
  });
  const post = async (path: string, body: unknown): Promise<unknown> => {
    const response = await service.fetch(path, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${other.sessionToken}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify(body),
    });
    expect(response.ok).toBe(true);
    return response.json();
  };
  const workspace = (await post("/v1/workspaces", {
    name: "Payments",
    key: "PAY",
    address: "payments",
    color: "tile-1",
  })) as { id: string };
  await post(`/v1/workspaces/${workspace.id}/invitations`, {
    emails: ["mei@example.com"],
    role: "member",
  });
  const invitation = (await service.sentEmails())[0]?.links[0] ?? "";
  expect(invitation).toContain("/join/");
  const noAccess = new URL(entry);
  noAccess.searchParams.set("workspaces", workspace.id);
  noAccess.searchParams.set("task", "PAY-1");

  const desktopRequest = async (): Promise<string> => {
    const created = await service.fetch(DESKTOP_SIGN_IN_REQUESTS_PATH, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        version: 1,
        challenge: createDesktopPkce().challenge,
        computer: "Studio",
      }),
    });
    expect(created.status).toBe(201);
    return ((await created.json()) as { browserUrl: string }).browserUrl;
  };

  for (const { href, button, after } of [
    {
      href: await desktopRequest(),
      button: "Use another account",
      after: "Sign in to Sigo Desktop on Studio",
    },
    { href: noAccess.href, button: "Switch account", after: "Sign in to Sigo" },
    { href: invitation, button: "Use another account", after: "Sign in to join" },
  ]) {
    await openComputer(page);
    expect(trustedDevices()).toHaveLength(1);
    await page.goto(href);
    await page.getByRole("button", { name: button }).click();
    await expect(page.getByRole("heading", { name: after })).toBeVisible({ timeout: 20_000 });
    await expect(page.getByRole("button", { name: button })).toHaveCount(0, { timeout: 20_000 });
    expect(trustedDevices()).toEqual([]);
    expect(await deviceKeyScopes(page)).toEqual([]);
  }
});
