import { mkdtempSync, rmSync } from "node:fs";
import { hostname } from "node:os";
import { join } from "node:path";

import { expect, test as base, type Page } from "@playwright/test";

import { normalizeComputerName } from "../../contexts/environment/src/contract.ts";
import { signInAs } from "./account-fixture.ts";
import {
  captureScreen,
  cleanUp,
  seedSinglePaneSpace,
  readProbe,
  startCore,
} from "./core-fixture.ts";
import { environmentRequest } from "./environment-client.ts";
import { startLinkedEnvironment, type LinkedEnvironment } from "./linked-environment.ts";
import { openWorkbenchTerminal, terminalShareUrl } from "./scene-fixture.ts";
import { shapeSecureInboxRelay, useRelayProxy } from "./secure-inbox-relay-proxy.ts";

// Observing, Take control, and layout in the browser workbench. Browser-centric scenarios hit the Local workbench (`sigo start` local page + isolated core,
// Local owner identity, ADR-0014); revocation, Relay access, and disconnect recovery use a real Host daemon linked to an account via `sigo login`,
// with the browser opening the computer through Relay's E2E-encrypted tunnel (same path as production).

/** Open this computer via Relay as the account owner. */

// Observing, Take control, and layout in the browser workbench. Browser-centric scenarios hit the Local workbench (`sigo start` local page + isolated core,
// Local owner identity, ADR-0014); revocation, Relay access, and disconnect recovery use a real Host daemon linked to an account via `sigo login`,
// with the browser opening the computer through Relay's E2E-encrypted tunnel (same path as production).

/** Open this computer via Relay as the account owner. */
async function openComputer(linked: LinkedEnvironment, page: Page, href = linked.remoteHref) {
  await linked.signIn(page);
  await page.goto(href);
}

/** Open the Local workbench as the Local owner (one shared local session per BrowserContext). */

/**
 * `defer` registers a cleanup step that runs in fixture teardown, newest first. Playwright still runs fixture teardown after a
 * test times out, while a `finally` in a hung test body never runs, so Host daemon and core processes registered here cannot leak.
 */
const test = base.extend<{ defer: (step: () => unknown) => void }>({
  // oxlint-disable-next-line no-empty-pattern -- Playwright reads fixture dependencies from the destructuring pattern.
  defer: async ({}, use) => {
    const steps: (() => unknown)[] = [];
    await use((step) => {
      steps.push(step);
    });
    await cleanUp(...steps.toReversed());
  },
});

test.setTimeout(120_000);

/** URL pathname and search params (compared as key/value pairs regardless of encoding). */
function placeOf(href: string) {
  const url = new URL(href);
  return { pathname: url.pathname, search: Object.fromEntries(url.searchParams) };
}

/** In-app target pointed to by `redirect` on the login URL. */
function redirectOf(loginHref: string, origin: string) {
  const redirect = new URL(loginHref).searchParams.get("redirect");
  expect(redirect).toBeTruthy();
  return placeOf(new URL(redirect ?? "", origin).href);
}

/** Re-read after two frames; unchanged pane positions mean layout has settled. */

/** Open the pane's `...` menu and click an item. */

/** Effective size checked in the pane's "Font size" menu. */

