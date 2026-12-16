import { createHash, createPublicKey, generateKeyPairSync } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";

import { expect, test } from "@playwright/test";

import { Access } from "../../contexts/access/src/application/access.ts";
import { addDeviceWithCode, AddDeviceRefused } from "../../contexts/access/src/client.ts";
import type { AddDeviceCode } from "../../contexts/access/src/contract.ts";
import { nodePhone } from "./add-device-phone.ts";
import { createDevice, readTestDeviceTrust, type TestDevice } from "./environment-client.ts";
import { runDevices } from "./host-daemon-fixture.ts";
import { startLinkedEnvironment, type LinkedEnvironment } from "./linked-environment.ts";

// Seam 2: "Add phone" QR code. Real Host daemon (linked to account via `sigo login`) + local Worker (no terminals, no core started).
// Tickets are issued locally by the environment (same local store as Desktop via Host daemon), and one-time login handoff tokens are issued by the Account Service using the owner's session;
// the scanner side runs the real @sigo/access/client flow (shared with the mobile app) with a non-extractable P-256 device key.
// Covers: one-step trust even with "require approval" on; single-use tickets; 5-minute expiration; refusing to connect when Service public key mismatches the QR code.

test.describe.configure({ mode: "serial" });
test.setTimeout(90_000);

let root: string;
let linked: LinkedEnvironment;

test.beforeAll(async ({ browser }) => {
  root = mkdtempSync("/tmp/hb-ad-");
  // No terminals involved: point core socket to a nonexistent path.
  linked = await startLinkedEnvironment({ browser, root, coreSocket: join(root, "no-core.sock") });
});

test.afterAll(async () => {
  await linked?.dispose();
  rmSync(root, { recursive: true, force: true });
});

/** Environment public key fingerprint in the QR code: SHA-256 (base64url) of raw P-256 public key, computed independently per SIGO-35. */
function fingerprint(pin: string) {
  return createHash("sha256").update(Buffer.from(pin, "base64url")).digest("base64url");
}

/** Environment-local AddDeviceTicket issuance (same Access instance Desktop calls via hosted Host daemon). */
function issueTicket() {
  const access = new Access(join(root, "state"));
  try {
    return access.issueTicket().ticket;
  } finally {
    access.close();
  }
}

/** Account Service issues a one-time login handoff token using the owner's session (called by Desktop with Bearer token). */
async function issueLogin() {
  const response = await linked.site.service.fetch("/api/auth/add-device-login/issue", {
    method: "POST",
    headers: {
      Authorization: `Bearer ${linked.owner.sessionToken}`,
      "Content-Type": "application/json",
    },
    body: "{}",
  });
  expect(response.status).toBe(200);
  return ((await response.json()) as { token: string }).token;
}

async function scanCode(ticket = issueTicket()): Promise<AddDeviceCode> {
  return {
    service: linked.site.service.origin.origin,
    environmentId: linked.target.environmentId,
    fingerprint: fingerprint(linked.target.pin),
    ticket,
    login: await issueLogin(),
    account: linked.owner.name,
    computer: "ada-mac",
  };
}

function phone(device: TestDevice, pinFromService?: string) {
  return nodePhone({
    service: linked.site.service,
    webOrigin: linked.target.webOrigin,
    environmentId: linked.target.environmentId,
    device,
    ...(pinFromService && { pinFromService }),
  });
}

async function refusal(promise: Promise<unknown>) {
  try {
    await promise;
  } catch (error) {
    if (error instanceof AddDeviceRefused) return error.reason;
    throw error;
  }
  return "accepted";
}

/** Device later connects directly with its own key (no grant needed); connecting proves it is a Trusted device. */
async function connects(device: TestDevice) {
  return readTestDeviceTrust(linked.target, device);
}

function ticketRows() {
  const db = new DatabaseSync(join(root, "state", "access.sqlite"));
  return db;
}

