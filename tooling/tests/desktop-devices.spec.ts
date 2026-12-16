import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { hostname } from "node:os";
import { join } from "node:path";

import { expect, test, type ElectronApplication, type Page } from "@playwright/test";

import { createEnvironment, link } from "../../apps/server/test/environments.ts";
import { fakeGitHub } from "../../apps/server/test/fake-github.ts";
import { routeGitHub, startAccountSite, type AccountSite } from "./account-fixture.ts";
import { startCore } from "./core-fixture.ts";
import { launchDesktop, signInDesktop } from "./desktop-fixture.ts";
import {
  createDevice,
  environmentRequest,
  openTestChannel,
  proveGrant,
  verificationCode,
  type EnvironmentTarget,
  type TestDevice,
} from "./environment-client.ts";
import { runDevices } from "./host-daemon-fixture.ts";

// Seam 2/3: Desktop "Account and devices" page (DeskDevices board). After desktop sign-in, the managed Host daemon connects to the local Worker relay;
// new devices are added by the test over the relay tunnel using account-signed grants. "It's me", revoke, approve, deny, and toggles on the page
// are routed through the main process to the local Host daemon; the toggle only writes locally to the environment (verified independently with the local CLI), changing subsequent grant behavior.

let site: AccountSite | undefined;
let root: string | undefined;
let app: ElectronApplication | undefined;
let core: Awaited<ReturnType<typeof startCore>> | undefined;

test.afterEach(async () => {
  await app?.close();
  await site?.dispose();
  await core?.stop();
  if (root) rmSync(root, { recursive: true, force: true });
  app = undefined;
  core = undefined;
  site = undefined;
  root = undefined;
});

/** Sign into Web with the same GitHub account and extract its Bearer token (stored in localStorage by Web). */
async function webSession(page: Page, github: ReturnType<typeof fakeGitHub>, entry: string) {
  await routeGitHub(page, github);
  await page.goto(entry);
  await page.getByRole("button", { name: "Continue with GitHub" }).click();
  await expect(page.getByRole("listitem", { name: hostname() })).toContainText("Online", {
    timeout: 20_000,
  });
  return page.evaluate(() => {
    for (let index = 0; index < localStorage.length; index++) {
      const key = localStorage.key(index);
      if (key?.startsWith("sigo-account:")) return localStorage.getItem(key) ?? "";
    }
    return "";
  });
}

