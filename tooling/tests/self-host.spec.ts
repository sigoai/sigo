import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";

import { expect, test, type Page } from "@playwright/test";
import { z } from "zod";

import { accountSessionSchema, serviceMetadataSchema } from "#test-fixtures/accounts-contract";
import { accountEnvironmentsSchema } from "#test-fixtures/relay-contract";

import {
  packSelfHost,
  readPackedWorker,
  startPackedService,
} from "../../apps/self-host/test/packed-service.ts";
import { fakeGitHub } from "../../apps/server/test/fake-github.ts";
import { TEST_PROVIDER_BINDINGS } from "../../apps/server/test/service.ts";
import {
  routeGitHub,
  startAccountSite,
  startLocalService,
  type AccountSite,
} from "./account-fixture.ts";
import { startAccountWebHost } from "./account-web-host.ts";
import { readProbe, startCore } from "./core-fixture.ts";
import {
  runHostDaemon,
  runDevices,
  runLogin,
  runStatus,
  trustNewDevices,
} from "./host-daemon-fixture.ts";
import { relayPort } from "./relay-port.ts";
import { shapeSecureInboxRelay, useRelayProxy } from "./secure-inbox-relay-proxy.ts";
import { openSettings } from "./web-shell-page.ts";

// Sign-in page "Official / Custom server" switch: a local Worker acts as the self-hosted Service and a fake acts as GitHub without real OAuth.

const cleanups: (() => unknown)[] = [];
test.afterEach(async () => {
  const errors: unknown[] = [];
  for (const cleanup of cleanups.splice(0).toReversed()) {
    try {
      await cleanup();
    } catch (error) {
      errors.push(error);
    }
  }
  if (errors.length) throw new AggregateError(errors, "Self-host test cleanup failed.");
});

async function site(options: Parameters<typeof startAccountSite>[0] = {}) {
  const started: AccountSite = await startAccountSite(options);
  cleanups.push(() => started.dispose());
  return started;
}

async function selfHosted(options: Parameters<typeof startLocalService>[0]) {
  const started = await startLocalService(options);
  cleanups.push(() => started.service.dispose());
  return started;
}

async function tryService(page: Page, address: string) {
  await page.getByLabel("Service address").fill(address);
  await page.getByRole("button", { name: "Connect" }).click();
}

test("invalid service URLs explain why and stay on the current server sign-in page", async ({
  page,
}) => {
  const current = await site();
  const misdeclared = await selfHosted({
    webOrigin: current.webOrigin,
    declaredOrigin: "https://relay.example.com",
  });
  // Start and immediately stop a server to get an unreachable address.
  const closed = await startLocalService({ webOrigin: current.webOrigin });
  const closedAddress = closed.address.origin;
  await closed.service.dispose();

  await page.goto(current.entry);
  await expect(page.getByRole("contentinfo")).toContainText(
    `Server · ${current.service.origin.host}`,
  );
  // Test build has no official service configured, so the current server displays as custom.
  await page.getByRole("button", { name: "Change server" }).click();
  const problem = page.getByRole("alert");

  await tryService(page, "http://relay.example.com");
  await expect(problem).toHaveText("Service URL must start with https:// and have no path.");
  await tryService(page, "https://relay.example.com/sigo");
  await expect(problem).toHaveText("Service URL must start with https:// and have no path.");

  await tryService(page, closedAddress);
  await expect(problem).toHaveText("Could not reach this address. Check the URL and network.");

  // Static web origin is not a Sigo service (/.well-known/sigo 404).
  await tryService(page, current.webOrigin);
  await expect(problem).toHaveText("This address is not a Sigo service.");

  await tryService(page, misdeclared.address.origin);
  await expect(problem).toHaveText(
    "This server declares its address as relay.example.com, which doesn't match the URL entered. Check its SIGO_SERVICE_ORIGIN.",
  );

  // web_not_allowed is covered in apps/server/test/service-switch.test.ts because test Web runs on loopback.

  // Never left the current service.
  expect(new URL(page.url()).searchParams.get("service")).toBe(current.service.origin.origin);
  await page.getByRole("button", { name: "Cancel" }).click();
  await expect(page.getByLabel("Service address")).toHaveCount(0);
});

