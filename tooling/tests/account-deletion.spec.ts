import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";

import { expect, test } from "@playwright/test";

import { createTestAccount } from "../../apps/server/test/accounts.ts";
import { addWorkspaceMember } from "../../apps/server/test/workspaces.ts";
import { signInAs, startAccountSite, type AccountSite } from "./account-fixture.ts";
import { readProbe, startCore } from "./core-fixture.ts";
import { createDevice, environmentRequest, proveGrant } from "./environment-client.ts";
import {
  runHostDaemon,
  runDevices,
  runLogin,
  runStatus,
  trustNewDevices,
} from "./host-daemon-fixture.ts";
import { shapeSecureInboxRelay, useRelayProxy } from "./secure-inbox-relay-proxy.ts";
import { computersEntry, openMyComputers } from "./web-shell-page.ts";

// Account deletion: deleting an account in Web unlinks all EnvironmentLinks in the cloud; local `sigo status`
// shows "Account unlinked", and the Environment retains its TrustedDevices.
// Service is a local Worker (Miniflare + applied migrations) with accounts seeded directly; Host daemon and CLI are real processes.

let site: AccountSite | undefined;
let root: string | undefined;
let relay: Awaited<ReturnType<typeof shapeSecureInboxRelay>> | undefined;
let core: Awaited<ReturnType<typeof startCore>> | undefined;
let hostDaemon: ReturnType<typeof runHostDaemon> | undefined;
let login: ReturnType<typeof runLogin> | undefined;

test.afterEach(async () => {
  login?.stop();
  await relay?.close();
  relay = undefined;
  await hostDaemon?.stop();
  await core?.stop();
  await site?.dispose();
  if (root) rmSync(root, { recursive: true, force: true });
  site = undefined;
  root = undefined;
  core = undefined;
  hostDaemon = undefined;
  login = undefined;
});

test.setTimeout(60_000);

test("deleting account in Web unlinks environment while keeping trusted devices local", async ({
  page,
}) => {
  site = await startAccountSite();
  const account = await createTestAccount(await site.service.d1(), { name: "Ada Lovelace" });
  root = mkdtempSync("/tmp/hb-delete-");
  core = await startCore(join(root, "core"), "account-deletion-probe");
  const env: NodeJS.ProcessEnv = {
    PATH: process.env.PATH,
    HOME: root,
    HC_SOCKET: core.socketPath,
    SIGO_PORT: "0",
    SIGO_STATE_DIR: join(root, "state"),
    SIGO_SERVICE_ORIGIN: site.service.origin.origin,
  };

  expect(runStatus(env)).toEqual({
    code: 0,
    output: expect.stringContaining("This computer is not linked to an account"),
  });

  // `sigo login` links the environment to the account.
  await signInAs(page, site.service, account.sessionToken);
  login = runLogin(env);
  await page.goto((await login.verification).href);
  await page.getByRole("button", { name: "Confirm sign-in" }).click();
  expect((await login.exit).code).toBe(0);
  expect(runStatus(env)).toEqual({
    code: 0,
    output: expect.stringContaining("This computer is linked to an account"),
  });

  // A device joins via account grant and becomes a local TrustedDevice on the environment.
  trustNewDevices(env);
  hostDaemon = runHostDaemon(env);
  await hostDaemon.origin;
  const listed = async () => {
    const response = await site!.service.fetch("/v1/account/environments", {
      headers: { Authorization: `Bearer ${account.sessionToken}` },
    });
    return (
      (await response.json()) as {
        environments: { id: string; publicKey: string; online: boolean }[];
      }
    ).environments[0];
  };
  await expect.poll(async () => (await listed())?.online, { timeout: 20_000 }).toBe(true);
  const environment = await listed();
  if (!environment) throw new Error("Missing environment.");
  const tokenResponse = await site.service.fetch("/api/auth/token", {
    headers: { Authorization: `Bearer ${account.sessionToken}` },
  });
  const target = {
    relay: site.service.relayOrigin,
    webOrigin: site.service.webOrigin,
    environmentId: environment.id,
    pin: environment.publicKey,
    accountToken: ((await tokenResponse.json()) as { token: string }).token,
    account: { service: site.service.origin, session: account.sessionToken },
  };
  const device = await createDevice();
  const grant = await site.service.fetch(`/v1/account/environments/${environment.id}/grant`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${account.sessionToken}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({ key: device.key }),
  });
  expect(grant.status).toBe(200);
  const proof = await proveGrant(target, device);
  const redeemed = await environmentRequest(target, "/api/grant", {
    ...proof,
    grant: ((await grant.json()) as { grant: string }).grant,
  });
  expect(redeemed.status).toBe(200);

  const viewer = await page.context().newPage();
  const observedRelay = await shapeSecureInboxRelay(site.service.relayOrigin, 0);
  relay = observedRelay;
  await useRelayProxy(viewer, site.service.origin, observedRelay);
  await viewer.goto(computersEntry(site.entry));
  await viewer.getByRole("list", { name: "Computers" }).getByRole("link").click();
  await expect(viewer.locator('[data-slot="computer-surface"][data-connected="true"]')).toBeVisible(
    { timeout: 15_000 },
  );
  const activeSockets = observedRelay.flights.filter(({ browser }) => !browser.destroyed);
  expect(activeSockets.length).toBeGreaterThan(0);
  const monitor = core.monitor;
  if (process.env.SIGO_TEST_HC) expect(monitor).toBeDefined();
  const before = monitor && (await readProbe(monitor));

  // Delete account from Web "My computers".
  await page.goto(site.entry);
  // A new page returns to the computer that the viewer opened.
  await openMyComputers(page);
  await expect(page.getByRole("list", { name: "Computers" }).getByRole("listitem")).toHaveCount(1);
  await page.getByRole("button", { name: "Delete account…" }).click();
  const dialog = page.getByRole("alertdialog", { name: "Delete account Ada Lovelace?" });
  await expect(dialog).toContainText("1 computer will be unlinked");
  await dialog.getByRole("button", { name: "Delete account" }).click();
  await expect(page.getByRole("heading", { name: "Sign in to Sigo" })).toBeVisible();
  await expect(page.getByRole("status")).toContainText("Account deleted");
  await expect.poll(() => activeSockets.every(({ browser }) => browser.destroyed)).toBe(true);
  const refused = await site.service.fetch(`/v1/account/environments/${environment.id}/grant`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${account.sessionToken}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({ key: device.key }),
  });
  expect(refused.status).toBe(401);
  expect(await refused.json()).toEqual({ error: "session_required" });
  if (monitor && before) {
    const after = await readProbe(monitor);
    expect(after).toMatchObject({ pid: before.pid, keys: "" });
    await test.info().attach("account-deletion-pty", {
      body: JSON.stringify({ before, after }),
      contentType: "application/json",
    });
  }

  const status = runStatus(env);
  expect(status.code, status.output).toBe(0);
  expect(status.output).toContain("Account unlinked");
  expect(status.output).toContain("2 trusted devices can still access this computer");

  // Cloud never touches the environment's TrustedDevice list; it remains local and unrevoked.
  const devices = runDevices(env);
  expect(devices.code, devices.output).toBe(0);
  expect(devices.output).toContain("Devices that can access this computer (2):");
  expect(devices.output).not.toContain("Revoked or denied");
});

