import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";

import { expect, test, type Browser, type Page } from "@playwright/test";
import { z } from "zod";

import { exchangeProtoEnvironmentHello } from "../../contexts/environment/src/client/proto-hello.ts";
import { environmentHello } from "../../contexts/environment/src/protocol.ts";
import { cleanUp, startCore } from "./core-fixture.ts";
import { recordDesignShot } from "./design-shot.ts";
import { createDevice, environmentRequest, proveGrant } from "./environment-client.ts";
import { runDevicesAsync, runSigoCapture } from "./host-daemon-fixture.ts";
import { startLinkedEnvironment, type LinkedEnvironment } from "./linked-environment.ts";
import { shapeSecureInboxRelay, useRelayProxy } from "./secure-inbox-relay-proxy.ts";

// New-device approval is on when the owner stored no choice (ADR-0098). These tests never store one: each browser
// waits with its Verification code, and every outcome of the wait gives the person a result and a next step.

const CODE = /^[2-9A-HJ-NP-Z]{4}-[2-9A-HJ-NP-Z]{4}$/;
const TERMINAL = "approval-default-probe";

const listSchema = z.object({
  policy: z.enum(["trust", "approve"]),
  devices: z.array(z.object({ id: z.string() })),
  pending: z.array(z.object({ deviceId: z.string(), code: z.string() })),
  revoked: z.array(z.object({ id: z.string() })),
});

test.describe.configure({ mode: "default" });
test.setTimeout(90_000);

let root: string;
let core: Awaited<ReturnType<typeof startCore>>;
let linked: LinkedEnvironment;
let pages: Page[] = [];

test.beforeAll(async ({ browser }) => {
  root = mkdtempSync("/tmp/hb-approval-");
  core = await startCore(join(root, "core"), TERMINAL);
  linked = await startLinkedEnvironment({
    browser,
    root,
    coreSocket: core.socketPath,
    newDevices: "default",
    env: { SIGO_COMPUTER_NAME: "Studio" },
  });
});

test.afterEach(async () => {
  for (const page of pages.splice(0)) await page.context().close();
  for (const { deviceId } of devices().pending) await decide("deny", deviceId);
});

test.afterAll(async () => {
  await cleanUp(
    () => linked?.dispose(),
    () => core?.stop(),
  );
  rmSync(root, { recursive: true, force: true });
});

function devices(env = linked.env) {
  const listed = runSigoCapture(env, ["device", "list", "--json"]);
  expect(listed.code, listed.output).toBe(0);
  return listSchema.parse(JSON.parse(listed.stdout));
}

async function decide(action: "approve" | "deny" | "restore", id: string) {
  const result = await runDevicesAsync(linked.env, action, id.slice(0, 12));
  expect(result.code, result.output).toBe(0);
}

/** A browser that never opened this computer. The marker shows whether the page reloaded. */
async function openBrowser(browser: Browser, prepare?: (page: Page) => Promise<void>) {
  const page = await (
    await browser.newContext({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 2 })
  ).newPage();
  pages.push(page);
  await prepare?.(page);
  await linked.signIn(page);
  await page.goto(linked.remoteHref);
  await page.evaluate(() => Object.assign(window, { sameDocument: true }));
  return page;
}

function connected(page: Page) {
  return page.locator('[data-slot="computer-surface"][data-connected="true"]');
}

async function shownCode(page: Page) {
  const code = page.getByLabel("Verification code");
  await expect(code).toHaveText(CODE, { timeout: 15_000 });
  return (await code.textContent())?.trim() ?? "";
}

function pendingWith(code: string) {
  const request = devices().pending.find((item) => item.code === code);
  if (!request) throw new Error(`No pending request has the code ${code}.`);
  return request;
}

