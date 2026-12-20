import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";

import { expect, test, type Page } from "@playwright/test";

import { fakeGitHub } from "../../apps/server/test/fake-github.ts";
import { addDeviceWithCode, AddDeviceRefused } from "../../contexts/access/src/client.ts";
import { readAddDeviceLink } from "../../contexts/access/src/contract.ts";
import { routeGitHub, startAccountSite } from "./account-fixture.ts";
import { nodePhone } from "./add-device-phone.ts";
import { cleanUp, startCore } from "./core-fixture.ts";
import {
  createDevice,
  environmentRequest,
  openTestChannel,
  proveGrant,
  verificationCode,
  type EnvironmentTarget,
  type TestDevice,
} from "./environment-client.ts";
import { runHostDaemon, runDevices } from "./host-daemon-fixture.ts";
import { scanQrCode } from "./qr-scan.ts";

// SIGO-166: A local browser (the local workbench page from `sigo start`) manages devices on this
// computer as the local owner. After signing in to an Account and linking this computer in-page:
// "Add phone" shows a QR code, and a Node-side "phone" scans it to sign in and become trusted;
// the "Ask before a new device connects" toggle, verification-code approval, revoke, and restore all go through
// Host daemon's `/api/access/*`, verified independently against `sigo devices` on the Environment host.
// The account service and Relay run as a local Worker, with GitHub mocked by fakeGitHub.

test.setTimeout(180_000);