test("account deletion requires resolving multi-member Workspaces before deleting the account", async ({
  page,
}) => {
  site = await startAccountSite();
  const d1 = await site.service.d1();
  const owner = await createTestAccount(d1, { name: "Leen", email: "leen@example.com" });
  const mei = await createTestAccount(d1, { name: "Mei", email: "mei@example.com" });
  const workspaceHeaders = {
    Origin: site.service.webOrigin,
    "Content-Type": "application/json",
    Authorization: `Bearer ${owner.sessionToken}`,
  };
  const payRes = await site.service.fetch("/v1/workspaces", {
    method: "POST",
    headers: workspaceHeaders,
    body: JSON.stringify({ name: "Payments", key: "PAY", color: "tile-1" }),
  });
  expect(payRes.status).toBe(201);
  const pay = (await payRes.json()) as { id: string };
  await addWorkspaceMember(d1, pay.id, mei);

  const soloRes = await site.service.fetch("/v1/workspaces", {
    method: "POST",
    headers: workspaceHeaders,
    body: JSON.stringify({ name: "Notes", key: "NOTE", color: "tile-2" }),
  });
  expect(soloRes.status).toBe(201);

  await signInAs(page, site.service, owner.sessionToken);
  await page.goto(computersEntry(site.entry));
  await page.getByRole("button", { name: "Delete account…" }).click();

  const dialog = page.getByRole("alertdialog", { name: "Delete account Leen?" });
  const list = dialog.getByRole("list", { name: "Workspaces to resolve" });
  await expect(list).toContainText("Payments");
  await expect(list).toContainText("2 members");
  await expect(list).not.toContainText("Notes");
  const deleteAccountButton = dialog.getByRole("button", { name: "Delete account" });
  await expect(deleteAccountButton).toBeDisabled();

  // Start an ownership transfer via the SIGO-591 dialog and verify pending transfer guidance.
  await list.getByRole("button", { name: "Transfer Payments" }).click();
  const transferDialog = page.getByRole("dialog", { name: "Transfer Payments" });
  await expect(transferDialog).toBeVisible();
  await transferDialog.getByRole("button", { name: "Send request" }).click();
  await expect(page.getByRole("heading", { name: "Waiting for Mei" })).toBeVisible();
  await page.getByRole("button", { name: "Done" }).click();

  await expect(list).toContainText("Waiting for Mei to accept.");
  await expect(list).toContainText("Wait for Mei to accept this transfer, or cancel");
  await expect(deleteAccountButton).toBeDisabled();

  // Cancel the transfer, then soft-delete Payments to unblock account deletion.
  await list.getByRole("button", { name: "Cancel transfer" }).click();
  await expect(list.getByRole("button", { name: "Delete Payments" })).toBeVisible();
  await list.getByRole("button", { name: "Delete Payments" }).click();

  const deleteWorkspaceDialog = page.getByRole("alertdialog", { name: "Delete Payments?" });
  await expect(deleteWorkspaceDialog).toBeVisible();
  await deleteWorkspaceDialog.getByRole("button", { name: "Delete Workspace" }).click();

  await expect(list).toBeHidden();
  await expect(dialog).toContainText("Your 1 solo Workspace will also be permanently deleted.");
  await expect(deleteAccountButton).toBeEnabled();

  await deleteAccountButton.click();
  await expect(page.getByRole("heading", { name: "Sign in to Sigo" })).toBeVisible();
  await expect(page.getByRole("status")).toContainText("Account deleted");

  const meiView = await site.service.fetch(`/v1/workspaces/${pay.id}`, {
    headers: {
      Origin: site.service.webOrigin,
      Authorization: `Bearer ${mei.sessionToken}`,
    },
  });
  expect(meiView.status).toBe(404);
});