test("scanning QR code signs in and trusts in one step even with new-device approval on", async () => {
  const on = runDevices(linked.env, "approval", "on");
  expect(on.code, on.output).toBe(0);
  const device = await createDevice();
  const { port } = phone(device);

  await addDeviceWithCode(await scanCode(), port, AbortSignal.timeout(30_000));

  expect(await connects(device)).toBe("trusted");
  const listed = runDevices(linked.env);
  expect(listed.output).toMatch(/iPhone 17 Pro\s+phone\s+QR code added/);
  expect(listed.output).not.toContain("Waiting for approval");
  expect(listed.output).not.toContain("New device, unconfirmed");
});

test("二维码只能用一次：第二台设备拿同一张 ticket 被拒，登录交接凭据也不能重放", async () => {
  const code = await scanCode();
  const first = await createDevice();
  await addDeviceWithCode(code, phone(first).port, AbortSignal.timeout(30_000));

  const second = await createDevice();
  // Login token was already spent by the first device.
  expect(
    await refusal(addDeviceWithCode(code, phone(second).port, AbortSignal.timeout(30_000))),
  ).toBe("login_rejected");
  // Even with a fresh login token, the ticket is still the spent one.
  const reused = { ...code, login: await issueLogin() };
  expect(
    await refusal(addDeviceWithCode(reused, phone(second).port, AbortSignal.timeout(30_000))),
  ).toBe("invalid_ticket");
  expect(await connects(second)).not.toBe("trusted");
});

test("5 分钟后二维码失效", async () => {
  const code = await scanCode();
  const db = ticketRows();
  try {
    // Host daemon's clock cannot be controlled directly: backdate this ticket's expiration into the past.
    db.prepare("UPDATE add_device_tickets SET expires_at = ? WHERE redeemed_at IS NULL").run(
      Date.now() - 1,
    );
  } finally {
    db.close();
  }
  const device = await createDevice();
  expect(
    await refusal(addDeviceWithCode(code, phone(device).port, AbortSignal.timeout(30_000))),
  ).toBe("invalid_ticket");
  expect(await connects(device)).not.toBe("trusted");
});

test("服务给的环境公钥与二维码不一致时不连接环境，ticket 也不消耗", async () => {
  const code = await scanCode();
  const attacker = generateKeyPairSync("ec", { namedCurve: "P-256" })
    .publicKey.export({ format: "der", type: "spki" })
    .subarray(-65)
    .toString("base64url");
  const device = await createDevice();
  const tampered = phone(device, attacker);

  expect(await refusal(addDeviceWithCode(code, tampered.port, AbortSignal.timeout(30_000)))).toBe(
    "key_mismatch",
  );
  expect(tampered.opened).toEqual([]);
  expect(await connects(device)).not.toBe("trusted");

  // Same ticket with a fresh login token and an honest Service: still redeems, proving the environment was never touched earlier.
  await addDeviceWithCode(
    { ...code, login: await issueLogin() },
    phone(device).port,
    AbortSignal.timeout(30_000),
  );
  expect(await connects(device)).toBe("trusted");
});

test("revoked device cannot redeem a QR ticket and leaves the ticket unconsumed for another device", async () => {
  const revoked = await createDevice();
  await addDeviceWithCode(await scanCode(), phone(revoked).port, AbortSignal.timeout(30_000));
  expect(await connects(revoked)).toBe("trusted");

  const revokedId = createHash("sha256")
    .update(
      createPublicKey({ key: revoked.key, format: "jwk" }).export({ type: "spki", format: "der" }),
    )
    .digest("hex");
  const access = new Access(join(root, "state"));
  try {
    expect(access.revokeKnownLocalDevice(revokedId)).toBe(true);
  } finally {
    access.close();
  }
  expect(await connects(revoked)).toBe("revoked");

  const code = await scanCode();
  expect(
    await refusal(addDeviceWithCode(code, phone(revoked).port, AbortSignal.timeout(30_000))),
  ).toBe("device_revoked");
  expect(await connects(revoked)).toBe("revoked");

  // Same ticket with a fresh login token still works for a non-revoked device.
  const other = await createDevice();
  await addDeviceWithCode(
    { ...code, login: await issueLogin() },
    phone(other).port,
    AbortSignal.timeout(30_000),
  );
  expect(await connects(other)).toBe("trusted");
});