function hostDaemonEnv(root: string, socket: string) {
  return {
    PATH: process.env.PATH,
    HOME: root,
    SIGO_STATE_DIR: join(root, "state"),
    HC_SOCKET: socket,
    SIGO_PORT: "0",
    XDG_RUNTIME_DIR: root,
    XDG_CONFIG_HOME: root,
    XDG_STATE_HOME: root,
    XDG_DATA_HOME: root,
    XDG_CACHE_HOME: root,
  } satisfies NodeJS.ProcessEnv;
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

function pageBearer(page: Page, service: URL) {
  return page.evaluate((key) => localStorage.getItem(key), `sigo-account:${service.origin}`);
}

test("local browser manages devices: Add phone QR, approval toggle, code approval, revoke and restore match sigo devices", async ({
  page,
}) => {
  const root = mkdtempSync("/tmp/hb-ld-");
  const github = fakeGitHub();
  const site = await startAccountSite({ github });
  const { service } = site;
  const core = await startCore(join(root, "core"), "local-probe");
  const env = hostDaemonEnv(root, core.socketPath);
  const hostDaemon = runHostDaemon(env);
  try {
    // 1. Open local workbench, sign in under Account and devices, and link this computer.
    const url = await printedUrl(hostDaemon);
    url.searchParams.set("service", service.origin.origin);
    await page.goto(url.href);
    await expect(page.getByRole("navigation", { name: "Bots, Spaces and Inbox" })).toBeVisible({
      timeout: 20_000,
    });
    const localId = /^\/computers\/([^/]+)$/.exec(new URL(page.url()).pathname)?.[1];
    if (!localId) throw new Error("Did not open local workbench.");
    await routeGitHub(page, github);
    await page.getByRole("link", { name: /Account and devices/ }).click();
    await page.getByRole("button", { name: "Continue with GitHub" }).click();
    await expect(page.getByRole("heading", { name: "Account and devices" })).toBeVisible({
      timeout: 20_000,
    });
    await page.getByRole("button", { name: "Link this computer to account" }).click();
    await page.getByRole("button", { name: "Confirm link to account" }).click();
    await expect(page.getByText("This computer is linked to this account")).toBeVisible({
      timeout: 20_000,
    });

    const devices = page.getByRole("region", { name: "Devices that can access this computer" });
    const toggle = devices.getByRole("switch", { name: "Ask before a new device connects" });
    await expect(toggle).toHaveAttribute("aria-checked", "false");

    // 2. Add phone: scan QR to sign in and trust in one step; single use.
    await toggle.click();
    await expect(toggle).toHaveAttribute("aria-checked", "true");
    expect(runDevices(env).output).toContain("New-device approval: on");
    await devices.getByRole("button", { name: "Add phone" }).click({ timeout: 20_000 });
    const dialog = page.getByRole("dialog", { name: "Add phone" });
    await expect(dialog).toContainText("Waiting for phone scan…");
    await expect(dialog).toContainText("Ada Lovelace");
    const code = readAddDeviceLink(
      await scanQrCode(dialog.getByRole("img", { name: "QR code for adding a phone" })),
    );
    if (!code) throw new Error("QR code is not an add-device link.");
    expect(code.service).toBe(service.origin.origin);
    expect(code.environmentId).toBe(localId);
    expect(code.account).toBe("Ada Lovelace");
    const phone = (device: TestDevice) =>
      nodePhone({
        service,
        webOrigin: service.webOrigin,
        environmentId: code.environmentId,
        device,
      }).port;
    await addDeviceWithCode(code, phone(await createDevice()), AbortSignal.timeout(30_000));
    await expect(dialog.getByRole("status")).toHaveText("iPhone 17 Pro connected", {
      timeout: 10_000,
    });
    const listed = runDevices(env).output;
    expect(listed).toMatch(/iPhone 17 Pro\s+phone\s+QR code added/);
    expect(listed).not.toContain("Waiting for approval");
    await expect(
      addDeviceWithCode(code, phone(await createDevice()), AbortSignal.timeout(30_000)),
    ).rejects.toThrow(AddDeviceRefused);
    await dialog.getByRole("button", { name: "Done" }).click();
    await expect(devices.getByRole("listitem", { name: "iPhone 17 Pro" })).toContainText(
      "added with a QR code",
    );

    // 3. Approval: an Account-signed grant for a new device enters pending approval, and the page's verification code matches the one computed independently by the device.
    const bearer = await pageBearer(page, service.origin);
    const [environment] = (
      (await (
        await service.fetch("/v1/account/environments", {
          headers: { Authorization: `Bearer ${bearer}` },
        })
      ).json()) as { environments: { id: string; publicKey: string }[] }
    ).environments;
    if (environment?.id !== localId) throw new Error("账号里没有这台电脑。");
    const accountToken = (
      (await (
        await service.fetch("/api/auth/token", { headers: { Authorization: `Bearer ${bearer}` } })
      ).json()) as { token: string }
    ).token;
    const target: EnvironmentTarget = {
      relay: service.relayOrigin,
      webOrigin: service.webOrigin,
      environmentId: localId,
      pin: environment.publicKey,
      accountToken,
      account: { service: service.origin, session: bearer ?? "" },
    };
    const ipad = await createDevice();
    const grant = (
      (await (
        await service.fetch(`/v1/account/environments/${localId}/grant`, {
          method: "POST",
          headers: { Authorization: `Bearer ${bearer}`, "Content-Type": "application/json" },
          body: JSON.stringify({ key: ipad.key }),
        })
      ).json()) as { grant: string }
    ).grant;
    const proof = await proveGrant(target, ipad);
    const asked = await environmentRequest(target, "/api/grant", {
      ...proof,
      grant,
      device: { name: "iPad Air", kind: "tablet" },
    });
    expect(asked.status).toBe(202);
    const expected = await verificationCode(target.pin, ipad.key, proof.challenge, proof.nonce);
    const request = devices.getByRole("status").filter({ hasText: "iPad Air requests access" });
    await expect(request).toBeVisible({ timeout: 10_000 });
    await expect(request).toContainText(expected);
    await request.getByRole("button", { name: "Approve", exact: true }).click();
    await expect(request).toHaveCount(0);
    expect(
      (await environmentRequest(target, "/api/approval", {}, asked.session ?? null)).body,
    ).toEqual({ state: "approved" });
    await expect(devices.getByRole("listitem", { name: "iPad Air" })).toBeVisible();

    // 4. Revoke and restore.
    const ipadRow = devices.getByRole("listitem", { name: "iPad Air" });
    await ipadRow.getByRole("button", { name: "Revoke iPad Air" }).click();
    await page
      .getByRole("alertdialog", { name: "Revoke iPad Air?" })
      .getByRole("button", { name: "Revoke device" })
      .click();
    await expect(ipadRow).toHaveCount(0);
    if (!asked.session) throw new Error("Missing approved device channel.");
    await asked.session.closed;
    const revokedChannel = await openTestChannel(target, ipad);
    expect(revokedChannel.status.status).toBe("revoked");
    await revokedChannel.session.closed;
    expect(runDevices(env).output).toMatch(/Revoked or denied \(1\)/);
    const revoked = devices.getByRole("region", { name: "Revoked or denied devices" });
    await revoked.getByRole("button", { name: "Restore" }).click();
    await expect(revoked).toHaveCount(0);
    expect(runDevices(env).output).not.toContain("Revoked or denied");

    // 5. Turning approval off writes locally too.
    await toggle.click();
    await expect(toggle).toHaveAttribute("aria-checked", "false");
    expect(runDevices(env).output).toContain("New-device approval: off");
  } finally {
    await cleanUp(
      () => hostDaemon.stop(),
      () => core.stop(),
      () => site.dispose(),
      () => rmSync(root, { recursive: true, force: true }),
    );
  }
});