/** Asks for access over the Relay without a browser, so a test can read every reply a waiting device gets. */
async function askForAccess(computer: LinkedEnvironment) {
  const device = await createDevice();
  const grant = await computer.site.service.fetch(
    `/v1/account/environments/${computer.target.environmentId}/grant`,
    {
      method: "POST",
      headers: {
        Authorization: `Bearer ${computer.owner.sessionToken}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ key: device.key }),
    },
  );
  return environmentRequest(computer.target, "/api/grant", {
    ...(await proveGrant(computer.target, device)),
    grant: z.object({ grant: z.string() }).parse(await grant.json()).grant,
    device: { name: "Tablet", kind: "tablet" },
  });
}

async function expectSameDocument(page: Page) {
  expect(await page.evaluate(() => "sameDocument" in window)).toBe(true);
}

test("without a stored choice a browser reads nothing until the computer approves it from the CLI", async ({
  browser,
}) => {
  expect(devices()).toMatchObject({ policy: "approve", devices: [], pending: [] });
  const page = await openBrowser(browser);
  const code = await shownCode(page);

  // No other device is trusted yet, so the page names the two places that work on the computer itself.
  await expect(page.getByText("sigo device approve")).toBeVisible();
  await expect(connected(page)).toHaveCount(0);
  await expect(page.locator("body")).not.toContainText(TERMINAL);
  const { deviceId } = pendingWith(code);

  // The same state over the protocol: a pending device gets no terminal, directory or device data.
  const waiting = await askForAccess(linked);
  expect(waiting.status).toBe(202);
  await expect(page.getByRole("dialog")).toHaveCount(0);
  for (const path of ["/api/terminals", "/api/devices"]) {
    const refused = await environmentRequest(linked.target, path, undefined, waiting.session);
    expect(refused.status, path).toBe(401);
    expect(JSON.stringify(refused.body)).not.toContain(TERMINAL);
  }
  waiting.session?.close();

  await decide("approve", deviceId);
  await expect(connected(page)).toBeVisible({ timeout: 15_000 });
  await expectSameDocument(page);
});

test("a waiting device learns only the protocol, and the computer's details after approval", async ({
  browser,
}) => {
  const damagedRoot = mkdtempSync(join(root, "damaged-"));
  // The recovery command of a damaged store names the state directory.
  mkdirSync(join(damagedRoot, "state"), { mode: 0o700 });
  writeFileSync(join(damagedRoot, "state", "bots.sqlite"), "not a database", { mode: 0o600 });
  const damaged = await startLinkedEnvironment({
    browser,
    root: damagedRoot,
    coreSocket: core.socketPath,
    account: { site: linked.site, owner: linked.owner },
    newDevices: "default",
  });
  try {
    const { status, session } = await askForAccess(damaged);
    expect(status).toBe(202);
    if (!session) throw new Error("Missing channel.");
    const hello = async () =>
      (
        await exchangeProtoEnvironmentHello(
          session,
          environmentHello("0.0.0"),
          AbortSignal.timeout(10_000),
        )
      ).raw;

    const before = await hello();
    expect(before.protocolVersion).toBe(environmentHello("0.0.0").protocolVersion[0]);
    expect(before.appVersion).not.toBe("");
    expect(before.daemon).toBeUndefined();
    expect(before.degraded).toEqual([]);

    const request = devices(damaged.env).pending[0];
    if (!request) throw new Error("Missing pending request.");
    const approved = await runDevicesAsync(damaged.env, "approve", request.deviceId.slice(0, 12));
    expect(approved.code, approved.output).toBe(0);
    await expect
      .poll(
        async () => (await environmentRequest(damaged.target, "/api/approval", {}, session)).body,
      )
      .toMatchObject({ state: "approved" });

    const after = await hello();
    expect(after.daemon?.pid).toBeGreaterThan(0);
    expect(after.degraded.map(({ recoveryAction }) => recoveryAction).join()).toContain(
      damagedRoot,
    );
    session.close();
  } finally {
    await damaged.dispose();
  }
});

test("a trusted browser compares the code and approves without a reload", async ({ browser }) => {
  const trusted = await openBrowser(browser);
  await decide("approve", pendingWith(await shownCode(trusted)).deviceId);
  await expect(connected(trusted)).toBeVisible({ timeout: 15_000 });

  const page = await openBrowser(browser);
  const code = await shownCode(page);
  const dialog = trusted.getByRole("dialog", { name: /wants to connect to Studio$/ });
  await expect(dialog).toContainText(code, { timeout: 15_000 });
  await expect(page.getByRole("dialog")).toHaveCount(0);
  expect(pendingWith(code).code).toBe(code);
  await expect(connected(trusted)).toBeVisible();
  await expect(connected(trusted)).not.toContainText(code);
  await expect(dialog.getByRole("heading")).toBeFocused();
  for (const key of ["Enter", "Meta+Enter", "Space", "a"]) await trusted.keyboard.press(key);
  await expect(dialog.getByRole("heading")).toBeFocused();
  expect(pendingWith(code).code).toBe(code);
  for (const theme of ["light", "dark"] as const) {
    await trusted.emulateMedia({ colorScheme: theme });
    await expect(trusted.locator("html.dark")).toHaveCount(theme === "dark" ? 1 : 0);
    await recordDesignShot(
      trusted,
      {
        board: "DeskDeviceRequest",
        state: { platform: "web", computer: "mac", state: "waiting" },
        theme,
      },
      { mask: [dialog.getByRole("img", { name: /^Code / })] },
    );
  }

  await dialog.getByRole("button", { name: "Approve", exact: true }).click();
  await expect(connected(page)).toBeVisible({ timeout: 15_000 });
  await expectSameDocument(page);
  await expect(trusted.getByRole("dialog", { name: /is connected to Studio$/ })).toBeVisible();
  await recordDesignShot(trusted, {
    board: "DeskDeviceRequest",
    state: { platform: "web", computer: "mac", state: "connected" },
    theme: "dark",
  });
  await trusted.getByRole("button", { name: "Done", exact: true }).click();
  await expect(trusted.getByRole("dialog")).toHaveCount(0);
});

test("Escape leaves Settings marked while another trusted browser can still answer", async ({
  browser,
}) => {
  const trusted = await openBrowser(browser);
  await decide("approve", pendingWith(await shownCode(trusted)).deviceId);
  await expect(connected(trusted)).toBeVisible({ timeout: 15_000 });
  const other = await trusted.context().newPage();
  await other.goto(linked.remoteHref);
  await expect(connected(other)).toBeVisible({ timeout: 15_000 });

  const waiting = await openBrowser(browser);
  const code = await shownCode(waiting);
  const request = trusted.getByRole("dialog", { name: /wants to connect to Studio$/ });
  const same = other.getByRole("dialog", { name: /wants to connect to Studio$/ });
  await expect(request).toContainText(code, { timeout: 15_000 });
  await expect(same).toContainText(code, { timeout: 15_000 });
  await expect(waiting.getByRole("dialog")).toHaveCount(0);
  await trusted.keyboard.press("Escape");
  await expect(request).toHaveCount(0);
  const dot = trusted.locator('[data-slot="settings-needs-you"]');
  await expect(dot).toBeVisible();
  const settings = trusted.getByRole("link", { name: "Settings" });
  await expect(settings).toHaveAttribute("href", /settings=devices/);
  await settings.click();
  const panel = trusted.getByRole("dialog", { name: "Settings" });
  await panel.getByRole("button", { name: "Studio", exact: true }).click();
  await expect(panel).toContainText(code, { timeout: 15_000 });
  await panel.getByRole("button", { name: "Close Settings" }).click();
  await expect(request).toHaveCount(0);
  await expect(dot).toBeVisible();

  await decide("deny", pendingWith(code).deviceId);
  await expect(same).toHaveCount(0, { timeout: 15_000 });
  await expect(dot).toHaveCount(0, { timeout: 15_000 });
  await expect(waiting.getByRole("heading", { name: "Access request denied" })).toBeVisible();
});

test("a denied browser learns how to be restored and can ask again", async ({ browser }) => {
  const page = await openBrowser(browser);
  const { deviceId } = pendingWith(await shownCode(page));
  await decide("deny", deviceId);

  await expect(page.getByRole("heading", { name: "Access request denied" })).toBeVisible({
    timeout: 15_000,
  });
  await expect(page.getByText("sigo device restore")).toBeVisible();
  await expect(connected(page)).toHaveCount(0);

  await decide("restore", deviceId);
  await page.getByRole("button", { name: "Reconnect" }).click();
  await decide("approve", pendingWith(await shownCode(page)).deviceId);
  await expect(connected(page)).toBeVisible({ timeout: 15_000 });
});

test("an expired request is replaced by a new code that can be approved", async ({ browser }) => {
  const page = await openBrowser(browser);
  const expired = await shownCode(page);
  using database = new DatabaseSync(join(root, "state", "access.sqlite"));
  database.exec("PRAGMA busy_timeout = 5000");
  database.exec("UPDATE pending_approvals SET expires_at = 1");

  await expect(page.getByLabel("Verification code")).not.toHaveText(expired, { timeout: 20_000 });
  const renewed = await shownCode(page);
  expect(devices().pending.map(({ code }) => code)).toEqual([renewed]);
  await decide("approve", pendingWith(renewed).deviceId);
  await expect(connected(page)).toBeVisible({ timeout: 15_000 });
  await expectSameDocument(page);
});

test("cancelling withdraws the request and offers to ask again", async ({ browser }) => {
  const page = await openBrowser(browser);
  const cancelled = await shownCode(page);
  await page.getByRole("button", { name: "Cancel" }).click();

  await expect(page.getByRole("heading", { name: "Request cancelled" })).toBeVisible();
  await expect.poll(() => devices().pending).toEqual([]);

  await page.getByRole("button", { name: "Ask again" }).click();
  const renewed = await shownCode(page);
  expect(renewed).not.toBe(cancelled);
  await decide("approve", pendingWith(renewed).deviceId);
  await expect(connected(page)).toBeVisible({ timeout: 15_000 });
});

test("losing the network while waiting says so and continues when it returns", async ({
  browser,
}) => {
  const relay = await shapeSecureInboxRelay(linked.site.service.relayOrigin, 0);
  try {
    const page = await openBrowser(browser, (opened) =>
      useRelayProxy(opened, linked.site.service.origin, relay),
    );
    await shownCode(page);
    relay.drop();
    await expect(page.getByRole("status").filter({ hasText: "Connection lost" })).toBeVisible({
      timeout: 15_000,
    });
    await expect(page.locator('[data-slot="computer-overview"]')).toHaveCount(0);

    relay.restore();
    await expect(page.getByRole("status").filter({ hasText: "Connection lost" })).toHaveCount(0, {
      timeout: 40_000,
    });
    await decide("approve", pendingWith(await shownCode(page)).deviceId);
    await expect(connected(page)).toBeVisible({ timeout: 20_000 });
    await expectSameDocument(page);
  } finally {
    await relay.close();
  }
});

test("a stored trust choice connects directly, and that computer works while another one waits", async ({
  browser,
}) => {
  const second = await startLinkedEnvironment({
    browser,
    root: mkdtempSync(join(root, "second-")),
    coreSocket: core.socketPath,
    account: { site: linked.site, owner: linked.owner },
  });
  try {
    expect(devices(second.env).policy).toBe("trust");
    const waiting = await openBrowser(browser);
    await shownCode(waiting);

    const working = await waiting.context().newPage();
    await working.goto(second.remoteHref);
    await expect(connected(working)).toBeVisible({ timeout: 15_000 });
    await expect(working.getByLabel("Verification code")).toHaveCount(0);
    await shownCode(waiting);

    // A computer that loses its stored choice asks new devices, but keeps the devices it trusts.
    using database = new DatabaseSync(join(second.env.SIGO_STATE_DIR ?? "", "access.sqlite"));
    database.exec("PRAGMA busy_timeout = 5000");
    database.exec("DELETE FROM access_policy");
    expect(devices(second.env)).toMatchObject({ policy: "approve", pending: [] });
    await working.reload();
    await expect(connected(working)).toBeVisible({ timeout: 15_000 });
    await expect(working.getByLabel("Verification code")).toHaveCount(0);
  } finally {
    await second.dispose();
  }
});
