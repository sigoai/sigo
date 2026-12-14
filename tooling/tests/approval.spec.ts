import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";

import { expect, test, type Page } from "@playwright/test";

import { createTestAccount, type TestAccount } from "../../apps/server/test/accounts.ts";
import { signInAs, startAccountSite, type AccountSite } from "./account-fixture.ts";
import { captureScreen, readProbe, startCore } from "./core-fixture.ts";
import {
  commitGrant,
  createDevice,
  environmentRequest,
  proveDevice,
  proveGrant,
  randomToken,
  verificationCode,
  type EnvironmentTarget,
  type TestDevice,
} from "./environment-client.ts";
import {
  runHostDaemon,
  runDevices,
  runDevicesAsync,
  runLogin,
  startSigoCapture,
} from "./host-daemon-fixture.ts";

// Seam 2: real Host daemon (linked to account via `sigo login`) + isolated core (real core when SIGO_TEST_HC is set, otherwise protocol fixture)
// + local Worker. Once the environment enables "New-device approval", account-signed grants only yield PendingApproval:
// the new device and the approver (local CLI or trusted Web) derive the same verification code, and approval atomically creates TrustedDevice and AccessSession.
// Expiration and denial block access; the toggle can only be changed locally or from a trusted device, not via a cloud-signed credential.

test.describe.configure({ mode: "serial" });
test.setTimeout(90_000);

const TEN_MINUTES = 10 * 60 * 1000;

let root: string;
let site: AccountSite;
let core: Awaited<ReturnType<typeof startCore>>;
let hostDaemon: ReturnType<typeof runHostDaemon>;
let env: NodeJS.ProcessEnv;
let owner: TestAccount;
let target: EnvironmentTarget;
let environmentName: string;
let remoteHref: string;
let trusted: Page;

async function accountToken(account: TestAccount) {
  const response = await site.service.fetch("/api/auth/token", {
    headers: { Authorization: `Bearer ${account.sessionToken}` },
  });
  return ((await response.json()) as { token: string }).token;
}

/** New device requests a Service-signed grant and presents it through the tunnel; returns the environment reply and the device-signed grant challenge (handshake record for the verification code). */
async function requestAccess(
  device: TestDevice,
  label: { name: string; kind: string },
  previousSession?: string | null,
) {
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
  expect(response.status).toBe(200);
  const { grant } = (await response.json()) as { grant: string };
  const proof = await proveGrant(target, device);
  const reply = await environmentRequest(
    target,
    "/api/grant",
    { ...proof, grant, device: label },
    previousSession,
  );
  return { reply, challenge: proof.challenge, nonce: proof.nonce };
}

function approvalStatus(session: string | null) {
  return environmentRequest(target, "/api/approval", {}, session);
}

/** Backdate a device's PendingApproval expiration into the past to simulate 10 minutes elapsed (Host daemon's clock cannot be controlled directly). */
function expireApprovals() {
  const db = new DatabaseSync(join(root, "state", "access.sqlite"));
  try {
    db.prepare("UPDATE pending_approvals SET expires_at = ?").run(Date.now() - 1);
  } finally {
    db.close();
  }
}

function requestBanner(page: Page, name: string) {
  return page.getByRole("status").filter({ hasText: `${name} requests access` });
}

function shortId(output: string, name: string) {
  const match = new RegExp(`^\\s*([0-9a-f]{12})\\s+${name}\\s`, "m").exec(output);
  if (!match?.[1]) throw new Error(output);
  return match[1];
}

test.beforeAll(async ({ browser }) => {
  root = mkdtempSync("/tmp/hb-ap-");
  core = await startCore(join(root, "core"), "approval-probe");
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
  let environment: { id: string; name: string; publicKey: string } | undefined;
  await expect(async () => {
    const response = await site.service.fetch("/v1/account/environments", {
      headers: { Authorization: `Bearer ${owner.sessionToken}` },
    });
    const body = (await response.json()) as {
      environments: { id: string; name: string; publicKey: string; online: boolean }[];
    };
    expect(body.environments[0]?.online).toBe(true);
    environment = body.environments[0];
  }).toPass({ timeout: 20_000 });
  if (!environment) throw new Error("Missing environment.");
  environmentName = environment.name;
  target = {
    relay: site.service.relayOrigin,
    webOrigin: site.service.webOrigin,
    environmentId: environment.id,
    pin: environment.publicKey,
    accountToken: await accountToken(owner),
  };
  const href = new URL(site.entry);
  href.pathname = `/computers/${environment.id}`;
  remoteHref = href.href;

  // Toggle defaults to off: the first device (trusted Web) connects directly via grant.
  await trusted.goto(remoteHref);
  await expect(trusted.getByRole("link", { name: "approval-probe" })).toBeVisible();
});

