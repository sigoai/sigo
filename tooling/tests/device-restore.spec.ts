import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";

import { expect, test } from "@playwright/test";

import { cleanUp, startCore } from "./core-fixture.ts";
import {
  createDevice,
  environmentRequest,
  readTestDeviceTrust,
  proveGrant,
  type TestDevice,
} from "./environment-client.ts";
import { runDevices, runDevicesAsync } from "./host-daemon-fixture.ts";
import { startLinkedEnvironment, type LinkedEnvironment } from "./linked-environment.ts";

// Recovery path after revocation or denial (replaces legacy local invites): only `sigo devices restore` on the Environment host
// can clear it; restoring only deletes the revocation record, so the device must still reconnect via Account-signed grant and
// remains subject to new-device approval. Also verifies legacy local-pairing data is cleaned up on startup.

test.describe.configure({ mode: "serial" });
test.setTimeout(90_000);

let root: string;
let linked: LinkedEnvironment;
let core: Awaited<ReturnType<typeof startCore>> | undefined;

/** Requests a Service-signed grant and presents it in the tunnel, returning the Environment's reply. */
async function requestAccess(device: TestDevice) {
  const { site, owner, target } = linked;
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
  return environmentRequest(target, "/api/grant", {
    ...proof,
    grant,
    device: { name: "Pixel 8", kind: "phone" },
  });
}

/** 12-char short device ID shown in `sigo devices`. */
async function shortId(device: TestDevice) {
  const jwk = { crv: device.key.crv, kty: device.key.kty, x: device.key.x, y: device.key.y };
  const key = await crypto.subtle.importKey(
    "jwk",
    jwk,
    { name: "ECDSA", namedCurve: "P-256" },
    true,
    ["verify"],
  );
  const spki = await crypto.subtle.exportKey("spki", key);
  return Buffer.from(await crypto.subtle.digest("SHA-256", spki))
    .toString("hex")
    .slice(0, 12);
}

test.beforeAll(async ({ browser }) => {
  root = mkdtempSync("/tmp/hb-rs-");
  // Legacy local-pairing database: devices table with only id column, pairing table, and one session.
  mkdirSync(join(root, "state"), { recursive: true, mode: 0o700 });
  const legacy = new DatabaseSync(join(root, "state", "access.sqlite"));
  legacy.exec(`
    CREATE TABLE invites (digest TEXT PRIMARY KEY, expires_at INTEGER NOT NULL);
    CREATE TABLE devices (id TEXT PRIMARY KEY);
    CREATE TABLE sessions (
      digest TEXT PRIMARY KEY, device_id TEXT NOT NULL REFERENCES devices(id), expires_at INTEGER NOT NULL
    );
    INSERT INTO invites VALUES ('${"a".repeat(64)}', 0);
    INSERT INTO devices VALUES ('${"b".repeat(64)}');
    INSERT INTO sessions VALUES ('${"c".repeat(64)}', '${"b".repeat(64)}', 9999999999999);
  `);
  legacy.close();
  core = await startCore(join(root, "core"), "device-restore");
  linked = await startLinkedEnvironment({
    browser,
    root,
    coreSocket: core.socketPath,
  });
});

test.afterAll(async () => {
  await cleanUp(
    () => linked?.dispose(),
    () => core?.stop(),
    () => {
      if (root) rmSync(root, { recursive: true, force: true });
    },
  );
});

test("旧版本机配对的数据在启动时清掉：配对表、那样加入的设备和它的会话", () => {
  const db = new DatabaseSync(join(root, "state", "access.sqlite"), { readOnly: true });
  try {
    expect(
      db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'invites'").get(),
    ).toBeUndefined();
    expect(db.prepare("SELECT count(*) AS count FROM devices").get()?.count).toBe(0);
    expect(db.prepare("SELECT count(*) AS count FROM sessions").get()?.count).toBe(0);
  } finally {
    db.close();
  }
  expect(runDevices(linked.env).output).toContain("No devices can access this computer yet.");
});