test("desktop Account and devices: account and computers, new device notice, approval with verification code, revoke, local-only toggle, sign out @desktop", async ({
  page,
}) => {
  test.skip(process.env.SIGO_TEST_DESKTOP !== "1", "需要可运行 Electron 的图形会话。");
  test.setTimeout(120_000);
  root = mkdtempSync("/tmp/hbdv-");
  mkdirSync(join(root, "herdr-core"), { mode: 0o700 });
  core = await startCore(
    join(root, "core"),
    "devices-probe",
    join(root, "herdr-core", "default.sock"),
  );
  const github = fakeGitHub();
  site = await startAccountSite({ github });
  const { service } = site;
  const env = { ...process.env, HOME: root, SIGO_STATE_DIR: join(root, "state") };

  app = await launchDesktop(root, service.origin);
  const window = await app.firstWindow({ timeout: 10_000 });
  await signInDesktop(app, window, service, github);
  await expect(window.getByRole("region", { name: "Account" })).toContainText("Ada Lovelace");

  // Connecting a device via relay requires an account Bearer token to request a grant; obtained after signing into Web with the same account.
  const bearer = await webSession(page, github, site.entry);
  const environments = (await (
    await service.fetch("/v1/account/environments", {
      headers: { Authorization: `Bearer ${bearer}` },
    })
  ).json()) as { quota: number; environments: { id: string; publicKey: string }[] };
  const [environment] = environments.environments;
  if (!environment) throw new Error("Missing environment.");
  const accountToken = (
    (await (
      await service.fetch("/api/auth/token", { headers: { Authorization: `Bearer ${bearer}` } })
    ).json()) as { token: string }
  ).token;
  const target: EnvironmentTarget = {
    relay: service.relayOrigin,
    webOrigin: service.webOrigin,
    environmentId: environment.id,
    pin: environment.publicKey,
    accountToken,
    account: { service: service.origin, session: bearer },
  };
  async function requestAccess(device: TestDevice, label: { name: string; kind: string }) {
    const response = await service.fetch(`/v1/account/environments/${target.environmentId}/grant`, {
      method: "POST",
      headers: { Authorization: `Bearer ${bearer}`, "Content-Type": "application/json" },
      body: JSON.stringify({ key: device.key }),
    });
    expect(response.status).toBe(200);
    const { grant } = (await response.json()) as { grant: string };
    const proof = await proveGrant(target, device);
    const reply = await environmentRequest(target, "/api/grant", {
      ...proof,
      grant,
      device: label,
    });
    return { reply, challenge: proof.challenge, nonce: proof.nonce };
  }

  // Account and devices page.
  await expect(window.getByRole("heading", { name: "My computers" })).toBeVisible();
  const account = window.getByRole("region", { name: "Account" });
  await expect(account).toContainText("Ada Lovelace");
  await expect(account).toContainText("GitHub sign-in");
  await expect(account).toContainText("terminals and conversations end-to-end encrypted");
  const computers = window.getByRole("region", { name: "My computers" });
  await expect(computers).toContainText(
    `1 of ${environments.quota} · phones and browsers don't use a slot`,
  );
  const self = computers.getByRole("listitem", { name: hostname() });
  await expect(self).toContainText("This computer");
  await expect(self).toContainText("Online", { timeout: 20_000 });

  // Default trust: new device triggers notice; "That's me" dismisses it.
  const pixel = await createDevice();
  expect((await requestAccess(pixel, { name: "Pixel 8", kind: "phone" })).reply.status).toBe(200);
  const devices = window.getByRole("region", { name: "Devices that can access this computer" });
  const notice = devices
    .getByRole("status")
    .filter({ hasText: "Pixel 8 just connected to this computer through your account." });
  await expect(notice).toBeVisible({ timeout: 10_000 });
  await notice.getByRole("button", { name: "That's me", exact: true }).click();
  await expect(notice).toHaveCount(0);
  await expect(devices.getByRole("listitem", { name: "Pixel 8" })).toContainText("Account sign-in");
  expect(runDevices(env).output).not.toContain("New device, unconfirmed");

  // Toggle writes locally only.
  const toggle = devices.getByRole("switch", { name: "New-device approval" });
  await expect(toggle).toHaveAttribute("aria-checked", "false");
  await toggle.click();
  await expect(toggle).toHaveAttribute("aria-checked", "true");
  expect(runDevices(env).output).toContain("New-device approval: on");

  // Approve request matching verification code.
  const ipad = await createDevice();
  const asked = await requestAccess(ipad, { name: "iPad Air", kind: "tablet" });
  expect(asked.reply.status).toBe(202);
  const code = await verificationCode(target.pin, ipad.key, asked.challenge, asked.nonce);
  // Pending device notice shows badge on workbench footer Settings entry and Settings Account card.
  await window.getByRole("button", { name: "Close settings" }).click();
  const settings = window.getByLabel("Footer").getByRole("link", { name: /^Settings/ });
  await expect(settings).toHaveAccessibleName(/1 pending device notice/, { timeout: 10_000 });
  await settings.click();
  const accountCard = window.locator('[data-slot="settings-account-card"]');
  await expect(accountCard).toHaveAccessibleName(/1 pending device notice/);
  await accountCard.click();
  const request = devices.getByRole("status").filter({ hasText: "iPad Air requests access" });
  await expect(request).toBeVisible({ timeout: 10_000 });
  await expect(request).toContainText(code);
  await expect(request).toContainText("expires in");
  await request.getByRole("button", { name: "Approve", exact: true }).click();
  await expect(request).toHaveCount(0);
  const session = asked.reply.session ?? null;
  expect((await environmentRequest(target, "/api/approval", {}, session)).body).toEqual({
    state: "approved",
  });
  await expect(devices.getByRole("listitem", { name: "iPad Air" })).toBeVisible();

  // Deny request.
  const intruder = await createDevice();
  const denied = await requestAccess(intruder, { name: "Intruder", kind: "computer" });
  expect(denied.reply.status).toBe(202);
  const intrusion = devices.getByRole("status").filter({ hasText: "Intruder requests access" });
  await intrusion.getByRole("button", { name: "Deny", exact: true }).click();
  await expect(intrusion).toHaveCount(0);
  expect(
    (await environmentRequest(target, "/api/approval", {}, denied.reply.session ?? null)).body,
  ).toEqual({ state: "denied" });

  // Revoke device.
  const ipadRow = devices.getByRole("listitem", { name: "iPad Air" });
  await ipadRow.getByRole("button", { name: "Revoke", exact: true }).click();
  await window
    .getByRole("alertdialog", { name: "Revoke iPad Air?" })
    .getByRole("button", { name: "Revoke device" })
    .click();
  await expect(ipadRow).toHaveCount(0);
  if (!session) throw new Error("Missing approved device channel.");
  await session.closed;
  const revokedChannel = await openTestChannel(target, ipad);
  expect(revokedChannel.status.status).toBe("revoked");
  await revokedChannel.session.closed;
  expect(runDevices(env).output).not.toContain("iPad Air");

  // Toggle off writes locally.
  await toggle.click();
  await expect(toggle).toHaveAttribute("aria-checked", "false");
  expect(runDevices(env).output).toContain("New-device approval: off");

  // Sign out returns to the signed-out Account view and hides Computers and Devices (decision 0080).
  await account.getByRole("button", { name: "Sign out" }).click();
  await expect(account.getByRole("button", { name: "Sign in" })).toBeVisible();
  await expect(computers).toHaveCount(0);
  await expect(devices).toHaveCount(0);

  await window.getByRole("button", { name: "Close settings" }).click();
  await expect(window.getByRole("link", { name: "Account and devices" })).toBeVisible();
});