test("misconfigured service explains why on sign-in and allows switching servers", async ({
  page,
}) => {
  const current = await site();
  const empty = await selfHosted({
    webOrigin: current.webOrigin,
    bindings: {
      GITHUB_CLIENT_ID: "",
      GITHUB_CLIENT_SECRET: "",
      GOOGLE_CLIENT_ID: "",
      GOOGLE_CLIENT_SECRET: "",
    },
  });
  const entry = new URL(current.entry);
  entry.searchParams.set("service", empty.address.origin);
  await page.goto(entry.href);
  await expect(page.getByRole("alert")).toHaveText(
    "This server has no sign-in providers configured.",
  );
  await expect(page.getByRole("button", { name: "Continue with GitHub" })).toHaveCount(0);
  await page.getByRole("button", { name: "Change server" }).click();
  await tryService(page, current.service.origin.origin);
  await expect(page.getByRole("button", { name: "Continue with GitHub" })).toBeVisible();
  expect(new URL(page.url()).searchParams.get("service")).toBe(current.service.origin.origin);
});

const probeName = "self-host-probe";
const baseline = process.env.SIGO_TEST_SELF_HOST_BASELINE;

async function packedInstall(page: Page) {
  const root = mkdtempSync("/tmp/sigo-sh-");
  cleanups.push(() => rmSync(root, { recursive: true, force: true }));
  const directory =
    process.env.SIGO_TEST_SELF_HOST_CANDIDATE ?? (await packSelfHost(join(root, "package")));
  const candidate = readPackedWorker(directory);
  const web = startAccountWebHost();
  cleanups.push(() => web.dispose());
  const webOrigin = await web.ready;
  const origin = new URL(`http://127.0.0.1:${await relayPort()}`);
  const authSecret = crypto.randomUUID();
  const github = fakeGitHub();
  const entry = new URL(webOrigin);
  entry.searchParams.set("service", origin.origin);
  const switchFrom = new URL(webOrigin);
  switchFrom.searchParams.set("service", webOrigin);
  const runtime = join(root, "run");
  mkdirSync(join(runtime, "herdr-core"), { recursive: true, mode: 0o700 });
  const core = await startCore(
    join(root, "core"),
    probeName,
    join(runtime, "herdr-core", "c.sock"),
  );
  cleanups.push(() => core.stop());
  const env = {
    PATH: process.env.PATH,
    HOME: root,
    XDG_RUNTIME_DIR: runtime,
    XDG_CONFIG_HOME: join(root, "config"),
    XDG_STATE_HOME: join(root, "state"),
    XDG_DATA_HOME: join(root, "data"),
    XDG_CACHE_HOME: join(root, "cache"),
    SIGO_STATE_DIR: join(root, "host-daemon"),
    SIGO_SERVICE_ORIGIN: origin.origin,
    SIGO_PORT: "0",
  };
  const lifetime = new AbortController();
  let startup: ReturnType<typeof startPackedService> | undefined;
  let worker: Awaited<ReturnType<typeof startPackedService>> | undefined;
  cleanups.push(async () => {
    lifetime.abort();
    // The test observes startup errors. Wait for any late start or failed startup cleanup here.
    await startup?.catch(() => undefined);
    await worker?.dispose();
  });

  return {
    candidate,
    core,
    entry: entry.href,
    env,
    github,
    origin,
    start(artifact: ReturnType<typeof readPackedWorker>) {
      startup = (async () => {
        const prior = worker;
        worker = undefined;
        await prior?.dispose();
        worker = await startPackedService({
          artifact,
          persistTo: join(root, "service"),
          origin,
          webOrigin,
          authSecret,
          bindings: TEST_PROVIDER_BINDINGS,
          outbound: (request) => github.outbound(request),
          signal: lifetime.signal,
        });
        return worker;
      })();
      return startup;
    },
    async signInAndLink() {
      await routeGitHub(page, github);
      await page.goto(switchFrom.href);
      await page.getByRole("button", { name: "Change server" }).click();
      await tryService(page, origin.origin + "/");
      await expect(page.getByRole("contentinfo")).toContainText(`Server · ${origin.host}`);
      expect(new URL(page.url()).searchParams.get("service")).toBe(origin.origin);
      await signIn(page);

      const login = runLogin(env, "login", 30_000);
      cleanups.push(async () => {
        login.stop();
        await login.exit;
      });
      await page.goto((await login.verification).href);
      await page.getByRole("button", { name: "Confirm sign-in" }).click();
      const linked = await login.exit;
      expect(linked.code, linked.output).toBe(0);

      trustNewDevices(env);
      // Omit HC_SOCKET so the Host daemon discovers the isolated core via local scan.
      const hostDaemon = runHostDaemon(env);
      cleanups.push(() => hostDaemon.stop());
      await hostDaemon.origin;
      await expect.poll(hostDaemon.output).toContain("Connected to core (local scan).");
    },
  };
}

