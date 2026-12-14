import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";

import { expect, test } from "@playwright/test";

import { pageAccessSession } from "./api-probe.ts";
import { cleanUp, startCore } from "./core-fixture.ts";
import { createDevice, environmentRequest, proveDevice } from "./environment-client.ts";
import { startLinkedEnvironment, type LinkedEnvironment } from "./linked-environment.ts";

// Device onboarding: the account owner's browser opens the computer via Relay, uses a delegated grant once to become a Trusted device,
// and then reads the isolated core's directory using its device key. Host daemon no longer serves a local page or pairing endpoint;
// someone else's AccessSession cannot substitute for a device key.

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

    // Host daemon local listener (ADR-0014): the page is the Local workbench, and direct local API calls require the Local owner cookie;
    // requests without the cookie (including device onboarding endpoints) receive 403. Trusted devices enter only via the Relay tunnel; no local pairing endpoint exists.
    const local = await linked.hostDaemon.origin;
    expect((await fetch(local)).status).toBe(200);
    for (const path of ["/api/terminals", "/api/connect", "/api/challenge"]) {
      const unauthenticated = await fetch(`${local}${path}`, {
        method: "POST",
        headers: { Origin: local, "Content-Type": "application/json" },
        body: "{}",
      });
      expect(unauthenticated.status, path).toBe(403);
    }
    expect(
      (
        await fetch(`${local}/api/pair`, {
          method: "POST",
          headers: { Origin: local, "Content-Type": "application/json" },
          body: "{}",
        })
      ).status,
    ).toBe(403);

    // Untrusted devices connecting with a key are rejected and cannot bypass the grant.
    const stranger = await createDevice();
    expect(
      (
        await environmentRequest(
          target,
          "/api/connect",
          await proveDevice(target, stranger, "connect"),
        )
      ).status,
    ).toBe(401);

    let grants = 0;
    page.on("request", (request) => {
      if (request.method() === "POST" && new URL(request.url()).pathname.endsWith("/grant"))
        grants++;
    });
    await linked.signIn(page);
    await page.goto(linked.remoteHref);
    // The sidebar lists this computer's terminals, linking to their addresses.
    await expect(page.getByRole("link", { name, exact: true })).toHaveAttribute(
      "href",
      /\/terminals\/[^/]+\/t7\?/,
    );
    expect(grants).toBe(1);
    await page.reload();
    await expect(page.getByRole("link", { name, exact: true })).toBeVisible();
    expect(grants).toBe(1);

    // Having this browser's AccessSession is still not enough: session-scoped requests also require a device-key signature.
    const session = (await pageAccessSession(page)) ?? null;
    expect(session).toMatch(/^[A-Za-z0-9_-]{43}$/);
    const forged = await environmentRequest(
      target,
      "/api/terminals",
      await proveDevice(target, stranger, "directory", session),
      session,
    );
    expect(forged.status).toBe(403);

    // Another unauthenticated browser opening the same URL cannot see terminals: the environment workbench is a protected route and redirects to login.
    const anonymous = await other.newPage();
    await anonymous.goto(linked.remoteHref);
    await expect(anonymous.getByRole("heading", { name: "Sign in to Sigo" })).toBeVisible();
    // Login page carries the original URL (path + search) and returns to this computer's workbench after sign-in.
    const login = new URL(anonymous.url());
    expect(login.pathname).toBe("/login");
    const back = new URL(login.searchParams.get("redirect") ?? "", login.origin);
    const opened = new URL(linked.remoteHref);
    expect({ pathname: back.pathname, search: Object.fromEntries(back.searchParams) }).toEqual({
      pathname: opened.pathname,
      search: Object.fromEntries(opened.searchParams),
    });
    await expect(anonymous.getByRole("link", { name, exact: true })).toHaveCount(0);

    // After signing out, the session is invalidated; reconnecting uses the device key directly without requesting a new grant.
    await page
      .getByLabel("Footer")
      .getByRole("link", { name: /^Settings/ })
      .click();
    await page.locator('[data-slot="settings-account-card"]').click();
    await page.getByRole("button", { name: "Sign out of this computer" }).click();
    await expect(page.getByRole("heading", { name: "Signed out of this computer" })).toBeVisible();
    const challenge = await environmentRequest(
      target,
      "/api/challenge",
      { purpose: "directory" },
      session,
    );
    expect(challenge.status).toBe(401);
    // After sign-out, settings close and the workbench offers "Reconnect"; once reconnected, the sidebar lists terminals directly.
    await page.getByRole("button", { name: "Reconnect" }).click();
    await expect(page.getByRole("link", { name, exact: true })).toBeVisible();
    expect(grants).toBe(1);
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
