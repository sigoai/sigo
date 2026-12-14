import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";

import { expect, test, type Page } from "@playwright/test";

import { createTestAccount, type TestAccount } from "../../apps/server/test/accounts.ts";
import { signInAs, startAccountSite, type AccountSite } from "./account-fixture.ts";
import { captureScreen, startCore } from "./core-fixture.ts";
import {
  commitGrant,
  createDevice,
  environmentRequest,
  openTestChannel,
  proveDevice,
  proveGrant,
  type EnvironmentTarget,
  type TestDevice,
} from "./environment-client.ts";
import { runHostDaemon, runDevices, runDevicesAsync, runLogin } from "./host-daemon-fixture.ts";

// Seam 2: Real Host daemon (linked to account via `sigo login`) + isolated core (real core when SIGO_TEST_HC is set, else protocol fixture)
// + local Worker. After a new device joins via an account-delegated grant, both the local environment and trusted Web see "new device connected";
// both "Not me, revoke" and `sigo devices revoke` disconnect that device's session immediately and remove its push registration.

test.describe.configure({ mode: "serial" });
test.setTimeout(90_000);

let root: string;
let site: AccountSite;
let core: Awaited<ReturnType<typeof startCore>>;
let hostDaemon: ReturnType<typeof runHostDaemon>;
let env: NodeJS.ProcessEnv;
let owner: TestAccount;
let target: EnvironmentTarget;
let remoteHref: string;
let trusted: Page;

async function accountToken(account: TestAccount) {
  const response = await site.service.fetch("/api/auth/token", {
    headers: { Authorization: `Bearer ${account.sessionToken}` },
  });
  return ((await response.json()) as { token: string }).token;
}

