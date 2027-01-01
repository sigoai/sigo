import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";

import { expect, test } from "@playwright/test";

import { cleanUp, startCore } from "./core-fixture.ts";
import {
  createDevice,
  environmentRequest,
  proveDevice,
  readTestDeviceTrust,
} from "./environment-client.ts";
import { startLinkedEnvironment, type LinkedEnvironment } from "./linked-environment.ts";
import { openSettings } from "./web-shell-page.ts";

// Device onboarding: the account owner's browser opens the computer via Relay, uses a delegated grant once to become a Trusted device,
// and then reads the isolated core's directory using its device key. Host daemon no longer serves a local page or pairing endpoint;
// another device on the same account needs its own trust decision.

test("账号设备经代签 grant 接入一次，之后凭设备钥读取隔离 core 的目录", async ({
  page,
  browser,
}) => {
  test.setTimeout(90_000);
  const root = mkdtempSync("/tmp/hb-pair-");
  const name = "sigo-directory-probe";
  let core: Awaited<ReturnType<typeof startCore>> | undefined;
  let other: Awaited<ReturnType<typeof browser.newContext>> | undefined;
  let linked: LinkedEnvironment | undefined;
  try {
    // The shared core fixture owns socket errors and disconnects during Host daemon shutdown.
    core = await startCore(join(root, "core"), name);
    other = await browser.newContext();
    linked = await startLinkedEnvironment({ browser, root, coreSocket: core.socketPath });
    const { target } = linked;

    // Host daemon communicates locally only over its Unix domain socket (`daemon.sock`, ADR-0087 §8);
    // no loopback HTTP listener exists. Trusted devices enter only via the Relay tunnel.
    const localSocket = await linked.hostDaemon.origin;
    expect(localSocket).toMatch(/daemon\.sock$/);

    // Untrusted devices connecting with a key are rejected and cannot bypass the grant.
    const stranger = await createDevice();
    expect(await readTestDeviceTrust(target, stranger)).toBe("untrusted");

    let grants = 0;
    page.on("request", (request) => {
      if (request.method() === "POST" && new URL(request.url()).pathname.endsWith("/grant"))
        grants++;
    });
    await linked.signIn(page);
    await page.goto(linked.remoteHref);
    const connectedSurface = page.locator('[data-slot="computer-surface"][data-connected="true"]');
    await expect(connectedSurface).toBeVisible({ timeout: 15_000 });
    expect(grants).toBe(1);
    await page.reload();
    await expect(connectedSurface).toBeVisible({ timeout: 15_000 });
    expect(grants).toBe(1);

    // An account member on a different device cannot access the trusted browser's directory.
    const untrusted = await proveDevice(target, stranger, "directory");
    expect((await environmentRequest(target, "/api/terminals", untrusted)).status).toBe(401);

    // Another unauthenticated browser opening the same URL cannot connect: the computer route redirects to login.
    const anonymous = await other.newPage();
    await anonymous.goto(linked.remoteHref);
    await expect(anonymous.getByRole("heading", { name: "Sign in to Sigo" })).toBeVisible();
    // Login page carries the original URL (path + search) and returns to this computer after sign-in.
    const login = new URL(anonymous.url());
    expect(login.pathname).toBe("/login");
    const back = new URL(login.searchParams.get("redirect") ?? "", login.origin);
    const opened = new URL(linked.remoteHref);
    expect({ pathname: back.pathname, search: Object.fromEntries(back.searchParams) }).toEqual({
      pathname: opened.pathname,
      search: Object.fromEntries(opened.searchParams),
    });
    await expect(anonymous.locator('[data-slot="computer-surface"]')).toHaveCount(0);

    // After signing out, the session is invalidated; reconnecting uses the device key directly without requesting a new grant.
    await openSettings(page);
    const settings = page.getByRole("dialog", { name: "Settings" });
    await settings.getByRole("link", { name: "Devices" }).click();
    await settings.getByRole("listitem").getByRole("button").click();
    await settings.getByRole("button", { name: "Sign out", exact: true }).click();
    await expect(settings.getByText(/^Signed out of /)).toBeVisible();
    await settings.getByRole("button", { name: "Close Settings" }).click();
    await expect(page.getByRole("heading", { name: "Signed out of this computer" })).toBeVisible();
    // Reconnecting uses the existing device key.
    await page.getByRole("button", { name: "Reconnect" }).click();
    await expect(connectedSurface).toBeVisible({ timeout: 15_000 });
    expect(grants).toBe(1);

    // Reopening Devices immediately must read the new session, even while the old result is fresh.
    await openSettings(page);
    await settings.getByRole("link", { name: "Devices" }).click();
    await settings.getByRole("listitem").getByRole("button").click();
    await expect(settings.getByText("This browser", { exact: true })).toBeVisible();
    await expect(settings.getByText(/^Signed out of /)).toHaveCount(0);
  } finally {
    await cleanUp(
      () => other?.close(),
      async () => {
        await cleanUp(
          () => linked?.dispose(),
          () => core?.stop(),
        );
        rmSync(root, { recursive: true, force: true });
      },
    );
  }
});