test("账号用户经中继打开电脑：代签凭据接入、观察接管、断线恢复并失去被撤销的访问", async ({
  page,
  browser,
}) => {
  test.setTimeout(90_000);
  const root = mkdtempSync(join(process.env.TMPDIR ?? "/tmp", "sigo-relay-"));
  let core: Awaited<ReturnType<typeof startCore>> | undefined;
  let linked: LinkedEnvironment | undefined;
  const other = await browser.newContext();
  const untrusted = await browser.newContext();

  const proxies: Awaited<ReturnType<typeof shapeSecureInboxRelay>>[] = [];

  try {
    core = await startCore(join(root, "core"), "relay-probe");
    await seedSinglePaneSpace(core.socketPath);
    // Environment links to the account via `sigo login`; Host daemon answers Relay challenges using the environment key with no shared secret.
    linked = await startLinkedEnvironment({ browser, root, coreSocket: core.socketPath });
    const { site, owner: account } = linked;
    const { service } = site;
    await linked.signIn(page);
    const localOrigin = await linked.hostDaemon.origin;
    async function environments() {
      const response = await fetch(new URL("/v1/account/environments", service.origin), {
        headers: { Authorization: `Bearer ${account.sessionToken}` },
      });
      const body = (await response.json()) as { environments: { id: string; online: boolean }[] };
      return body.environments;
    }
    await expect
      .poll(async () => (await environments())[0]?.online, { timeout: 15_000 })
      .toBe(true);
    const environmentId = (await environments())[0]?.id ?? "";
    const remoteHref = new URL(site.entry);
    remoteHref.pathname = `/computers/${environmentId}`;

    const direct = await other.newPage();
    const directScreen = await captureScreen(direct);
    const remoteScreen = await captureScreen(page);
    const waitForProbe = (tab: Page) =>
      tab.waitForFunction(() => Reflect.has(window, "sigoTerminalScreen"));

    const relay = await shapeSecureInboxRelay(service.relayOrigin, 0, true);
    proxies.push(relay);
    await useRelayProxy(page, service.origin, relay);
    let grantRequests = 0;
    page.on("request", (request) => {
      if (request.method() === "POST" && new URL(request.url()).pathname.endsWith("/grant"))
        grantRequests++;
    });
    // Verify the remote workbench does not fall back to Host daemon's local listener.
    await page.route(`${localOrigin}/**`, (request) => request.abort());

    // Another trusted browser opens first as the control peer that will later revoke this page.
    await openComputer(linked, direct);
    await direct.getByRole("link", { name: "relay-probe" }).click();
    await waitForProbe(direct);
    await expect.poll(directScreen).toContain("KEYS[]");

    // Sign in -> My computers -> Open: new device joins via a Service-issued grant.
    await page.goto(site.entry);
    await page
      .getByRole("listitem", { name: normalizeComputerName(hostname()) })
      .getByRole("link")
      .click();
    const remoteLink = page.getByRole("link", { name: "relay-probe", exact: true });
    const terminalUrl = (await terminalShareUrl(page, remoteLink)).href;
    await openWorkbenchTerminal(
      page,
      remoteLink,
      page.getByRole("region", { name: "relay-probe", exact: true }),
    );
    await waitForProbe(page);
    await expect.poll(remoteScreen).toContain("KEYS[]");
    expect(grantRequests).toBe(1);
    // Take control on open at this pane's dimensions (ADR-0016); keys are delivered directly.
    await page.getByRole("region", { name: "Terminal screen" }).press("Enter");
    await page.keyboard.type("a");
    await page.keyboard.press("Enter");
    await expect.poll(remoteScreen).toContain("KEYS[610d]");
    await expect.poll(directScreen).toContain("KEYS[610d]");
    const running = core.monitor && (await readProbe(core.monitor));
    if (core.monitor && running) {
      // After Take control, PTY dimensions follow the remote browser: shrink viewport and verify the probe reads a smaller real PTY.
      const monitor = core.monitor;
      await page.setViewportSize({ width: 480, height: 520 });
      await expect
        .poll(async () => {
          const { grid } = await readProbe(monitor);
          return grid[0] < running.grid[0] && grid[1] < running.grid[1];
        })
        .toBe(true);
      console.log("跨网接管探针", running, await readProbe(monitor));
    }
    const resized = core.monitor && (await readProbe(core.monitor));

    let offline: Awaited<ReturnType<typeof readProbe>> | undefined;
    const pane = page.locator('[data-layout-pane="probe-pane"]');
    const canvas = pane.getByRole("region", { name: "Terminal screen" }).locator("canvas");
    const transport = page.locator(
      '[data-slot="workbench-connection-banner"][data-scope="client_transport"]',
    );
    await service.restart(async () => {
      await expect(transport).toBeVisible({ timeout: 30_000 });
      await expect(transport).toHaveText(/^Reconnecting/u);
      await expect(canvas).toHaveCount(1);
      await expect(page.locator('[data-slot="pane-lost-bar"]')).toHaveCount(0);
      // Both browsers disconnect while Relay is down, while core keeps running normally.
      core?.update("z");
      offline = core?.monitor ? await readProbe(core.monitor) : undefined;
      if (resized && offline) {
        expect(offline.pid).toBe(resized.pid);
        expect(offline.keys).toBe("610d7a");
      }
    });
    await expect
      .poll(async () => (await environments())[0]?.online, { timeout: 15_000 })
      .toBe(true);
    await expect(transport).toHaveCount(0, { timeout: 45_000 });
    await expect.poll(() => remoteScreen(canvas)).toContain("KEYS[610d7a]");
    await expect(page.getByRole("button", { name: "Take control", exact: true })).toHaveCount(0);
    await expect(page.locator('[data-slot="pane-grid"]')).toBeVisible();
    // After recovery, same process and no replayed keys; reconnecting pane re-takes dimensions (ADR-0016), so grid is not compared.
    if (core.monitor && offline) {
      const { pid, keys } = await readProbe(core.monitor);
      expect({ pid, keys }).toEqual({ pid: offline.pid, keys: offline.keys });
    }

    const firstFlight = relay.flights.find(({ firstFlight }) => firstFlight)?.firstFlight;
    if (!firstFlight) throw new Error("Missing Secure channel first flight.");
    expect(relay.captured.length).toBeGreaterThan(0);
    const captured = Buffer.concat(relay.captured);
    for (const plaintext of ["KEYS[", "S0VZU1s", "relay-probe"]) {
      expect(captured.indexOf(plaintext)).toBe(-1);
    }

    // Trusted device reopens later: connects directly with its device key without requesting another grant.
    await page
      .getByLabel("Footer")
      .getByRole("link", { name: /^Settings/ })
      .click();
    await page.locator('[data-slot="settings-account-card"]').click();
    await page.getByRole("button", { name: "Sign out of this computer" }).click();
    await expect(page.getByRole("heading", { name: "Signed out of this computer" })).toBeVisible();
    await page.getByRole("button", { name: "Reconnect" }).click();
    await expect(page.getByRole("tablist")).toBeVisible();
    await page.goto(terminalUrl);
    await waitForProbe(page);
    await expect.poll(remoteScreen).toContain("KEYS[610d7a]");
    expect(grantRequests).toBe(1);

    // Anonymous deep links redirect to sign-in without exposing the terminal.
    const deepLink = new URL(terminalUrl);
    const coreId = /^\/computers\/[^/]+\/terminals\/([^/]+)\/t7$/.exec(deepLink.pathname)?.[1];
    expect(coreId).toBeTruthy();
    const anonymous = await browser.newPage();
    try {
      await anonymous.goto(deepLink.href);
      await expect(anonymous.getByRole("heading", { name: "Sign in to Sigo" })).toBeVisible();
      expect(new URL(anonymous.url()).pathname).toBe("/login");
      expect(redirectOf(anonymous.url(), deepLink.origin)).toEqual(placeOf(deepLink.href));
      await expect(anonymous.locator("canvas")).toHaveCount(0);
      expect((await environmentRequest(linked.target, "/api/terminals")).status).toBe(401);
    } finally {
      await anonymous.close();
    }
    // Environment id is a path segment: an invalid id redirects to "My computers" instead of being treated as a stale terminal link.
    const badComputer = new URL(deepLink);
    badComputer.pathname = "/computers/missing-environment";
    await page.goto(badComputer.href);
    await expect(page.getByRole("heading", { name: "My computers" })).toBeVisible();
    expect(new URL(page.url()).pathname).toBe("/");
    // Validly formatted environment id not in this account (user stories 8, 9): explains the computer is not in the account and returns to "My computers" without a blank screen.
    const strangerComputer = new URL(deepLink);
    strangerComputer.pathname = "/computers/0a9b8c7d-6e5f-4a3b-8c2d-1e0f9a8b7c6d";
    await page.goto(strangerComputer.href);
    await expect(page.getByRole("heading", { name: "Could not open this computer" })).toBeVisible({
      timeout: 20_000,
    });
    await expect(page.getByText("This computer is not in your account")).toBeVisible();
    await expect(page.locator("canvas")).toHaveCount(0);
    await page.getByRole("link", { name: "Back to My computers" }).click();
    await expect(page.getByRole("heading", { name: "My computers" })).toBeVisible();
    expect(new URL(page.url()).pathname).toBe("/");
    await page.goto(terminalUrl);
    await waitForProbe(page);
    await expect.poll(remoteScreen).toContain("KEYS[610d7a]");
    expect(grantRequests).toBe(1);

    // Tamper with the environment greeting forwarded by Relay: handshake fails and terminals remain hidden.
    const tampered = await untrusted.newPage();
    await signInAs(tampered, service, account.sessionToken);
    const corrupt = await shapeSecureInboxRelay(service.relayOrigin, 0, false, {
      corruptServerFirstFrame: true,
    });
    proxies.push(corrupt);
    await useRelayProxy(tampered, service.origin, corrupt);
    await tampered.goto(remoteHref.href);
    await expect(
      tampered.getByRole("heading", { name: "Could not reach this computer" }),
    ).toBeVisible();
    await expect(tampered.locator("canvas")).toHaveCount(0);

    // Replay old request ciphertext on a new handshake: environment must reject it.
    const replayed = await browser.newContext();
    try {
      const device = await replayed.newPage();
      await signInAs(device, service, account.sessionToken);
      const replay = await shapeSecureInboxRelay(service.relayOrigin, 0, false, {
        clientFirstFrame: firstFlight,
      });
      proxies.push(replay);
      await useRelayProxy(device, service.origin, replay);
      await device.goto(remoteHref.href);
      await expect(
        device.getByRole("heading", { name: "Could not reach this computer" }),
      ).toBeVisible();
    } finally {
      await replayed.close();
    }

    // After local revocation, the remote browser loses access immediately and the account can no longer delegate grants for it.
    await direct
      .getByLabel("Footer")
      .getByRole("link", { name: /^Settings/ })
      .click();
    await direct.locator('[data-slot="settings-account-card"]').click();
    await direct.getByRole("button", { name: "Revoke", exact: true }).click();
    await direct
      .getByRole("alertdialog", { name: /^Revoke / })
      .getByRole("button", { name: "Revoke device" })
      .click();
    await expect(page.getByRole("heading", { name: "Could not open this computer" })).toBeVisible();
    await expect(page.getByText("revoked on this computer")).toBeVisible();
    await expect(page.locator("canvas")).toHaveCount(0);
    await page.getByRole("button", { name: "Reconnect" }).click();
    await expect(page.getByText("revoked on this computer")).toBeVisible();
    // Settings overlay sits over the terminal page: closing it and returning to the workbench to reopen the terminal shows the current screen.
    await direct.getByRole("button", { name: "Close settings" }).click();
    await direct.goto(direct.url().replace(/\/terminals\/[^?]*/, ""));
    await direct.getByRole("link", { name: "relay-probe" }).click();
    await waitForProbe(direct);
    await expect.poll(directScreen).toContain("KEYS[610d7a]");
  } finally {
    await Promise.allSettled([
      other.close(),
      untrusted.close(),
      linked?.dispose(),
      core?.stop(),
      ...proxies.map((proxy) => proxy.close()),
    ]);
    rmSync(root, { recursive: true, force: true });
  }
});