async function signIn(page: Page) {
  await page.getByRole("button", { name: "Continue with GitHub" }).click();
  await expect(page.getByRole("complementary", { name: "Sidebar" })).toBeVisible();
}

async function openComputer(page: Page, entry: string) {
  await page.goto(entry);
  const computer = page
    .getByRole("complementary", { name: "Sidebar" })
    .locator('[data-slot="computer-branch"]')
    .getByRole("link")
    .first();
  await expect(computer.or(page.locator('[data-slot="computer-surface"]'))).toBeVisible({
    timeout: 20_000,
  });
  if (await computer.isVisible()) await computer.click();
}

async function waitForConnectedComputer(page: Page) {
  await expect(page.locator('[data-slot="computer-surface"][data-connected="true"]')).toBeVisible({
    timeout: 15_000,
  });
}

async function accountHeaders(page: Page, origin: URL) {
  const token = await page.evaluate(
    (key) => localStorage.getItem(key),
    `sigo-account:${origin.origin}`,
  );
  if (!token) throw new Error("Missing session from browser sign-in.");
  return { Authorization: `Bearer ${token}` };
}

async function session(origin: URL, headers: Record<string, string>) {
  const response = await fetch(new URL("/api/auth/get-session", origin), { headers });
  expect(response.status).toBe(200);
  return accountSessionSchema.parse(await response.json());
}

async function accountRows(
  worker: Awaited<ReturnType<typeof startPackedService>>,
  accountId: string,
) {
  const db = await worker.getD1Database("DB");
  const row = await db
    .prepare(`
    SELECT
      (SELECT count(*) FROM accounts WHERE id = ?1) AS accounts,
      (SELECT count(*) FROM account_identities WHERE account_id = ?1) AS identities,
      (SELECT count(*) FROM account_sessions WHERE account_id = ?1) AS sessions,
      (SELECT count(*) FROM environment_links WHERE account_id = ?1) AS links
  `)
    .bind(accountId)
    .first();
  return z
    .object({
      accounts: z.number().int().nonnegative(),
      identities: z.number().int().nonnegative(),
      sessions: z.number().int().nonnegative(),
      links: z.number().int().nonnegative(),
    })
    .parse(row);
}