test("desktop My computers: removes an offline computer after confirming; online and This computer rows offer no Remove @desktop", async ({
  page,
}) => {
  test.skip(
    process.env.SIGO_TEST_DESKTOP !== "1",
    "Needs a graphical session that can run Electron.",
  );
  test.setTimeout(120_000);
  root = mkdtempSync("/tmp/hbdv-");
  mkdirSync(join(root, "herdr-core"), { mode: 0o700 });
  core = await startCore(
    join(root, "core"),
    "devices-probe",
    join(root, "herdr-core", "default.sock"),
  );
  const github = fakeGitHub();
  site = await startAccountSite({ github });
  const { service } = site;

  app = await launchDesktop(root, service.origin);
  const window = await app.firstWindow({ timeout: 10_000 });
  await signInDesktop(app, window, service, github);
  const computers = window.getByRole("region", { name: "My computers" });
  const self = computers.getByRole("listitem", { name: hostname() });
  await expect(self).toContainText("Online", { timeout: 20_000 });

  // Seed a lost computer on the same account: linked, but it never connects to the Relay.
  const sessionToken = await webSession(page, github, site.entry);
  const session = (await (
    await service.fetch("/api/auth/get-session", {
      headers: { Authorization: `Bearer ${sessionToken}` },
    })
  ).json()) as { user: { id: string } };
  const owner = { accountId: session.user.id, name: "", email: "", sessionToken };
  expect((await link(service, owner, createEnvironment(), "home-mini")).status).toBe(200);

  const lost = computers.getByRole("listitem", { name: "home-mini" });
  await expect(lost).toContainText("Offline", { timeout: 20_000 });
  await expect(computers.getByText(/^2 of 3\b/)).toBeVisible();
  await expect(self.getByRole("button", { name: /^Remove/ })).toHaveCount(0);

  await lost.getByRole("button", { name: "Remove home-mini" }).click();
  const dialog = window.getByRole("alertdialog", { name: "Remove home-mini?" });
  await dialog.getByRole("button", { name: "Remove computer" }).click();
  await expect(dialog).toHaveCount(0);
  await expect(lost).toHaveCount(0);
  await expect(computers.getByText(/^1 of 3\b/)).toBeVisible();
  await expect(self).toContainText("This computer");
});
