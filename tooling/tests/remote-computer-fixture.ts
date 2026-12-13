import { createHash, sign } from "node:crypto";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";

import { expect, test } from "@playwright/test";
import { z } from "zod";

import {
  hostDaemonChallengeMessage,
  RELAY_CHALLENGE,
  RELAY_LATENCY,
  RELAY_PROOF,
  RELAY_PROTOCOL,
  RELAY_READY,
} from "#test-fixtures/relay-contract";

import { createTestAccount } from "../../apps/server/test/accounts.ts";
import { createEnvironment, link } from "../../apps/server/test/environments.ts";
import type { TestService } from "../../apps/server/test/service.ts";
import { beginChannelGrant } from "../../contexts/access/src/channel-client.ts";
import { AccountApi } from "../../contexts/accounts/src/client.ts";
import { createdPersonalAccessTokenSchema } from "../../contexts/accounts/src/contract.ts";
import {
  createCertifiedChannelConnector,
  createChannelManager,
  openRelayCarrier,
} from "../../contexts/relay/src/channel-client.ts";
import { startLocalService } from "./account-fixture.ts";
import { cleanUp, startCore, type ProbeReading } from "./core-fixture.ts";
import {
  createDevice,
  environmentRequest,
  proveGrant,
  type EnvironmentTarget,
  type TestDevice,
} from "./environment-client.ts";
import { runHostDaemon, runSigoCapture, startSigoCapture } from "./host-daemon-fixture.ts";

const catalog = z.object({
  computers: z.array(z.object({ id: z.string(), online: z.boolean(), local: z.boolean() })),
});
type Run = (env: NodeJS.ProcessEnv, ...args: string[]) => ReturnType<typeof runSigoCapture>;
interface Computers {
  service: TestService;
  account: Awaited<ReturnType<typeof createTestAccount>>;
  from: NodeJS.ProcessEnv;
  to: NodeJS.ProcessEnv;
  id: string;
  sourceSocket: string;
  sourceOrigin: string;
  browserAccountSession: string;
  destinationSocket: string;
  sourceProbe(): Promise<ProbeReading>;
  destinationProbe(): Promise<ProbeReading>;
  clientEnv(env: NodeJS.ProcessEnv): NodeJS.ProcessEnv;
  run: Run;
  runNew: Run;
  runAsync(env: NodeJS.ProcessEnv, ...args: string[]): ReturnType<typeof startSigoCapture>;
  restartSource(env?: NodeJS.ProcessEnv, executable?: string): Promise<void>;
  stopSource(): Promise<void>;
  restartDestination(env?: NodeJS.ProcessEnv, executable?: string): Promise<void>;
  destinationLog(): string;
  stopDestination(): Promise<void>;
  registerLegacy(): ReturnType<typeof registerLegacyComputer>;
  trustSourceDevice(): Promise<{ target: EnvironmentTarget; device: TestDevice; session: string }>;
}

/** Relay-facing behavior of a Host daemon that supports only v1, with no channel certificate. */
export async function registerLegacyComputer(
  service: TestService,
  account: Awaited<ReturnType<typeof createTestAccount>>,
  name: string,
) {
  const environment = createEnvironment();
  expect((await link(service, account, environment, name)).status).toBe(200);
  const url = new URL(`/v1/environments/${environment.id}/companion`, service.relayOrigin);
  url.protocol = url.protocol === "http:" ? "ws:" : "wss:";
  url.searchParams.set("key", environment.publicKey);
  const socket = new WebSocket(url, RELAY_PROTOCOL);
  try {
    await new Promise<void>((resolve, reject) => {
      const timeout = setTimeout(
        () => reject(new Error("Legacy Host daemon did not register.")),
        5_000,
      );
      socket.addEventListener("message", ({ data }: MessageEvent<unknown>) => {
        if (typeof data !== "string") return;
        if (data.startsWith(RELAY_CHALLENGE)) {
          const message = hostDaemonChallengeMessage(
            environment.id,
            data.slice(RELAY_CHALLENGE.length),
          );
          const proof = sign("sha256", Buffer.from(message), {
            key: environment.signingKey,
            dsaEncoding: "ieee-p1363",
          });
          socket.send(RELAY_PROOF + proof.toString("base64url"));
        } else if (data === RELAY_READY) {
          clearTimeout(timeout);
          socket.send(RELAY_LATENCY + "1");
          resolve();
        }
      });
      socket.addEventListener(
        "close",
        () => {
          clearTimeout(timeout);
          reject(new Error("Legacy Host daemon control socket closed."));
        },
        { once: true },
      );
    });
    return { environmentId: environment.id, stop: () => socket.close() };
  } catch (error) {
    socket.close();
    throw error;
  }
}

