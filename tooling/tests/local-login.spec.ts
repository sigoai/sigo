import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";

import { expect, test, type Page } from "@playwright/test";

import { fakeGitHub } from "../../apps/server/test/fake-github.ts";
import { routeGitHub, signInAs, startAccountSite } from "./account-fixture.ts";
import { captureScreen, cleanUp, startCore } from "./core-fixture.ts";
import { runHostDaemon, runLogin } from "./host-daemon-fixture.ts";
import { shapeSecureInboxRelay, useRelayProxy } from "./secure-inbox-relay-proxy.ts";
import { seedTerminalKeyboardCalibration } from "./terminal-keyboard-fixture.ts";

// SIGO-163: Local workbench page signs in to an Account, opens another computer under that Account
// via the Web Relay client, and links this computer to the Account using a device code in-page.
// Both computers run real `sigo start` (separate state dirs and cores), Account Service and Relay run
// as a local Worker, and GitHub is mocked by fakeGitHub. Assert external outcomes: page accessible names,
// Service's "My computers", browser requests and WebSockets, and probe keys.

test.setTimeout(180_000);

function hostDaemonEnv(root: string, name: string, socket: string, service?: URL) {
  const env: NodeJS.ProcessEnv = {
    PATH: process.env.PATH,
    HOME: root,
    SIGO_STATE_DIR: join(root, name),
    HC_SOCKET: socket,
    SIGO_PORT: "0",
    XDG_RUNTIME_DIR: root,
    XDG_CONFIG_HOME: root,
    XDG_STATE_HOME: root,
    XDG_DATA_HOME: root,
    XDG_CACHE_HOME: root,
  };
  if (service) env.SIGO_SERVICE_ORIGIN = service.origin;
  return env;
}

async function printedUrl(hostDaemon: ReturnType<typeof runHostDaemon>) {
  const origin = await hostDaemon.origin;
  let url: URL | undefined;
  await expect
    .poll(() => {
      const match = new RegExp(`^(${origin}/\\?token=\\S+)$`, "m").exec(hostDaemon.output());
      url = match?.[1] ? new URL(match[1]) : undefined;
      return url;
    })
    .toBeDefined();
  return url!;
}

/** Account Bearer stored in the page (same key location as after Web sign-in). */
function pageBearer(page: Page, service: URL) {
  return page.evaluate((key) => localStorage.getItem(key), `sigo-account:${service.origin}`);
}

