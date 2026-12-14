import { createHash, createPublicKey } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";

import { expect, test } from "@playwright/test";

import { Access } from "#test-fixtures/access-server";

import {
  createTestAccount,
  seedSigningKey,
  signWithTestKey,
  type TestAccount,
} from "../../apps/server/test/accounts.ts";
import { createEnvironment, link, readLinkTag } from "../../apps/server/test/environments.ts";
import { signInAs, startAccountSite, type AccountSite } from "./account-fixture.ts";
import { cleanUp, startCore } from "./core-fixture.ts";
import type { TestEnvironmentChannel } from "./environment-client.ts";
import {
  commitGrant,
  createDevice,
  environmentRequest,
  openTestChannel,
  proveDevice,
  proveGrant,
  randomToken,
  type EnvironmentTarget,
  type TestDevice,
} from "./environment-client.ts";
import { runHostDaemon, runDevices, runDevicesAsync, runLogin } from "./host-daemon-fixture.ts";

// Seam 2: real Host daemon (linked to account via `sigo login`) + local Worker + account fixture. Devices handshake end-to-end with the environment via Relay,
// presenting a BootstrapGrant and proof-of-possession in the encrypted tunnel; Access redeems it into TrustedDevice and AccessSession.
// Rejection cases (replay, wrong `aud` environment, `cnf` mismatching device key, other account) all hit real Host daemon.

test.describe.configure({ mode: "serial" });
test.setTimeout(60_000);

let site: AccountSite;
let root: string;
let env: NodeJS.ProcessEnv;
let hostDaemon: ReturnType<typeof runHostDaemon>;
let core: Awaited<ReturnType<typeof startCore>> | undefined;
let owner: TestAccount;
let target: EnvironmentTarget;

async function accountToken(account: TestAccount) {
  const response = await site.service.fetch("/api/auth/token", {
    headers: { Authorization: `Bearer ${account.sessionToken}` },
  });
  return ((await response.json()) as { token: string }).token;
}

async function requestGrant(account: TestAccount, environmentId: string, device: TestDevice) {
  const response = await site.service.fetch(`/v1/account/environments/${environmentId}/grant`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${account.sessionToken}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({ key: device.key }),
  });
  return { status: response.status, body: (await response.json()) as { grant?: string } };
}

async function grantFor(device: TestDevice, environmentId = target.environmentId) {
  const { status, body } = await requestGrant(owner, environmentId, device);
  expect(status).toBe(200);
  if (!body.grant) throw new Error("Missing grant.");
  return body.grant;
}

/** Present the grant inside the tunnel by fetching and signing a grant-purpose challenge first. */
async function redeem(device: TestDevice, grant: string) {
  const proof = await proveGrant(target, device);
  return environmentRequest(target, "/api/grant", { ...proof, grant });
}

async function connect(device: TestDevice) {
  return openTestChannel(target, device);
}

function startHostDaemon() {
  return runHostDaemon(env);
}

test.beforeAll(async ({ browser }) => {
  root = mkdtempSync("/tmp/hb-grant-");
  site = await startAccountSite();
  const d1 = await site.service.d1();
  // Fixed signing key must be seeded before the Service signs its first JWT so forged-token tests can sign with the same key.
  await seedSigningKey(d1);
  owner = await createTestAccount(d1, { name: "ada" });
  // Local approval requires the daemon to verify the CLI's process ancestry against Core.
  core = await startCore(join(root, "core"), "grant-approval");
  env = {
    ...process.env,
    HOME: root,
    HC_SOCKET: core.socketPath,
    SIGO_CORE_SOCKETS: "[]",
    SIGO_PORT: "0",
    SIGO_STATE_DIR: join(root, "state"),
    SIGO_SERVICE_ORIGIN: site.service.origin.origin,
  };
  delete env.SIGO_RELAY_ORIGIN;
  const page = await browser.newPage();
  await signInAs(page, site.service, owner.sessionToken);
  const login = runLogin(env);
  await page.goto((await login.verification).href);
  await page.getByRole("button", { name: "Confirm sign-in" }).click();
  const result = await login.exit;
  expect(result.code, result.output).toBe(0);
  await page.close();

  hostDaemon = startHostDaemon();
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
});