/** Use production relay admission and mux against a real Host daemon in protocol-focused tests. */
export async function fixtureSecureChannel(
  service: TestService,
  account: Awaited<ReturnType<typeof createTestAccount>>,
  environmentId: string,
  device: TestDevice,
  enroll = false,
) {
  const api = new AccountApi(service.origin, { bearer: () => account.sessionToken });
  const [directory, token] = await Promise.all([api.readEnvironments(), api.readAccountToken()]);
  const environment = directory.environments.find(({ id }) => id === environmentId);
  if (!environment?.channelKeyCertificate) throw new Error("Missing Environment certificate.");
  const connect = createCertifiedChannelConnector({
    environmentId,
    identityPin: environment.publicKey,
    certificate: environment.channelKeyCertificate,
    device: {
      publicKey: Buffer.concat([
        Buffer.of(4),
        Buffer.from(device.key.x, "base64url"),
        Buffer.from(device.key.y, "base64url"),
      ]),
      sign: (bytes) => device.sign(bytes),
    },
    carrier: (signal) =>
      openRelayCarrier(
        service.relayOrigin,
        environmentId,
        token,
        signal,
        (url, protocols) =>
          new WebSocket(url, {
            protocols,
            headers: { Origin: service.webOrigin },
          } as unknown as string[]),
      ).carrier,
    ...(enroll && {
      enrollment: (signal) =>
        beginChannelGrant(
          {
            key: device.key,
            pin: environment.publicKey,
            sha256: async (bytes) => new Uint8Array(createHash("sha256").update(bytes).digest()),
            issueGrant: (key, active) => api.requestBootstrapGrant(environmentId, key, active),
            label: { name: "Test device", kind: "browser" },
          },
          signal,
        ),
    }),
  });
  return createChannelManager({ connect: (_id, early, signal) => connect(early, signal) });
}