async function deploymentState(origin: URL, headers: Record<string, string>) {
  const account = await session(origin, headers);
  if (!account) throw new Error("Expected an active Account session.");
  const listed = await fetch(new URL("/v1/account/environments", origin), { headers });
  expect(listed.status).toBe(200);
  const { environments } = accountEnvironmentsSchema.parse(await listed.json());
  expect(environments).toHaveLength(1);
  const [computer] = environments;
  if (!computer) throw new Error("Expected the linked Computer.");
  expect(computer.online).toBe(true);
  const metadata = serviceMetadataSchema.parse(
    await (await fetch(new URL("/.well-known/sigo", origin))).json(),
  );
  expect(metadata.providers).toEqual(["github"]);
  expect(new URL(metadata.jwks).origin).toBe(origin.origin);
  const keys = z
    .object({ keys: z.array(z.object({ kid: z.string() })).nonempty() })
    .parse(await (await fetch(metadata.jwks)).json())
    .keys.map(({ kid }) => kid)
    .sort();
  return {
    accountId: account.user.id,
    environmentId: computer.id,
    publicKey: computer.publicKey,
    linkedAt: computer.linkedAt,
    metadata,
    keys,
  };
}

test("an existing self-host install retains its Service, session, link and trusted browser", async ({
  page,
}, testInfo) => {
  if (!baseline)
    return test.skip(true, "Set SIGO_TEST_SELF_HOST_BASELINE to an unpacked prior release.");
  test.setTimeout(90_000);
  const install = await packedInstall(page);
  const priorArtifact = readPackedWorker(baseline);
  const workerSha256 = { prior: priorArtifact.sha256, candidate: install.candidate.sha256 };
  expect(workerSha256.prior, "Prior and candidate packed Workers must differ").not.toBe(
    workerSha256.candidate,
  );
  const prior = await install.start(priorArtifact);
  await install.signInAndLink();
  await openComputer(page, install.entry);
  await waitForConnectedComputer(page);
  const headers = await accountHeaders(page, install.origin);
  const before = await deploymentState(install.origin, headers);
  const probeBefore = install.core.monitor ? await readProbe(install.core.monitor) : undefined;
  await (await prior.getR2Bucket("CLOUD_STORAGE")).put("continuity", "prior install");

  const candidate = await install.start(install.candidate);
  expect(
    await (await (await candidate.getR2Bucket("CLOUD_STORAGE")).get("continuity"))?.text(),
  ).toBe("prior install");
  const grantRequests: string[] = [];
  page.on("request", (request) => {
    if (new URL(request.url()).pathname.endsWith("/grant")) grantRequests.push(request.method());
  });
  await openComputer(page, install.entry);
  await waitForConnectedComputer(page);
  const after = await deploymentState(install.origin, headers);
  expect(after).toEqual(before);
  expect(grantRequests).toEqual([]);
  const probeAfter = install.core.monitor ? await readProbe(install.core.monitor) : undefined;
  if (process.env.SIGO_TEST_HC) {
    expect(probeBefore?.pid).toEqual(expect.any(Number));
    expect(probeAfter).toMatchObject({ pid: probeBefore?.pid, keys: "" });
  }
  await testInfo.attach("upgrade-continuity", {
    body: JSON.stringify(
      { workerSha256, before, after, probeBefore, probeAfter, r2: "preserved" },
      null,
      2,
    ),
    contentType: "application/json",
  });
});

