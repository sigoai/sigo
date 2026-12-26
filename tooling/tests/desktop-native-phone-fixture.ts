// A native Desktop on a linked computer plus a trusted phone over Relay v2 + Noise NK.
import { join } from "node:path";

import { expect } from "@playwright/test";
import { z } from "zod";

import { createTestAccount } from "../../apps/server/test/accounts.ts";
import { createdPersonalAccessTokenSchema } from "../../contexts/accounts/src/contract.ts";
import {
  terminalDirectorySchema,
  type ControlRecord,
} from "../../contexts/terminals/src/contract.ts";
import { startAccountSite, type AccountSite } from "./account-fixture.ts";
import type { NativeDesktopSession } from "./desktop-native-fixture.ts";
import {
  createDevice,
  environmentRequest,
  proveDevice,
  proveGrant,
  type EnvironmentTarget,
  type TestDevice,
  type TestEnvironmentChannel,
} from "./environment-client.ts";
import { runSigoCapture, trustNewDevices } from "./host-daemon-fixture.ts";
import { clientInstance, openDeviceRecords } from "./records-channel.ts";

const environmentsListSchema = z.object({
  environments: z.array(
    z.object({
      id: z.string(),
      publicKey: z.string(),
      online: z.boolean(),
    }),
  ),
});

/**
 * Links this computer to a test Account, starts Desktop and its Host daemon through `startDesktop`, and
 * trusts "Ada's iPhone" on it over the Relay.
 */
export async function setupLinkedDesktopWithPhone(
  root: string,
  coreSocket: string,
  startDesktop: (
    linkEnv: NodeJS.ProcessEnv,
    serviceOrigin: string,
  ) => Promise<NativeDesktopSession>,
): Promise<{
  site: AccountSite;
  app: NativeDesktopSession;
  target: EnvironmentTarget;
  phone: TestDevice;
  session: TestEnvironmentChannel;
}> {
  const site = await startAccountSite({ persistRoot: join(root, "service") });
  const owner = await createTestAccount(await site.service.d1(), { name: "ada" });

  const patRes = await site.service.fetch("/api/auth/personal-access-token/create", {
    method: "POST",
    headers: {
      Authorization: `Bearer ${owner.sessionToken}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({ name: "desktop-presence", expiresInDays: 7 }),
  });
  expect(patRes.status).toBe(200);
  const pat = createdPersonalAccessTokenSchema.parse(await patRes.json());
  const linkEnv: NodeJS.ProcessEnv = {
    ...process.env,
    HOME: root,
    XDG_RUNTIME_DIR: root,
    XDG_CONFIG_HOME: root,
    XDG_STATE_HOME: root,
    XDG_DATA_HOME: root,
    XDG_CACHE_HOME: root,
    SIGO_STATE_DIR: join(root, "state"),
    SIGO_SERVICE_ORIGIN: site.service.origin.origin,
    HC_SOCKET: coreSocket,
    SIGO_CORE_SOCKETS: "[]",
  };
  delete linkEnv.SIGO_RELAY_ORIGIN;
  const linked = runSigoCapture(
    linkEnv,
    ["computer", "link", "--token", "--json"],
    `${pat.token}\n`,
  );
  expect(linked.code, linked.output).toBe(0);
  trustNewDevices(linkEnv);

  const app = await startDesktop(linkEnv, site.service.origin.origin);

  let envRecord: { id: string; publicKey: string } | undefined;
  await expect(async () => {
    const res = await site.service.fetch("/v1/account/environments", {
      headers: { Authorization: `Bearer ${owner.sessionToken}` },
    });
    expect(res.status).toBe(200);
    const { environments } = environmentsListSchema.parse(await res.json());
    const found = environments.find((e) => e.online);
    expect(found).toBeDefined();
    envRecord = found;
  }).toPass({ timeout: 30_000 });

  const tokenRes = await site.service.fetch("/api/auth/token", {
    headers: { Authorization: `Bearer ${owner.sessionToken}` },
  });
  const accountToken = z.object({ token: z.string() }).parse(await tokenRes.json()).token;

  const target: EnvironmentTarget = {
    relay: site.service.relayOrigin,
    webOrigin: site.service.webOrigin,
    environmentId: envRecord!.id,
    pin: envRecord!.publicKey,
    accountToken,
    account: { service: site.service.origin, session: owner.sessionToken },
  };

  const phone = await createDevice();
  const grantRes = await site.service.fetch(
    `/v1/account/environments/${target.environmentId}/grant`,
    {
      method: "POST",
      headers: {
        Authorization: `Bearer ${owner.sessionToken}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ key: phone.key }),
    },
  );
  expect(grantRes.status).toBe(200);
  const { grant } = z.object({ grant: z.string() }).parse(await grantRes.json());
  const grantProof = await proveGrant(target, phone);
  const grantReply = await environmentRequest(target, "/api/grant", {
    ...grantProof,
    grant,
    device: { name: "Ada's iPhone", kind: "phone" },
  });
  expect(grantReply.status).toBe(200);
  return { site, app, target, phone, session: grantReply.session! };
}

/** The core that runs the probe terminal `t7`, as the phone sees it. */
export async function probeCore(
  target: EnvironmentTarget,
  device: TestDevice,
  session: TestEnvironmentChannel,
) {
  let coreId: string | undefined;
  await expect(async () => {
    const proof = await proveDevice(target, device, "directory", session);
    const reply = await environmentRequest(target, "/api/terminals", proof, session);
    expect(reply.status).toBe(200);
    const { cores } = terminalDirectorySchema.parse(reply.body);
    coreId = cores.find(({ terminals }) =>
      terminals.some(({ terminalId }) => terminalId === "t7"),
    )?.coreId;
    expect(coreId).toBeDefined();
  }).toPass({ timeout: 20_000 });
  return coreId!;
}

/** Mounts `t7` visibly from the phone and tracks its latest control record. */
export async function openPhoneMount(
  target: EnvironmentTarget,
  device: TestDevice,
  session: TestEnvironmentChannel,
  coreId: string,
) {
  const reference = { environmentId: target.environmentId, coreId, terminalId: "t7" };
  const { status, channel } = await openDeviceRecords(target, device, session);
  expect(status).toBe(200);
  const records = channel!;
  records.send({
    kind: "mount",
    mountId: 1,
    clientInstance,
    visible: true,
    reference,
    grid: { cols: 80, rows: 24 },
  });
  const state = {
    get control() {
      return records.records.findLast(
        (record): record is ControlRecord => record.kind === "control" && record.mountId === 1,
      );
    },
  };
  await expect.poll(() => state.control, { timeout: 15_000 }).toBeDefined();
  return { records, state, reference, close: () => records.close() };
}