test.afterAll(async () => {
  await Promise.all([hostDaemon?.stop(), site?.dispose(), core?.stop()]);
  if (root) rmSync(root, { recursive: true, force: true });
});

test("trusted Web enables new-device approval; cloud-signed grant only yields pending approval and cannot change policy", async () => {
  expect(runDevices(env).output).toContain("New-device approval: off");
  await trusted
    .getByLabel("Footer")
    .getByRole("link", { name: /^Settings/ })
    .click();
  await trusted.locator('[data-slot="settings-account-card"]').click();
  const toggle = trusted.getByRole("switch", { name: "New-device approval" });
  await expect(toggle).toHaveAttribute("aria-checked", "false");
  await toggle.click();
  await expect(toggle).toHaveAttribute("aria-checked", "true");
  expect(runDevices(env).output).toContain("New-device approval: on");

  // Cloud-signed grant for an untrusted device only creates PendingApproval without an active session.
  const intruder = await createDevice();
  const { reply } = await requestAccess(intruder, { name: "Intruder", kind: "computer" });
  expect(reply.status).toBe(202);
  const pending = reply.session ?? null;
  expect(pending).toEqual(expect.any(String));
  const challenge = await environmentRequest(
    target,
    "/api/challenge",
    { purpose: "policy" },
    pending,
  );
  expect(challenge.status).toBe(401);
  const forged = await intruder.prove("policy", "A".repeat(43));
  for (const session of [pending, null]) {
    const change = await environmentRequest(
      target,
      "/api/policy",
      { ...forged, policy: "trust" },
      session,
    );
    expect(change.status).toBe(401);
  }
  expect(
    (
      await environmentRequest(
        target,
        "/api/connect",
        await proveDevice(target, intruder, "connect"),
      )
    ).status,
  ).toBe(401);
  expect(runDevices(env).output).toContain("New-device approval: on");
  await trusted.reload();
  await expect(trusted.getByRole("switch", { name: "New-device approval" })).toHaveAttribute(
    "aria-checked",
    "true",
  );
  // Clear this request so later tests match by device name.
  const denied = await runDevicesAsync(env, "deny", shortId(runDevices(env).output, "Intruder"));
  expect(denied.code, denied.output).toBe(0);
});

test("verification codes match on both sides and device approval requires confirmation", async () => {
  const phone = await createDevice();
  const { reply, challenge, nonce } = await requestAccess(phone, {
    name: "Pixel 8",
    kind: "phone",
  });
  expect(reply.status).toBe(202);
  const session = reply.session ?? null;
  const code = await verificationCode(target.pin, phone.key, challenge, nonce);

  const waiting = await approvalStatus(session);
  expect(waiting.status).toBe(200);
  const { state, expiresAt } = waiting.body as { state: string; expiresAt: number };
  expect(state).toBe("pending");
  expect(expiresAt - Date.now()).toBeGreaterThan(TEN_MINUTES - 60_000);
  expect(expiresAt - Date.now()).toBeLessThanOrEqual(TEN_MINUTES);

  // Local environment daemon notice and CLI list show the same verification code.
  await expect
    .poll(() => hostDaemon.output())
    .toContain(`Pixel 8 (phone) is requesting access to this computer. Verification code: ${code}`);
  const listed = runDevices(env);
  expect(listed.output).toMatch(new RegExp(`Pixel 8\\s+phone\\s+Verification code ${code}`));
  // Trusted Web banner shows the same verification code.
  const banner = requestBanner(trusted, "Pixel 8");
  await expect(banner).toBeVisible({ timeout: 15_000 });
  await expect(banner).toContainText(code);

  // Before approval, the device has neither a working session nor direct key access.
  const before = await environmentRequest(
    target,
    "/api/challenge",
    { purpose: "devices" },
    session,
  );
  expect(before.status).toBe(401);
  expect(
    (await environmentRequest(target, "/api/connect", await proveDevice(target, phone, "connect")))
      .status,
  ).toBe(401);

  const deviceId = shortId(listed.output, "Pixel 8");
  const runDevice = (...args: string[]) =>
    startSigoCapture(env, ["device", ...args, "--json"]).exit;
  const blocked = await runDevice("approve", deviceId);
  expect(blocked.code).toBe(2);
  expect(JSON.parse(blocked.stdout)).toMatchObject({
    schemaVersion: 1,
    error: { code: "usage", next: expect.stringMatching(/sigo device approve .+ --yes$/u) },
  });
  expect((await approvalStatus(session)).body).toMatchObject({ state: "pending" });
  const approved = await runDevice("approve", deviceId, "--yes");
  expect(approved.code, approved.output).toBe(0);
  expect(JSON.parse(approved.stdout)).toMatchObject({
    schemaVersion: 1,
    type: "device_action",
    action: "approve",
    deviceId: expect.stringContaining(deviceId),
  });

  expect((await approvalStatus(session)).body).toEqual({ state: "approved" });
  const devices = await environmentRequest(
    target,
    "/api/devices",
    await proveDevice(target, phone, "devices", session),
    session,
  );
  expect(devices.status).toBe(200);
  const body = devices.body as {
    currentDeviceId: string;
    devices: { id: string; name: string; confirmed: boolean }[];
  };
  expect(body.devices.find(({ id }) => id === body.currentDeviceId)).toMatchObject({
    name: "Pixel 8",
    confirmed: true,
  });
  expect(
    (await environmentRequest(target, "/api/connect", await proveDevice(target, phone, "connect")))
      .status,
  ).toBe(200);
  await expect(banner).toHaveCount(0, { timeout: 15_000 });
  // Approved devices no longer appear in the pending request list and cannot be approved a second time.
  const repeated = await runDevicesAsync(env, "approve", shortId(listed.output, "Pixel 8"));
  expect(repeated.code, repeated.output).toBe(1);
  expect(repeated.output).toContain("No pending device matching");
  const blockedRevoke = await runDevice("revoke", deviceId);
  expect(blockedRevoke.code).toBe(2);
  expect(JSON.parse(blockedRevoke.stdout)).toMatchObject({ error: { code: "usage" } });
  expect(
    (await environmentRequest(target, "/api/connect", await proveDevice(target, phone, "connect")))
      .status,
  ).toBe(200);
  const revoked = await runDevice("revoke", deviceId, "--yes");
  expect(revoked.code, revoked.output).toBe(0);
  expect(JSON.parse(revoked.stdout)).toMatchObject({
    schemaVersion: 1,
    type: "device_action",
    action: "revoke",
    deviceId: expect.stringContaining(deviceId),
  });
  expect(
    (await environmentRequest(target, "/api/challenge", { purpose: "devices" }, session)).status,
  ).toBe(401);
});