export async function withComputers(
  check: (fixture: Computers) => Promise<void>,
  fixture: {
    destinationProbeMode?: "bracketed-paste";
    destinationInboxProbe?: boolean;
    destinationRequiresApproval?: boolean;
    bindings?: Record<string, string>;
    persistService?: boolean;
    webOrigin?: string;
    bootstrapRuntime?: boolean;
    rejectStandbyCommit?: boolean;
  } = {},
) {
  const root = mkdtempSync("/tmp/sigo-remote-");
  const { service } = await startLocalService({
    webOrigin: fixture.webOrigin ?? "https://web.example.test",
    ...(fixture.bindings && { bindings: fixture.bindings }),
    ...(fixture.persistService && { persistRoot: join(root, "service") }),
    ...(fixture.rejectStandbyCommit && { rejectStandbyCommit: true }),
  });
  let source: ReturnType<typeof runHostDaemon> | undefined;
  let destination: ReturnType<typeof runHostDaemon> | undefined;
  let sourceCore: Awaited<ReturnType<typeof startCore>> | undefined;
  let destinationCore: Awaited<ReturnType<typeof startCore>> | undefined;
  try {
    const account = await createTestAccount(await service.d1());
    const issued = await service.fetch("/api/auth/personal-access-token/create", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${account.sessionToken}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ name: "Remote Computer acceptance", expiresInDays: 30 }),
    });
    expect(issued.status).toBe(200);
    const { token } = createdPersonalAccessTokenSchema.parse(await issued.json());
    sourceCore = await startCore(join(root, "src"), "source-terminal");
    destinationCore = await startCore(join(root, "dst"), "destination-terminal", undefined, {
      ...(fixture.destinationProbeMode && { mode: fixture.destinationProbeMode }),
      ...(fixture.destinationInboxProbe && {
        probeReportsAgent: true,
        agent: { state: "working", createdMs: 1, statusMs: 2, turn: 1 },
      }),
    });
    const settings = (name: string, socket: string) => {
      const home = join(root, name);
      mkdirSync(home, { mode: 0o700 });
      return {
        PATH: process.env.PATH,
        HOME: home,
        HC_SOCKET: socket,
        SIGO_CORE_SOCKETS: "[]",
        SIGO_STATE_DIR: join(home, "state"),
        SIGO_SERVICE_ORIGIN: service.origin.origin,
        SIGO_PORT: "0",
        ...(process.env.SSL_CERT_FILE && { SSL_CERT_FILE: process.env.SSL_CERT_FILE }),
      };
    };
    const from = settings("source", sourceCore.socketPath);
    const to = settings("destination", destinationCore.socketPath);
    for (const env of [from, to]) {
      if (fixture.bootstrapRuntime) {
        const seeded = runSigoCapture(env, ["update", "--bootstrap"]);
        expect(seeded.code, seeded.output).toBe(0);
      }
      const link = runSigoCapture({ ...env, SIGO_TOKEN: token }, ["computer", "link", "--json"]);
      expect(link.code, link.output).toBe(0);
    }
    source = runHostDaemon(from, 15_000);
    destination = runHostDaemon(to, 15_000);
    const [sourceOrigin] = await Promise.all([source.origin, destination.origin]);
    const run = (env: NodeJS.ProcessEnv, ...args: string[]) =>
      runSigoCapture({ ...env, SIGO_TOKEN: token }, ["--json", ...args]);
    const runNew = (env: NodeJS.ProcessEnv, ...args: string[]) =>
      runSigoCapture(
        { ...env, SIGO_TOKEN: token },
        ["--json", ...args],
        "",
        process.env.SIGO_TEST_CLI_UPDATE,
      );
    if (fixture.destinationRequiresApproval !== false)
      expect(run(to, "device", "approval", "on").code).toBe(0);
    let id = "";
    await expect
      .poll(() => {
        const listed = catalog.parse(JSON.parse(run(to, "computer", "list").stdout));
        const local = listed.computers.find((item) => item.local);
        id = local?.id ?? "";
        return local?.online;
      })
      .toBe(true);

    await check({
      service,
      account,
      from,
      to,
      id,
      sourceSocket: sourceCore.socketPath,
      sourceOrigin,
      browserAccountSession: account.sessionToken,
      destinationSocket: destinationCore.socketPath,
      sourceProbe: sourceCore.probe,
      destinationProbe: destinationCore.probe,
      destinationLog: () => destination?.output() ?? "",
      registerLegacy: () => registerLegacyComputer(service, account, "Legacy test computer"),
      clientEnv: (env) => ({ ...env, SIGO_TOKEN: token }),
      run,
      runNew,
      runAsync: (env, ...args) =>
        startSigoCapture({ ...env, SIGO_TOKEN: token }, ["--json", ...args]),
      async restartSource(env = from, executable) {
        await source?.stop();
        source = runHostDaemon(env, 15_000, false, executable);
        await source.origin;
      },
      async stopSource() {
        await source?.stop();
      },
      async trustSourceDevice() {
        const api = new AccountApi(service.origin, { bearer: () => account.sessionToken });
        const linked = (await api.readEnvironments()).environments.find((entry) => entry.id !== id);
        if (!linked) throw new Error("Missing source Computer.");
        const target = {
          relay: service.relayOrigin,
          webOrigin: service.webOrigin,
          environmentId: linked.id,
          pin: linked.publicKey,
          accountToken: await api.readAccountToken(),
        };
        const device = await createDevice();
        const grant = await api.requestBootstrapGrant(linked.id, device.key);
        const proof = await proveGrant(target, device);
        const registered = await environmentRequest(target, "/api/grant", {
          ...proof,
          grant,
          device: { name: "Approval device", kind: "phone" },
        });
        expect(registered.status).toBe(200);
        if (!registered.session) throw new Error("Missing trusted source session.");
        return { target, device, session: registered.session };
      },
      async stopDestination() {
        await destination?.stop();
      },
      async restartDestination(env = to, executable) {
        await destination?.stop();
        destination = runHostDaemon(env, 15_000, false, executable);
        await destination.origin;
        await expect
          .poll(
            () =>
              catalog
                .parse(JSON.parse(run(to, "computer", "list").stdout))
                .computers.find((item) => item.local)?.online,
          )
          .toBe(true);
      },
    });
  } catch (error) {
    if (fixture.bootstrapRuntime) {
      await test.info().attach("cutover-daemon-output", {
        body:
          destination
            ?.output()
            .split("\n")
            .filter((line) => !line.includes("?token="))
            .join("\n") ?? "",
        contentType: "text/plain",
      });
    }
    throw error;
  } finally {
    await cleanUp(
      () => source?.stop(),
      () => destination?.stop(),
      () => sourceCore?.stop(),
      () => destinationCore?.stop(),
      () => service.dispose(),
      () => rmSync(root, { recursive: true, force: true }),
    );
  }
}