test.afterAll(async () => {
  await cleanUp(
    () => hostDaemon?.stop(),
    () => core?.stop(),
    () => site?.dispose(),
    () => {
      if (root) rmSync(root, { recursive: true, force: true });
    },
  );
});

test("a grant authorizes the channel and the trusted device can reconnect with its own key", async () => {
  const device = await createDevice();
  expect((await connect(device)).status.status).toBe("untrusted");

  const trusted = await redeem(device, await grantFor(device));
  expect(trusted.status).toBe(200);
  expect(trusted.session).toBeDefined();
  const session = trusted.session ?? null;
  const devices = await environmentRequest(
    target,
    "/api/devices",
    await proveDevice(target, device, "devices", session),
    session,
  );
  expect(devices.status).toBe(200);
  expect((devices.body as { devices: unknown[] }).devices).toHaveLength(1);

  // The persisted device key authenticates a new Secure channel.
  const again = await connect(device);
  expect(again.status.status).toBe("trusted");
  expect(again.session).not.toBe(session);
});

test("同一张 grant 重放被拒", async () => {
  const device = await createDevice();
  const grant = await grantFor(device);
  expect((await redeem(device, grant)).status).toBe(200);
  const replayed = await redeem(device, grant);
  expect(replayed.status).toBe(403);
  expect(replayed.body).toEqual({ error: "invalid_grant" });
  replayed.session?.close();
});

test("aud 指向别的环境的 grant 被拒", async () => {
  // Another computer on the same account: the Service issues a grant for it, and this computer rejects it.
  const elsewhere = createEnvironment();
  expect((await link(site.service, owner, elsewhere, "other-box")).status).toBe(200);
  const device = await createDevice();
  const rejected = await redeem(device, await grantFor(device, elsewhere.id));
  expect(rejected.status).toBe(403);
  expect(rejected.body).toEqual({ error: "invalid_grant" });
  expect((await connect(device)).status.status).toBe("untrusted");
});

test("cnf 与出示证明的设备密钥不符的 grant 被拒", async () => {
  const holder = await createDevice();
  const thief = await createDevice();
  const rejected = await redeem(thief, await grantFor(holder));
  expect(rejected.status).toBe(403);
  expect(rejected.body).toEqual({ error: "invalid_grant" });
  expect((await connect(thief)).status.status).toBe("untrusted");
});

test("其他账号申请 grant 被中继拒绝；即使拿到给别的账号签的 grant 也被环境拒绝", async () => {
  const other = await createTestAccount(await site.service.d1(), { name: "mallory" });
  const device = await createDevice();
  expect((await requestGrant(other, target.environmentId, device)).status).toBe(404);

  // Only occurs if the Service is compromised or mis-signs: a grant signed by the Service key for another account's `sub`, with all other claims valid.
  const thumbprint = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(
      `{"crv":"P-256","kty":"EC","x":"${device.key.x}","y":"${device.key.y}"}`,
    ),
  );
  const now = Math.floor(Date.now() / 1000);
  const generation = (await readLinkTag(site.service, owner, target.environmentId)).slice(1, -1);
  const forged = await signWithTestKey(
    {
      iss: site.service.origin.origin,
      sub: other.accountId,
      aud: target.environmentId,
      jti: crypto.randomUUID(),
      iat: now,
      exp: now + 60,
      cnf: { jkt: Buffer.from(thumbprint).toString("base64url") },
      link_generation: generation,
    },
    "sigo-grant+jwt",
  );
  const rejected = await redeem(device, forged);
  expect(rejected.status).toBe(403);
  expect(rejected.body).toEqual({ error: "invalid_grant" });

  // Control check: a grant signed by the same fixture with the owning account's `sub` redeems cleanly, proving rejection is solely due to account mismatch.
  const claims = {
    iss: site.service.origin.origin,
    sub: owner.accountId,
    aud: target.environmentId,
    jti: crypto.randomUUID(),
    iat: now,
    exp: now + 60,
    cnf: { jkt: Buffer.from(thumbprint).toString("base64url") },
  };
  const legacy = await signWithTestKey(claims, "sigo-grant+jwt");
  expect((await redeem(device, legacy)).body).toEqual({ error: "invalid_grant" });
  const genuine = await signWithTestKey(
    { ...claims, link_generation: generation },
    "sigo-grant+jwt",
  );
  expect((await redeem(device, genuine)).status).toBe(200);

  // An older Service reports the pair without the admission capability.
  const oldServiceAccess = new Access(join(root, "legacy-access"), {
    environmentId: target.environmentId,
    environmentKey: target.pin,
    linkedAccount: () => ({ service: site.service.origin.origin, accountId: owner.accountId }),
    readLinkStatus: async () => ({ linked: true }),
  });
  try {
    const { nonce, commitment } = await commitGrant(device);
    const accepted = await oldServiceAccess.redeemChannelGrant(
      { nonce, grant: legacy },
      { challenge: randomToken(), commitment, publicKey: device.publicKey },
    );
    expect(accepted).toEqual({ trusted: true });
  } finally {
    oldServiceAccess.close();
  }
});

