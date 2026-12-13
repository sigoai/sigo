import { mkdtempSync, rmSync } from "node:fs";
import { hostname } from "node:os";
import { join } from "node:path";

import { expect, test } from "@playwright/test";

import { accountEnvironmentsSchema } from "#test-fixtures/relay-contract";

import { createTestAccount } from "../../apps/server/test/accounts.ts";
import { createEnvironment, link, readLinkTag } from "../../apps/server/test/environments.ts";
import { normalizeComputerName } from "../../contexts/environment/src/contract.ts";
import { signInAs, startAccountSite, type AccountSite } from "./account-fixture.ts";
import { captureScreen, coreRpc, readProbe, startCore } from "./core-fixture.ts";
import { createDevice } from "./environment-client.ts";
import { runHostDaemon, runLogin, runSigo } from "./host-daemon-fixture.ts";
import { fixtureSecureChannel, registerLegacyComputer } from "./remote-computer-fixture.ts";

// Real Host daemon: after `sigo login` links to an Account, the daemon connects to the local Worker's EnvironmentRelay
// using its Environment key without any shared secret. "My computers" shows online status and latency; stopping Host daemon
// shows offline; Host daemon reconnects automatically after the Relay restarts.

let site: AccountSite | undefined;
let root: string | undefined;
let hostDaemon: ReturnType<typeof runHostDaemon> | undefined;
let login: ReturnType<typeof runLogin> | undefined;

test.afterEach(async () => {
  login?.stop();
  await hostDaemon?.stop();
  await site?.dispose();
  if (root) rmSync(root, { recursive: true, force: true });
  site = undefined;
  root = undefined;
  hostDaemon = undefined;
  login = undefined;
});

test.setTimeout(90_000);

test("挂到账号的电脑用环境密钥连中继：在线带延迟、停掉后离线、中继重启后自动重连", async ({
  page,
}) => {
  root = mkdtempSync("/tmp/hb-relay-");
  site = await startAccountSite({ persistRoot: join(root, "service") });
  const { service } = site;
  const account = await createTestAccount(await service.d1(), { name: "ada" });
  await signInAs(page, service, account.sessionToken);
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    HOME: root,
    SIGO_STATE_DIR: join(root, "state"),
    SIGO_SERVICE_ORIGIN: service.origin.origin,
  };
  // Ensure legacy explicit Relay configuration is not used.
  delete env.SIGO_RELAY_ORIGIN;

  login = runLogin(env);
  await page.goto((await login.verification).href);
  await page.getByRole("button", { name: "Confirm sign-in" }).click();
  const result = await login.exit;
  expect(result.code, result.output).toBe(0);

  const row = page.getByRole("listitem", { name: normalizeComputerName(hostname()) });
  await page.goto(site.entry);
  await expect(row).toContainText("Offline");

  // Relay URL comes from the Service recorded by login; HC_SOCKET pointing to a non-existent core does not affect Relay connection.
  hostDaemon = runHostDaemon({
    ...env,
    HC_SOCKET: join(root, "missing-core.sock"),
    SIGO_PORT: "0",
  });
  await hostDaemon.origin;
  await expect(row).toContainText(/Online · \d+ ms/, { timeout: 20_000 });

  await service.restart();
  // After restart the DO has no connections; returning to online means Host daemon reconnected on its own and re-answered the challenge.
  await expect(async () => {
    const response = await fetch(new URL("/v1/account/environments", service.origin), {
      headers: { Authorization: `Bearer ${account.sessionToken}` },
    });
    const body = (await response.json()) as { environments: { online: boolean }[] };
    expect(body.environments[0]?.online).toBe(true);
  }).toPass({ timeout: 20_000 });
  await expect(row).toContainText(/Online · \d+ ms/, { timeout: 20_000 });

  await hostDaemon.stop();
  hostDaemon = undefined;
  await expect(row).toContainText("Offline", { timeout: 20_000 });
  await expect(row).toContainText("last online");
});