test("攻击者无法预先撞码：grant 挑战要先交设备承诺，看到挑战后换设备钥或随机数都被拒", async () => {
  // Under the old protocol, the challenge endpoint was unauthenticated so a compromised Service could obtain a real challenge and grind device keys offline against the 40-bit code.
  // The current protocol requires the device to submit a commitment (device key + nonce) after pinning; once the challenge is issued, every variable input is bound by the commitment.
  const bare = await environmentRequest(target, "/api/challenge", { purpose: "grant" });
  expect.soft(bare.status).toBe(400);

  async function grantFor(device: TestDevice) {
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
    return ((await response.json()) as { grant: string }).grant;
  }

  // MITM: commit one key to get a real challenge, then swap keys offline until the environment-side code shares a first character with the victim's code.
  const victimCode = await verificationCode(
    randomToken(),
    (await createDevice()).key,
    randomToken(),
    randomToken(),
  );
  const committed = await createDevice();
  const handshake = await commitGrant(committed);
  const issued = await environmentRequest(target, "/api/challenge", {
    purpose: "grant",
    commitment: handshake.commitment,
  });
  const { challenge } = issued.body as { challenge: string };
  let forged: TestDevice | undefined;
  for (let attempt = 0; attempt < 1024 && !forged; attempt += 1) {
    const candidate = await createDevice();
    const code = await verificationCode(target.pin, candidate.key, challenge, handshake.nonce);
    if (code[0] === victimCode[0]) forged = candidate;
  }
  if (!forged) throw new Error("Grinding found no candidate.");
  const swapped = await environmentRequest(target, "/api/grant", {
    ...(await forged.prove("grant", challenge)),
    nonce: handshake.nonce,
    grant: await grantFor(forged),
    device: { name: "Grinder", kind: "computer" },
  });
  expect.soft(swapped.status).toBe(403);
  expect.soft(swapped.body).toEqual({ error: "invalid_grant" });

  // Same key, but revealed nonce does not match the commitment: also rejected.
  const honest = await createDevice();
  const proof = await proveGrant(target, honest);
  const reroll = await environmentRequest(target, "/api/grant", {
    ...proof,
    nonce: randomToken(),
    grant: await grantFor(honest),
    device: { name: "Reroller", kind: "computer" },
  });
  expect.soft(reroll.status).toBe(403);
  expect.soft(reroll.body).toEqual({ error: "invalid_grant" });

  const listed = runDevices(env).output;
  expect(listed).not.toContain("Grinder");
  expect(listed).not.toContain("Reroller");
});