test("a fresh self-host package links a Computer, approves a separate browser and deletes the Account", async ({
  page,
  browser,
}, testInfo) => {
  test.setTimeout(90_000);
  const install = await packedInstall(page);
  const worker = await install.start(install.candidate);
  await install.signInAndLink();
  await openComputer(page, install.entry);
  await waitForConnectedComputer(page);
  const headers = await accountHeaders(page, install.origin);
  const state = await deploymentState(install.origin, headers);
  await openSettings(page);
  const settings = page.getByRole("dialog", { name: "Settings" });
  await settings.getByRole("link", { name: "Devices" }).click();
  await settings.getByRole("listitem").getByRole("button").click();
  const toggle = page.getByRole("switch", { name: "Ask before a new device connects" });
  await toggle.click();
  await expect(toggle).toHaveAttribute("aria-checked", "true");

  const { channel, launchOptions } = testInfo.project.use;
  const secondBrowser = await browser.browserType().launch({
    ...launchOptions,
    ...(channel && { channel }),
  });
  const relay = await shapeSecureInboxRelay(install.origin, 0);
  try {
    const viewer = await secondBrowser.newPage();
    await useRelayProxy(viewer, install.origin, relay);
    await routeGitHub(viewer, install.github);
    await viewer.goto(install.entry);
    await signIn(viewer);
    const grant = viewer.waitForResponse(
      (response) =>
        new URL(response.url()).pathname ===
          `/v1/account/environments/${state.environmentId}/grant` &&
        response.request().method() === "POST",
    );
    await openComputer(viewer, install.entry);
    expect((await grant).status()).toBe(200);
    const shown = viewer.getByLabel("Verification code");
    await expect(shown).toHaveText(/^[2-9A-HJ-NP-Z]{4}-[2-9A-HJ-NP-Z]{4}$/);
    const code = (await shown.textContent())?.trim() ?? "";
    const incoming = page.getByRole("dialog", { name: /wants to connect to / });
    await expect(incoming).toContainText(code, { timeout: 15_000 });
    expect(runDevices(install.env).output).toContain(`Verification code ${code}`);
    await expect(
      viewer.locator('[data-slot="computer-surface"][data-connected="true"]'),
    ).toHaveCount(0);
    await incoming.getByRole("button", { name: "Approve", exact: true }).click();
    await waitForConnectedComputer(viewer);
    await page.getByRole("button", { name: "Done", exact: true }).click();
    await settings.getByRole("button", { name: "Close Settings" }).click();
    const active = relay.flights.filter(({ browser }) => !browser.destroyed);
    expect(active.length).toBeGreaterThan(0);
    const monitor = install.core.monitor;
    const before = monitor ? await readProbe(monitor) : undefined;
    const viewerHeaders = await accountHeaders(viewer, install.origin);
    const rowsBefore = await accountRows(worker, state.accountId);
    expect(rowsBefore).toMatchObject({ accounts: 1, identities: 1, links: 1 });
    expect(rowsBefore.sessions).toBeGreaterThanOrEqual(2);

    // The address alone returns to the computer that was open last.
    await page.goto(install.entry);
    await openSettings(page);
    await page.locator('[data-slot="settings-account-card"]').click();
    await settings.getByRole("button", { name: "More", exact: true }).click();
    await page.getByRole("menuitem", { name: "Delete account…" }).click();
    const dialog = page.getByRole("alertdialog", { name: "Delete account Ada Lovelace?" });
    await expect(dialog).toContainText("1 computer will be unlinked");
    await dialog.getByRole("button", { name: "Delete account" }).click();
    await expect(page.getByRole("status")).toContainText("Account deleted");
    await expect.poll(() => active.every(({ browser }) => browser.destroyed)).toBe(true);
    expect(await session(install.origin, headers)).toBeNull();
    expect(await session(install.origin, viewerHeaders)).toBeNull();
    const rowsAfter = await accountRows(worker, state.accountId);
    expect(rowsAfter).toEqual({ accounts: 0, identities: 0, sessions: 0, links: 0 });
    const status = runStatus(install.env);
    expect(status.code, status.output).toBe(0);
    expect(status.output).toContain("Account unlinked");
    expect(status.output).toContain("2 trusted devices can still access this computer");
    const after = monitor ? await readProbe(monitor) : undefined;
    if (process.env.SIGO_TEST_HC) {
      expect(before?.pid).toEqual(expect.any(Number));
      expect(after).toMatchObject({ pid: before?.pid, keys: "" });
    }
    await testInfo.attach("fresh-install", {
      body: JSON.stringify(
        {
          workerSha256: install.candidate.sha256,
          state,
          before,
          after,
          rowsBefore,
          rowsAfter,
          closedRelaySockets: active.length,
          trustedDevices: 2,
        },
        null,
        2,
      ),
      contentType: "application/json",
    });
  } finally {
    await secondBrowser.close();
    await relay.close();
  }
});