test("local page signs in, opens remote computer over relay, keeps local direct, and links account with device code", async ({
  page,
  browser,
}) => {
  const root = mkdtempSync("/tmp/hb-ll-");
  const github = fakeGitHub();
  const site = await startAccountSite({ github });
  const service = site.service.origin;
  const local = await startCore(join(root, "core-a"), "local-probe");
  const remote = await startCore(join(root, "core-b"), "remote-probe");
  const hostDaemonA = runHostDaemon(hostDaemonEnv(root, "state-a", local.socketPath));
  const envB = hostDaemonEnv(root, "state-b", remote.socketPath, service);
  let hostDaemonB: ReturnType<typeof runHostDaemon> | undefined;
  const hosted = await browser.newPage();
  const relay = await shapeSecureInboxRelay(site.service.relayOrigin, 0);
  try {
    // Outbound browser connections: local computer must only use same-origin `/api`, and Relay WebSocket must only open to the other computer.
    await useRelayProxy(page, service, relay);
    const localApi: string[] = [];
    page.on("request", (request) => {
      const url = new URL(request.url());
      if (url.pathname.startsWith("/api/") && url.origin !== service.origin)
        localApi.push(`${url.origin}${url.pathname}`);
    });

    // 1. Open the local page (this computer is not linked to an Account yet; query includes target Service), then sign in from "Account and devices".
    const url = await printedUrl(hostDaemonA);
    url.searchParams.set("service", service.origin);
    await page.goto(url.href);
    await expect(page.getByRole("navigation", { name: "Bots, Spaces and Inbox" })).toBeVisible({
      timeout: 20_000,
    });
    const localPath = new URL(page.url()).pathname;
    const localId = /^\/computers\/([^/]+)$/.exec(localPath)?.[1];
    expect(localId).toBeTruthy();
    await routeGitHub(page, github);
    await page.getByRole("link", { name: /Account and devices/ }).click();
    await expect(page.getByRole("heading", { name: "Sign in to Sigo" })).toBeVisible();
    await page.getByRole("button", { name: "Continue with GitHub" }).click();
    // OAuth returns to the local origin and restores Account and devices.
    await expect(page.getByRole("heading", { name: "Account and devices" })).toBeVisible({
      timeout: 20_000,
    });
    expect(new URL(page.url()).origin).toBe(url.origin);
    await expect(page.getByRole("region", { name: "Account" })).toContainText("Ada Lovelace");
    const bearer = await pageBearer(page, service);
    expect(bearer).toBeTruthy();

    // 2. Link the second computer via `sigo login` and start Host daemon.
    await signInAs(hosted, site.service, bearer!);
    const login = runLogin(envB);
    await hosted.goto((await login.verification).href);
    await hosted.getByRole("button", { name: "Confirm sign-in" }).click();
    const linked = await login.exit;
    expect(linked.code, linked.output).toBe(0);
    hostDaemonB = runHostDaemon(envB);
    await hostDaemonB.origin;
    const environments = async () => {
      const response = await site.service.fetch("/v1/account/environments", {
        headers: { Authorization: `Bearer ${bearer}` },
      });
      return ((await response.json()) as { environments: { id: string; online: boolean }[] })
        .environments;
    };
    let remoteId = "";
    await expect(async () => {
      const [first] = await environments();
      expect(first?.online).toBe(true);
      remoteId = first!.id;
    }).toPass({ timeout: 20_000 });

    // 3. Link this computer in-page via device code.
    await page.getByRole("button", { name: "Link this computer to account" }).click();
    await expect(page.getByLabel("Device code")).toHaveText(/^[A-Z0-9]{4}-[A-Z0-9]{4}$/);
    await page.getByRole("button", { name: "Confirm link to account" }).click();
    await expect(page.getByText("This computer is linked to this account")).toBeVisible({
      timeout: 20_000,
    });
    await expect(async () => {
      const listed = await environments();
      expect(listed.find(({ id }) => id === localId)?.online).toBe(true);
    }).toPass({ timeout: 20_000 });
    // Hosted Web "My computers" shows both online computers.
    await hosted.goto(site.entry);
    await expect(hosted.getByRole("link", { name: /Open/ })).toHaveCount(2, { timeout: 20_000 });

    // 4. Return to the local workbench: sidebar groups Spaces by computer, and the other computer is read via Relay as online.
    await page.goto(new URL(localPath, url.origin).href);
    const groups = page.locator('[data-slot="computer-spaces"]');
    await expect(groups).toHaveCount(2, { timeout: 30_000 });
    await expect(groups.nth(1)).toHaveAttribute("data-status", "online", { timeout: 30_000 });
    await expect(page.getByRole("link", { name: "local-probe" })).toBeVisible();

    // 5. Open a Terminal on the other computer: probe receives no bytes while Observing; first input takes control.
    const screen = await captureScreen(page);
    await seedTerminalKeyboardCalibration(page, url.origin);
    await page.goto(new URL(`/computers/${remoteId}`, url.origin).href);
    await page.getByRole("link", { name: "remote-probe" }).click();
    await expect.poll(screen, { timeout: 20_000 }).toContain("KEYS[]");
    expect((await remote.probe()).keys).toBe("");
    const output = page.getByRole("region", { name: "Terminal screen" });
    await output.press("Enter");
    await page.keyboard.type("B");
    await expect.poll(async () => (await remote.probe()).keys).toBe("42");
    expect((await local.probe()).keys).toBe("");

    // 6. Local topics use the loopback owner channel. Only the other Computer uses Relay.
    expect(localApi).toContain(`${url.origin}/api/protocol/hello`);
    expect(localApi).not.toContain(`${url.origin}/api/environment/stream`);
    expect(relay.flights.length).toBeGreaterThan(0);
    expect(new Set(relay.flights.map(({ environmentId }) => environmentId))).toEqual(
      new Set([remoteId]),
    );
  } finally {
    await cleanUp(
      () => hosted.close(),
      () => relay.close(),
      () => hostDaemonA.stop(),
      async () => hostDaemonB?.stop(),
      () => local.stop(),
      () => remote.stop(),
      () => site.dispose(),
      () => rmSync(root, { recursive: true, force: true }),
    );
  }
});