test("撤销后账号代签被拒；本机 restore 解除后可再经账号接入", async () => {
  const phone = await createDevice();
  expect((await requestAccess(phone)).status).toBe(200);
  const id = await shortId(phone);
  const revoked = await runDevicesAsync(linked.env, "revoke", id);
  expect(revoked.code, revoked.output).toBe(0);
  expect(await readTestDeviceTrust(linked.target, phone)).toBe("revoked");

  const listed = runDevices(linked.env);
  expect(listed.output).toContain("Revoked or denied (1)");
  expect(listed.output).toMatch(new RegExp(`^\\s+${id}\\s+Revoked `, "m"));

  const missing = await runDevicesAsync(linked.env, "restore", "ffffffff");
  expect(missing.code, missing.output).toBe(1);
  expect(missing.output).toContain("No revoked device matching");
  const restored = await runDevicesAsync(linked.env, "restore", id.slice(0, 8));
  expect(restored.code, restored.output).toBe(0);
  expect(restored.output).toContain(`Restored ${id}`);
  expect(restored.output).toContain("after matching the verification code and being approved");
  expect(runDevices(linked.env).output).not.toContain("Revoked or denied");
  // Revocation record was already deleted; restoring again finds nothing.
  const repeated = await runDevicesAsync(linked.env, "restore", id);
  expect(repeated.code, repeated.output).toBe(1);
  expect(repeated.output).toContain("No revoked device matching");

  // The revocation turned New-device approval on (SIGO-1265), so the account alone does not bring the device back.
  expect((await requestAccess(phone)).status).toBe(202);
  const approved = await runDevicesAsync(linked.env, "approve", id);
  expect(approved.code, approved.output).toBe(0);
  expect(await readTestDeviceTrust(linked.target, phone)).toBe("trusted");
  expect(runDevices(linked.env).output).toMatch(new RegExp(`^\\s+${id}\\s+Pixel 8\\s+phone`, "m"));
});

test("「新设备需批准」时，被拒绝的设备解除后仍要核对码、经批准才能访问", async () => {
  expect(runDevices(linked.env, "approval", "on").code).toBe(0);
  try {
    const tablet = await createDevice();
    const id = await shortId(tablet);
    expect((await requestAccess(tablet)).status).toBe(202);
    const denied = await runDevicesAsync(linked.env, "deny", id);
    expect(denied.code, denied.output).toBe(0);
    expect(await readTestDeviceTrust(linked.target, tablet)).toBe("revoked");

    const restored = await runDevicesAsync(linked.env, "restore", id);
    expect(restored.code, restored.output).toBe(0);
    expect(restored.output).toContain("after matching the verification code and being approved");
    // Clearing revocation does not grant trust: a new request still enters pending approval without an access session.
    const pending = await requestAccess(tablet);
    expect(pending.status).toBe(202);
    const session = pending.session ?? null;
    expect(await readTestDeviceTrust(linked.target, tablet)).toBe("untrusted");
    expect((await environmentRequest(linked.target, "/api/devices", {}, session)).status).toBe(401);
  } finally {
    await runDevicesAsync(linked.env, "approval", "off");
  }
});

test("Web reconnect keeps a revoked key blocked until the owner restores it", async ({ page }) => {
  const ids = () =>
    new Set(
      [...runDevices(linked.env).output.matchAll(/^\s*([0-9a-f]{12})\s/gm)].map(
        (match) => match[1],
      ),
    );
  const previous = ids();
  let grants = 0;
  page.on("request", (request) => {
    if (request.method() === "POST" && new URL(request.url()).pathname.endsWith("/grant")) grants++;
  });
  await linked.signIn(page);
  await page.goto(linked.remoteHref);
  const connectedSurface = page.locator('[data-slot="computer-surface"][data-connected="true"]');
  await expect(connectedSurface).toBeVisible({ timeout: 15_000 });
  expect(grants).toBe(1);
  const added = [...ids()].find((id) => id && !previous.has(id));
  if (!added) throw new Error("The Workbench device was not enrolled.");
  expect((await runDevicesAsync(linked.env, "revoke", added)).code).toBe(0);
  await expect(page.getByText(/revoked on this computer/)).toBeVisible();
  await page.getByRole("button", { name: "Reconnect" }).click();
  await expect(connectedSurface).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Reconnect" })).toBeEnabled();
  expect(grants).toBe(1);

  expect(runDevices(linked.env, "approval", "on").code).toBe(0);
  try {
    expect((await runDevicesAsync(linked.env, "restore", added)).code).toBe(0);
    // Restoring lets the page's background reconnect reach the pending request before or after a manual click.
    const verificationCode = page.getByLabel("Verification code");
    const reconnect = page.getByRole("button", { name: "Reconnect" });
    await expect(async () => {
      if (await reconnect.isVisible()) {
        await reconnect.click({ timeout: 1_000 }).catch(() => undefined);
      }
      await expect(verificationCode).toHaveText(/^[2-9A-HJ-NP-Z]{4}-[2-9A-HJ-NP-Z]{4}$/, {
        timeout: 10_000,
      });
    }).toPass({ timeout: 30_000 });
    expect(grants).toBe(2);
    expect((await runDevicesAsync(linked.env, "approve", added)).code).toBe(0);
    await expect(connectedSurface).toBeVisible({ timeout: 15_000 });
  } finally {
    await runDevicesAsync(linked.env, "approval", "off");
  }
});