test("unlinking through the CLI removes the computer and preserves its running terminal", async ({
  page,
}) => {
  root = mkdtempSync("/tmp/sigo-unlink-");
  site = await startAccountSite();
  const { service } = site;
  const account = await createTestAccount(await service.d1());
  await signInAs(page, service, account.sessionToken);
  const core = await startCore(join(root, "core"), "unlink-probe");
  const env = {
    PATH: process.env.PATH,
    HOME: root,
    SIGO_STATE_DIR: join(root, "state"),
    SIGO_SERVICE_ORIGIN: service.origin.origin,
    HC_SOCKET: core.socketPath,
    SIGO_PORT: "0",
  };
  let witness: Awaited<ReturnType<typeof fixtureSecureChannel>> | undefined;
  try {
    const screen = await captureScreen(page);
    login = runLogin(env);
    await page.goto((await login.verification).href);
    await page.getByRole("button", { name: "Confirm sign-in" }).click();
    const linked = await login.exit;
    expect(linked.code, linked.output).toBe(0);
    hostDaemon = runHostDaemon(env);
    await hostDaemon.origin;

    await page.goto(site.entry);
    const row = page.getByRole("listitem", { name: normalizeComputerName(hostname()) });
    await expect(row).toContainText(/Online · \d+ ms/, { timeout: 20_000 });
    await row.getByRole("link").click();
    await page.getByRole("link", { name: "unlink-probe" }).click();
    await expect.poll(screen).toContain("KEYS[]");
    const handshake = page.getByLabel("Relay timing").locator('[data-phase="handshake-complete"]');
    await expect(handshake).toHaveCount(1);
    const { pathname } = new URL(page.url());
    const environmentId = pathname.split("/")[2];
    if (!environmentId) throw new Error("Expected the routed Computer.");
    witness = await fixtureSecureChannel(
      service,
      account,
      environmentId,
      await createDevice(),
      true,
    );
    const witnessResponse = await witness.openRequest(environmentId, "/api/environment/stream", {});
    expect(witnessResponse.head.status).toBe(200);
    const frames = witnessResponse.body[Symbol.asyncIterator]();
    expect((await frames.next()).done).toBe(false);
    const closed = (async () => {
      while (!(await frames.next()).done) {
        /* Drain until the Relay closes the channel. */
      }
    })().catch(() => undefined);

    if (process.env.SIGO_TEST_HC) expect(core.monitor).toBeDefined();
    const before = core.monitor && (await readProbe(core.monitor));

    const confirmation = await page.context().newPage();
    login = runLogin(env, "unlink");
    await confirmation.goto((await login.verification).href);
    await confirmation.getByRole("button", { name: "Confirm sign-in" }).click();
    const unlinked = await login.exit;
    expect(unlinked.code, unlinked.output).toBe(0);
    expect(unlinked.output).toContain("This computer is unlinked");
    await Promise.race([
      closed,
      new Promise<never>((_, reject) =>
        setTimeout(() => reject(new Error("Relay held the unlinked channel open.")), 15_000),
      ),
    ]);
    await page.reload();
    await expect(page.getByText("Could not open this computer", { exact: true })).toBeVisible({
      timeout: 20_000,
    });

    await confirmation.goto(site.entry);
    await expect(confirmation.getByText("No computers linked to this account yet.")).toBeVisible();
    await expect(
      confirmation.getByRole("listitem", { name: normalizeComputerName(hostname()) }),
    ).toHaveCount(0);
    expect(runSigo(env, "unlink", "--yes")).toMatchObject({ code: 0 });
    if (core.monitor && before) {
      const after = await readProbe(core.monitor);
      expect(after).toMatchObject({ pid: before.pid, keys: "" });
      await test.info().attach("real-hc-probe", {
        body: JSON.stringify({ before, after }),
        contentType: "application/json",
      });
    } else {
      expect(JSON.stringify((await coreRpc(core.socketPath, "terminal.list")).result)).toContain(
        "unlink-probe",
      );
    }
  } finally {
    witness?.dispose();
    await hostDaemon?.stop();
    hostDaemon = undefined;
    await core.stop();
  }
});