test("账号 JWT 不能当 grant 用：typ 与 aud 都不是 grant 的", async () => {
  const device = await createDevice();
  const rejected = await redeem(device, target.accountToken);
  expect(rejected.status).toBe(403);
  expect(rejected.body).toEqual({ error: "invalid_grant" });
});

test("relinking the same Account blocks stale grant and remote approval while preserving local approval", async ({
  page,
}) => {
  const { service } = site;
  const tag = await readLinkTag(service, owner, target.environmentId);
  const approver = await createDevice();
  expect((await redeem(approver, await grantFor(approver))).status).toBe(200);
  const newDevice = await createDevice();
  const staleGrant = await grantFor(newDevice);

  expect(runDevices(env, "approval", "on").code).toBe(0);
  const requester = await createDevice();
  const pending = await redeem(requester, await grantFor(requester));
  expect(pending.status).toBe(202);
  const deviceId = createHash("sha256")
    .update(
      createPublicKey({ key: requester.key, format: "jwk" }).export({
        format: "der",
        type: "spki",
      }),
    )
    .digest("hex");

  await hostDaemon.stop();
  const unlinked = await service.fetch(`/v1/account/environments/${target.environmentId}`, {
    method: "DELETE",
    headers: { Authorization: `Bearer ${owner.sessionToken}`, "If-Match": tag },
  });
  expect(unlinked.status).toBe(204);
  await signInAs(page, service, owner.sessionToken);
  const login = runLogin(env);
  try {
    await page.goto((await login.verification).href);
    await page.getByRole("button", { name: "Confirm sign-in" }).click();
    const result = await login.exit;
    expect(result.code, result.output).toBe(0);
  } finally {
    login.stop();
  }
  expect(await readLinkTag(service, owner, target.environmentId)).not.toBe(tag);
  hostDaemon = startHostDaemon();
  await hostDaemon.origin;
  let session: TestEnvironmentChannel | undefined;
  await expect(async () => {
    const connected = await connect(approver);
    expect(connected.status.status).toBe("trusted");
    session = connected.session ?? undefined;
  }).toPass({ timeout: 20_000 });
  if (!session) throw new Error("Missing trusted device session.");

  const approve = await environmentRequest(
    target,
    "/api/approvals/approve",
    {
      ...(await proveDevice(target, approver, "approve", session)),
      deviceId,
    },
    session,
  );
  expect(approve.status).toBe(404);
  expect((await connect(requester)).status.status).toBe("untrusted");
  const localApproval = await runDevicesAsync(env, "approve", deviceId.slice(0, 12));
  expect(localApproval.code, localApproval.output).toBe(0);
  expect((await connect(requester)).status.status).toBe("trusted");

  const relaxed = await runDevicesAsync(env, "approval", "off");
  expect(relaxed.code, relaxed.output).toBe(0);
  expect((await redeem(newDevice, staleGrant)).body).toEqual({ error: "invalid_grant" });
  expect((await connect(newDevice)).status.status).toBe("untrusted");
  expect((await redeem(newDevice, await grantFor(newDevice))).status).toBe(200);
});