test("核对码 10 分钟过期：过期后无法批准，重新请求换新码", async () => {
  const tablet = await createDevice();
  const first = await requestAccess(tablet, { name: "iPad Air", kind: "tablet" });
  expect(first.reply.status).toBe(202);
  const firstCode = await verificationCode(target.pin, tablet.key, first.challenge, first.nonce);
  const id = shortId(runDevices(env).output, "iPad Air");

  expireApprovals();
  expect((await approvalStatus(first.reply.session ?? null)).body).toEqual({ state: "expired" });
  expect(runDevices(env).output).not.toContain("iPad Air");
  const late = await runDevicesAsync(env, "approve", id);
  expect(late.code, late.output).toBe(1);
  expect(late.output).toContain("No pending device matching");
  expect(
    (await environmentRequest(target, "/api/connect", await proveDevice(target, tablet, "connect")))
      .status,
  ).toBe(401);

  const second = await requestAccess(
    tablet,
    { name: "iPad Air", kind: "tablet" },
    first.reply.session,
  );
  expect(second.reply.status).toBe(202);
  const secondCode = await verificationCode(target.pin, tablet.key, second.challenge, second.nonce);
  expect(secondCode).not.toBe(firstCode);
  expect(runDevices(env).output).toMatch(
    new RegExp(`iPad Air\\s+tablet\\s+Verification code ${secondCode}`),
  );
  // Old request session does not become valid after approving the new request.
  const approved = await runDevicesAsync(env, "approve", id);
  expect(approved.code, approved.output).toBe(0);
  expect((await approvalStatus(first.reply.session ?? null)).body).toEqual({ state: "expired" });
  expect((await approvalStatus(second.reply.session ?? null)).body).toEqual({ state: "approved" });
});

test("pending approval page shows verification code; denying from trusted Web blocks access", async ({
  browser,
}) => {
  const context = await browser.newContext();
  try {
    const other = await context.newPage();
    await signInAs(other, site.service, owner.sessionToken);
    await other.goto(remoteHref);
    await expect(
      other.getByRole("heading", { name: `Waiting for ${environmentName} approval` }),
    ).toBeVisible();
    const code = (await other.getByLabel("Verification code").textContent())?.trim() ?? "";
    expect(code).toMatch(/^[2-9A-HJ-NP-Z]{4}-[2-9A-HJ-NP-Z]{4}$/);
    await expect(other.getByText("min; a new one is issued when it expires")).toBeVisible();

    const banner = trusted.getByRole("status").filter({ hasText: code });
    await expect(banner).toBeVisible({ timeout: 15_000 });
    await expect(banner).toContainText("requests access");
    expect(runDevices(env).output).toContain(`Verification code ${code}`);
    await banner.getByRole("button", { name: "Deny", exact: true }).click();
    await expect(banner).toHaveCount(0);

    await expect(other.getByRole("heading", { name: "Access denied" })).toBeVisible({
      timeout: 10_000,
    });
    await other.reload();
    await expect(other.getByRole("heading", { name: "Access denied" })).toBeVisible();
    await expect(other.getByRole("link", { name: "approval-probe" })).toHaveCount(0);
  } finally {
    await context.close();
  }
});

test("expired code rotates automatically while waiting; approving from trusted Web opens the computer", async ({
  browser,
}, testInfo) => {
  const context = await browser.newContext();
  try {
    const other = await context.newPage();
    const screen = await captureScreen(other);
    await signInAs(other, site.service, owner.sessionToken);
    await other.goto(remoteHref);
    const shown = other.getByLabel("Verification code");
    await expect(shown).toHaveText(/^[2-9A-HJ-NP-Z]{4}-[2-9A-HJ-NP-Z]{4}$/);
    const first = (await shown.textContent())?.trim() ?? "";

    expireApprovals();
    await expect(shown).not.toHaveText(first, { timeout: 15_000 });
    const second = (await shown.textContent())?.trim() ?? "";
    expect(second).toMatch(/^[2-9A-HJ-NP-Z]{4}-[2-9A-HJ-NP-Z]{4}$/);
    expect(runDevices(env).output).not.toContain(`Verification code ${first}`);

    const banner = trusted.getByRole("status").filter({ hasText: second });
    await expect(banner).toBeVisible({ timeout: 15_000 });
    const monitor = core.monitor;
    if (process.env.SIGO_TEST_HC && !monitor) throw new Error("Missing real PTY monitor.");
    const before = monitor ? await readProbe(monitor) : undefined;
    await banner.getByRole("button", { name: "Approve", exact: true }).click();
    await other.getByRole("link", { name: "approval-probe" }).click({ timeout: 15_000 });
    await expect.poll(screen).toContain("KEYS[]");
    if (monitor && before) {
      const after = await readProbe(monitor);
      expect(after.pid).toBe(before.pid);
      expect(after.keys).toBe("");
      await testInfo.attach("approved-terminal-probe", {
        body: JSON.stringify({ before, after }, null, 2),
        contentType: "application/json",
      });
    }
    // Approval counts as owner confirmation, so no "new device connected" banner appears.
    await expect(
      trusted.getByRole("status").filter({ hasText: "just connected to this computer" }),
    ).toHaveCount(0);
  } finally {
    await context.close();
  }
});