test("confirming an older unlink device code leaves a replacement link in place", async ({
  page,
}) => {
  root = mkdtempSync("/tmp/sigo-stale-unlink-");
  site = await startAccountSite();
  const { service } = site;
  const account = await createTestAccount(await service.d1());
  await signInAs(page, service, account.sessionToken);
  const env = {
    PATH: process.env.PATH,
    HOME: root,
    SIGO_STATE_DIR: join(root, "state"),
    SIGO_SERVICE_ORIGIN: service.origin.origin,
  };
  const accountHeaders = { Authorization: `Bearer ${account.sessionToken}` };
  async function linkedComputer() {
    const response = await service.fetch("/v1/account/environments", { headers: accountHeaders });
    expect(response.status).toBe(200);
    const [computer] = accountEnvironmentsSchema.parse(await response.json()).environments;
    if (!computer) throw new Error("Expected the linked computer.");
    return computer;
  }
  async function completeLogin() {
    const cli = runLogin(env);
    try {
      await page.goto((await cli.verification).href);
      await page.getByRole("button", { name: "Confirm sign-in" }).click();
      const result = await cli.exit;
      expect(result.code, result.output).toBe(0);
    } finally {
      cli.stop();
    }
  }

  await completeLogin();
  const original = await linkedComputer();
  const tag = await readLinkTag(service, account, original.id);
  login = runLogin(env, "unlink");
  const confirmation = await login.verification;

  const removed = await service.fetch(`/v1/account/environments/${original.id}`, {
    method: "DELETE",
    headers: { ...accountHeaders, "If-Match": tag },
  });
  expect(removed.status).toBe(204);
  await completeLogin();
  const replacement = await linkedComputer();
  expect(replacement.id).toBe(original.id);
  expect(await readLinkTag(service, account, replacement.id)).not.toBe(tag);

  await page.goto(confirmation.href);
  await page.getByRole("button", { name: "Confirm sign-in" }).click();
  const stale = await login.exit;
  expect(stale.code).toBe(1);
  expect(stale.output).toContain("This computer's account link changed");
  expect(await linkedComputer()).toEqual(replacement);
});

test("an online legacy Host daemon shows Update this computer before handshake timeout", async ({
  page,
}) => {
  site = await startAccountSite();
  const { service } = site;
  const account = await createTestAccount(await service.d1());
  await signInAs(page, service, account.sessionToken);
  const legacy = await registerLegacyComputer(service, account, "Legacy test computer");
  try {
    await page.goto(site.entry);
    const row = page.getByRole("listitem", { name: "Legacy test computer" });
    await expect(row).toContainText("Online");
    await row.getByRole("link").click();
    await expect(page.getByRole("heading", { name: "Update this computer" })).toBeVisible({
      timeout: 4_000,
    });
    await expect(page.getByText("sigo update", { exact: true })).toBeVisible();
    await expect(page.getByRole("button", { name: "Retry", exact: true })).toHaveCount(0);
  } finally {
    legacy.stop();
  }
});

test("a linked offline Computer reports retry without update instructions", async ({ page }) => {
  site = await startAccountSite();
  const { service } = site;
  const account = await createTestAccount(await service.d1());
  const environment = createEnvironment();
  expect((await link(service, account, environment, "Offline test computer")).status).toBe(200);
  await signInAs(page, service, account.sessionToken);
  const route = new URL(`/computers/${environment.id}`, site.webOrigin);
  route.searchParams.set("service", service.origin.origin);
  await page.goto(route.href);
  await expect(page.getByRole("heading", { name: "Could not reach this computer" })).toBeVisible({
    timeout: 10_000,
  });
  await expect(page.getByRole("button", { name: "Retry", exact: true })).toBeVisible();
  await expect(page.getByRole("heading", { name: "Update this computer" })).toHaveCount(0);
});