/** Simulate phone or tablet: request a delegated grant from Relay, present it in the tunnel with device name and kind, and get an AccessSession. */
async function joinAs(device: TestDevice, label: { name: string; kind: string }) {
  const response = await site.service.fetch(
    `/v1/account/environments/${target.environmentId}/grant`,
    {
      method: "POST",
      headers: {
        Authorization: `Bearer ${owner.sessionToken}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ key: device.key }),
    },
  );
  const { grant } = (await response.json()) as { grant: string };
  const proof = await proveGrant(target, device);
  return environmentRequest(target, "/api/grant", { ...proof, grant, device: label });
}

function newDeviceNotice(page: Page, name: string) {
  return page
    .getByRole("status")
    .filter({ hasText: `${name} just connected to this computer through your account` });
}

function pushRegistrations() {
  const db = new DatabaseSync(join(root, "state", "notifications.sqlite"), {
    readOnly: true,
    // Host daemon's push loop may be writing: wait for lock release rather than failing.
    timeout: 5000,
  });
  try {
    return db.prepare("SELECT count(*) AS count FROM registrations").get()?.count;
  } finally {
    db.close();
  }
}

test.beforeAll(async ({ browser }) => {
  // Real core socket paths have a length limit, so use a short /tmp root directory.
  root = mkdtempSync("/tmp/hb-nd-");
  core = await startCore(join(root, "core"), "device-probe");
  site = await startAccountSite({ persistRoot: join(root, "service") });
  owner = await createTestAccount(await site.service.d1(), { name: "ada" });
  env = {
    ...process.env,
    HOME: root,
    SIGO_STATE_DIR: join(root, "state"),
    SIGO_SERVICE_ORIGIN: site.service.origin.origin,
  };
  delete env.SIGO_RELAY_ORIGIN;
  trusted = await browser.newPage();
  await signInAs(trusted, site.service, owner.sessionToken);
  const login = runLogin(env);
  await trusted.goto((await login.verification).href);
  await trusted.getByRole("button", { name: "Confirm sign-in" }).click();
  const linked = await login.exit;
  expect(linked.code, linked.output).toBe(0);

  hostDaemon = runHostDaemon({ ...env, HC_SOCKET: core.socketPath, SIGO_PORT: "0" });
  await hostDaemon.origin;
  let environment: { id: string; publicKey: string } | undefined;
  await expect(async () => {
    const response = await site.service.fetch("/v1/account/environments", {
      headers: { Authorization: `Bearer ${owner.sessionToken}` },
    });
    const body = (await response.json()) as {
      environments: { id: string; publicKey: string; online: boolean }[];
    };
    expect(body.environments[0]?.online).toBe(true);
    environment = body.environments[0];
  }).toPass({ timeout: 20_000 });
  if (!environment) throw new Error("Missing environment.");
  target = {
    relay: site.service.relayOrigin,
    webOrigin: site.service.webOrigin,
    environmentId: environment.id,
    pin: environment.publicKey,
    accountToken: await accountToken(owner),
    account: { service: site.service.origin, session: owner.sessionToken },
  };
  const href = new URL(site.entry);
  href.pathname = `/computers/${environment.id}`;
  remoteHref = href.href;

  // First trusted device: open the computer via account and join through grant.
  await trusted.goto(remoteHref);
  await expect(trusted.getByRole("link", { name: "device-probe" })).toBeVisible();
});

test.afterAll(async () => {
  await Promise.all([hostDaemon?.stop(), site?.dispose(), core?.stop()]);
  if (root) rmSync(root, { recursive: true, force: true });
});

test("new device triggers local and Web notices; Not me, revoke terminates session and removes push registration", async () => {
  const phone = await createDevice();
  const joined = await joinAs(phone, { name: "Pixel 8", kind: "phone" });
  expect(joined.status).toBe(200);
  const session = joined.session ?? null;
  const register = await environmentRequest(
    target,
    "/api/push/register",
    {
      ...(await proveDevice(target, phone, "push-register", session)),
      registration: crypto.randomUUID(),
      encryptionKey: Buffer.alloc(32, 7).toString("base64"),
      token: "ExpoPushToken[new-device]",
      platform: "ios",
    },
    session,
  );
  expect(register.status).toBe(200);
  expect(pushRegistrations()).toBe(1);

  // Local daemon logs notice and revoke command.
  await expect.poll(() => hostDaemon.output()).toContain("New device connected: Pixel 8");

  const notice = newDeviceNotice(trusted, "Pixel 8");
  await expect(notice).toBeVisible({ timeout: 15_000 });
  await notice.getByRole("button", { name: "Not me, revoke" }).click();
  await expect(notice).toHaveCount(0);

  if (!session) throw new Error("Missing approved device channel.");
  await session.closed;
  await expect.poll(pushRegistrations).toBe(0);
  // An enrollment attempt after revocation is denied at the authenticated handshake.
  const { commitment } = await commitGrant(phone);
  const reopened = await openTestChannel(target, phone, commitment);
  expect(reopened.status.status).toBe("revoked");
  await reopened.session.closed;
});

test("That's me dismisses notice; device list shows name, type, added method, and last active", async () => {
  const tablet = await createDevice();
  const joined = await joinAs(tablet, { name: "iPad Air", kind: "tablet" });
  expect(joined.status).toBe(200);
  if (!joined.session) throw new Error("Missing approved device channel.");
  const notice = newDeviceNotice(trusted, "iPad Air");
  await expect(notice).toBeVisible({ timeout: 15_000 });
  await expect(
    trusted.getByLabel("Footer").getByRole("link", { name: /^Settings/ }),
  ).toHaveAccessibleName(/1 pending device notice/);
  await notice.getByRole("button", { name: "That's me", exact: true }).click();
  await expect(notice).toHaveCount(0);
  await trusted.reload();
  await expect(trusted.getByRole("link", { name: "device-probe" })).toBeVisible();
  await expect(newDeviceNotice(trusted, "iPad Air")).toHaveCount(0);

  await trusted
    .getByLabel("Footer")
    .getByRole("link", { name: /^Settings/ })
    .click();
  await trusted.locator('[data-slot="settings-account-card"]').click();
  const list = trusted.getByRole("region", { name: "Devices that can access this computer" });
  const row = list.getByRole("listitem", { name: "iPad Air" });
  await expect(row).toContainText("Tablet");
  await expect(row).toContainText("Account sign-in · ");
  await expect(row).toContainText("Online");
  joined.session.close();
  await joined.session.closed;
  await trusted.reload();
  await expect(row).toContainText("just now");
  await expect(row.getByRole("button", { name: "Revoke", exact: true })).toBeVisible();
  await expect(list.getByRole("listitem", { name: "Pixel 8" })).toHaveCount(0);
  // Current browser is labeled "This browser" and cannot revoke itself.
  const self = list.getByRole("listitem").filter({ hasText: "This browser" });
  await expect(self).toContainText("Browser");
  await expect(self.getByRole("button", { name: "Revoke", exact: true })).toHaveCount(0);
  await trusted.getByRole("button", { name: "Close settings" }).click();
});

test("sigo devices lists, confirms, and revokes devices; revoking disconnects browser terminal stream immediately", async ({
  browser,
}) => {
  const context = await browser.newContext();
  try {
    const other = await context.newPage();
    const screen = await captureScreen(other);
    await signInAs(other, site.service, owner.sessionToken);
    await other.goto(remoteHref);
    await other.getByRole("link", { name: "device-probe" }).click();
    await expect.poll(screen).toContain("KEYS[]");

    const listed = runDevices(env);
    expect(listed.code, listed.output).toBe(0);
    expect(listed.output).toContain("Devices that can access this computer (3):");
    expect(listed.output).toMatch(/iPad Air\s+tablet\s+Account sign-in · /);
    expect(listed.output).not.toContain("Pixel 8");
    // Ordered by join time: the last browser row is the newly connected one, still unconfirmed.
    const browsers = [...listed.output.matchAll(/^\s*([0-9a-f]{12})\s.*browser.*$/gm)];
    const latest = browsers.at(-1);
    const first = browsers.at(0);
    if (!latest?.[1] || !first?.[1] || browsers.length !== 2) throw new Error(listed.output);
    expect(latest[0]).toContain("New device, unconfirmed");

    const confirmed = await runDevicesAsync(env, "confirm", first[1]);
    expect(confirmed.code, confirmed.output).toBe(0);
    expect(runDevices(env).output).not.toMatch(new RegExp(`${first[1]}.*New device, unconfirmed`));

    const missing = await runDevicesAsync(env, "revoke", "ffffffff");
    expect(missing.code, missing.output).toBe(1);
    expect(missing.output).toContain("No device matching");
    const revoked = await runDevicesAsync(env, "revoke", latest[1].slice(0, 8));
    expect(revoked.code, revoked.output).toBe(0);
    expect(revoked.output).toContain("Revoked");
    await expect(other.locator("canvas")).toHaveCount(0, { timeout: 5_000 });
    await expect(
      other.getByRole("heading", { name: "Could not open this computer" }),
    ).toBeVisible();
    await expect(other.getByText("revoked on this computer")).toBeVisible();
    expect(runDevices(env).output).toContain("Devices that can access this computer (2):");

    // Other trusted devices remain unaffected.
    await trusted.getByRole("link", { name: "device-probe" }).click();
    // Single canvas (ADR-0028): besides the stage canvas, the pane has its own placeholder canvas; check the Terminal screen canvas.
    await expect(
      trusted.getByRole("region", { name: "Terminal screen" }).locator("canvas"),
    ).toBeVisible();
  } finally {
    await context.close();
  }
});
