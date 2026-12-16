import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";

import { expect, test } from "@playwright/test";
import { z } from "zod";

import { createTestAccount } from "../../apps/server/test/accounts.ts";
import { createEnvironment, link, readLinkTag } from "../../apps/server/test/environments.ts";
import type { TestService } from "../../apps/server/test/service.ts";
import { beginChannelGrant } from "../../contexts/access/src/channel-client.ts";
import { AccountApi } from "../../contexts/accounts/src/client.ts";
import { createdPersonalAccessTokenSchema } from "../../contexts/accounts/src/contract.ts";
import {
  beginProtoChannelGrant,
  createProtoChannelTopicHandler,
} from "../../contexts/environment/src/client/proto-relay.ts";
import { ENVIRONMENT_STREAM_PATH } from "../../contexts/environment/src/contract.ts";
import {
  createCertifiedChannelConnector,
  createChannelManager,
  openRelayCarrier,
  type ChannelManagerOptions,
  type ChannelRead,
} from "../../contexts/relay/src/channel-client.ts";
import {
  CHANNEL_PING_PATH,
  readEnvironmentLinkETag,
  type TopicCursor,
} from "../../contexts/relay/src/contract.ts";
import {
  acceptProtoEarlyInboxTopic,
  openProtoInboxDisplayChannelRead,
  streamProtoInboxTopic,
} from "../../contexts/terminals/src/client/proto-inbox.ts";
import {
  INBOX_DISPLAY_SUBSCRIPTION_PATH,
  INBOX_SUBSCRIPTION_PATH,
  TERMINAL_PREVIEWS_PATH,
  TERMINAL_RECORDS_PATH,
} from "../../contexts/terminals/src/contract.ts";
import { encodeOpenHeader } from "../../packages/daemon-protocol/src/index.ts";
import { startLocalService } from "./account-fixture.ts";
import { cleanUp, startCore, type ProbeReading } from "./core-fixture.ts";
import type { TestEnvironmentChannel } from "./environment-client.ts";
import {
  createDevice,
  environmentRequest,
  proveGrant,
  type EnvironmentTarget,
  type TestDevice,
} from "./environment-client.ts";
import { runHostDaemon, runSigoCapture, startSigoCapture } from "./host-daemon-fixture.ts";
import {
  isProtoTestBackend,
  protoEnvironmentFetch,
  TERMINAL_RECORDS_MUX_METHOD,
} from "./proto-backend/index.ts";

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
  sourceDaemonOrigin(): Promise<string>;
  browserAccountSession: string;
  destinationSocket: string;
  destinationOrigin(): Promise<string>;
  sourceProbe(): Promise<ProbeReading>;
  destinationProbe(): Promise<ProbeReading>;
  clientEnv(env: NodeJS.ProcessEnv): NodeJS.ProcessEnv;
  run: Run;
  runNew: Run;
  runAsync(env: NodeJS.ProcessEnv, ...args: string[]): ReturnType<typeof startSigoCapture>;
  restartSource(env?: NodeJS.ProcessEnv, executable?: string, fixtureInput?: string): Promise<void>;
  stopSource(): Promise<void>;
  restartDestination(
    env?: NodeJS.ProcessEnv,
    executable?: string,
    fixtureInput?: string,
  ): Promise<void>;
  destinationLog(): string;
  stopDestination(): Promise<void>;
  registerLegacy(): ReturnType<typeof registerLegacyComputer>;
  trustSourceDevice(): Promise<{
    target: EnvironmentTarget;
    device: TestDevice;
    session: TestEnvironmentChannel;
  }>;
}

/** Restore the attachment written by the retired Relay after authenticated Host admission. */
export async function registerLegacyComputer(
  service: TestService,
  account: Awaited<ReturnType<typeof createTestAccount>>,
  name: string,
) {
  const environment = createEnvironment();
  expect((await link(service, account, environment, name)).status).toBe(200);
  const generation = readEnvironmentLinkETag(await readLinkTag(service, account, environment.id));
  if (!generation) throw new Error("Missing linked Computer generation.");
  await service.restoreRetiredHost(environment.id, generation);
  return { environmentId: environment.id };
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
  const useProto = isProtoTestBackend();
  const grantStarter = useProto ? beginProtoChannelGrant : beginChannelGrant;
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
        grantStarter(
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
  const protoOptions: Pick<
    ChannelManagerOptions,
    "openProtoRequest" | "openProtoTopic" | "acceptProtoEarlyTopic" | "openProtoStream"
  > = useProto
    ? {
        openProtoRequest(session, path, body, options) {
          if (path === CHANNEL_PING_PATH) return undefined;
          if (path === INBOX_DISPLAY_SUBSCRIPTION_PATH) {
            return openProtoInboxDisplayChannelRead(session, body, options.signal);
          }
          return (async (): Promise<ChannelRead> => {
            const { response } = await protoEnvironmentFetch(
              path,
              JSON.stringify(body ?? {}),
              session,
              options.signal ?? new AbortController().signal,
            );
            const headers: Record<string, string> = {};
            response.headers.forEach((value, key) => {
              headers[key] = value;
            });
            return {
              head: { status: response.status, headers },
              body: {
                async *[Symbol.asyncIterator]() {
                  const reader = response.body?.getReader();
                  if (!reader) return;
                  try {
                    while (true) {
                      const next = await reader.read();
                      if (next.done) break;
                      yield new Uint8Array(next.value);
                    }
                  } finally {
                    await reader.cancel().catch(() => undefined);
                    reader.releaseLock();
                  }
                },
              },
            };
          })();
        },
        openProtoTopic(session, topic, cursor: TopicCursor | undefined, signal) {
          if (topic.path === INBOX_SUBSCRIPTION_PATH) {
            return streamProtoInboxTopic(session, cursor, signal);
          }
          if (topic.path === ENVIRONMENT_STREAM_PATH) {
            return createProtoChannelTopicHandler()(session, topic, cursor, signal);
          }
          if (topic.path === "/api/layout/watch") {
            return (async function* () {
              const { watchProtoLayoutFrames } =
                await import("../../contexts/layout/src/client/proto-layout.ts");
              const { parseLayoutView } = await import("../../contexts/layout/src/client.ts");
              const { layoutWatchTargetSchema } =
                await import("../../contexts/layout/src/contract.ts");
              const { applyTopicPatch } = await import("../../contexts/relay/src/contract.ts");
              const { createDaemonRpcClient } =
                await import("../../packages/daemon-protocol/src/index.ts");
              const parsed = layoutWatchTargetSchema.safeParse(topic.request?.(cursor) ?? {});
              if (!parsed.success) return;
              const coreIds = "coreIds" in parsed.data ? parsed.data.coreIds : [parsed.data.coreId];
              const rpc = createDaemonRpcClient(session, { acceptServerStreams: false });
              let lastCursor: TopicCursor | undefined = cursor;
              let pendingFull: Record<string, unknown> | undefined;
              let caughtUp = false;
              try {
                for await (const frame of watchProtoLayoutFrames(rpc, coreIds, cursor, signal)) {
                  if (frame.kind === "caught-up") {
                    if (pendingFull) {
                      const value = pendingFull;
                      pendingFull = undefined;
                      lastCursor = frame.cursor;
                      yield { kind: "snapshot" as const, cursor: frame.cursor, apply: () => value };
                    }
                    if (!caughtUp) {
                      caughtUp = true;
                      lastCursor = frame.cursor;
                      yield { kind: "caught-up" as const, cursor: frame.cursor };
                    }
                    continue;
                  }
                  if (frame.kind === "patch") {
                    const coreId = frame.coreId || coreIds[0];
                    if (!coreId || !lastCursor) continue;
                    const patchOps: unknown = JSON.parse(frame.patchJson);
                    const from = lastCursor;
                    lastCursor = frame.cursor;
                    yield {
                      kind: "changes" as const,
                      from,
                      cursor: frame.cursor,
                      apply(previous: unknown) {
                        const map = (previous as Record<string, unknown> | undefined) ?? {};
                        const before = map[coreId];
                        if (!before) return map;
                        return {
                          ...map,
                          [coreId]: parseLayoutView(applyTopicPatch(before, patchOps)),
                        };
                      },
                    };
                    continue;
                  }
                  const coreId = frame.event.coreId ?? coreIds[0];
                  if (!coreId) continue;
                  const view = parseLayoutView({
                    ...frame.event.snapshot,
                    ...(frame.event.places && { places: frame.event.places }),
                    ...(frame.event.home && { home: frame.event.home }),
                  });
                  if (!caughtUp) {
                    pendingFull ??= {};
                    pendingFull[coreId] = view;
                    if (frame.cursor) lastCursor = frame.cursor;
                  } else if (frame.cursor) {
                    const from = lastCursor;
                    lastCursor = frame.cursor;
                    if (from) {
                      yield {
                        kind: "changes" as const,
                        from,
                        cursor: frame.cursor,
                        apply(previous: unknown) {
                          const map = (previous as Record<string, unknown> | undefined) ?? {};
                          return { ...map, [coreId]: view };
                        },
                      };
                    } else {
                      yield {
                        kind: "snapshot" as const,
                        cursor: frame.cursor,
                        apply: () => ({ [coreId]: view }),
                      };
                    }
                  }
                }
              } finally {
                rpc.dispose();
              }
            })();
          }
          if (topic.path === TERMINAL_PREVIEWS_PATH) {
            return (async function* () {
              const { terminalPreviewsRequestSchema } =
                await import("../../contexts/terminals/src/contract.ts");
              const { createDaemonRpcClient, TerminalDirectoryService } =
                await import("../../packages/daemon-protocol/src/index.ts");
              const parsed = terminalPreviewsRequestSchema.safeParse(topic.request?.(cursor) ?? {});
              if (!parsed.success) return;
              const rpc = createDaemonRpcClient(session, { acceptServerStreams: false });
              let lastCursor: TopicCursor | undefined = cursor;
              let caughtUp = false;
              try {
                for await (const frame of rpc.serverStream(
                  TerminalDirectoryService.method.streamTerminalPreviews,
                  {
                    references: parsed.data.references,
                    ...(parsed.data.lines !== undefined && { lines: parsed.data.lines }),
                    resumeCursor: cursor
                      ? { generation: cursor.generation, seq: cursor.seq }
                      : { generation: "", seq: 0 },
                  },
                  { signal, priority: "metadata", compressible: true },
                )) {
                  const frameCursor: TopicCursor | undefined =
                    frame.cursor && frame.cursor.generation && frame.cursor.seq > 0
                      ? { generation: frame.cursor.generation, seq: frame.cursor.seq }
                      : undefined;
                  if (frame.event.case === "caughtUp") {
                    const c =
                      frame.event.value.cursor &&
                      frame.event.value.cursor.generation &&
                      frame.event.value.cursor.seq > 0
                        ? {
                            generation: frame.event.value.cursor.generation,
                            seq: frame.event.value.cursor.seq,
                          }
                        : (frameCursor ?? lastCursor);
                    if (!caughtUp && c) {
                      caughtUp = true;
                      lastCursor = c;
                      yield { kind: "caught-up" as const, cursor: c };
                    }
                    continue;
                  }
                  if (frame.event.case === "snapshot") {
                    const c = frameCursor ?? {
                      generation: crypto.randomUUID(),
                      seq: frame.revision,
                    };
                    lastCursor = c;
                    const value = { ...frame.event.value.previews };
                    yield { kind: "snapshot" as const, cursor: c, apply: () => value };
                    continue;
                  }
                  if (frame.event.case === "delta") {
                    if (!frameCursor || !lastCursor) continue;
                    const from = lastCursor;
                    lastCursor = frameCursor;
                    const removes = [...frame.event.value.removes];
                    const upserts = { ...frame.event.value.upserts };
                    yield {
                      kind: "changes" as const,
                      from,
                      cursor: frameCursor,
                      apply(previous: unknown) {
                        const next: Record<string, string> = {
                          ...(previous as Record<string, string> | undefined),
                        };
                        for (const removed of removes) delete next[removed];
                        for (const [k, v] of Object.entries(upserts)) next[k] = v;
                        return next;
                      },
                    };
                  }
                }
              } finally {
                rpc.dispose();
              }
            })();
          }
          return undefined;
        },
        acceptProtoEarlyTopic(stream, topic, cursor, signal) {
          if (topic.path !== INBOX_SUBSCRIPTION_PATH) return undefined;
          return acceptProtoEarlyInboxTopic(stream, cursor, signal);
        },
        openProtoStream(session, path, options, signal) {
          if (path !== TERMINAL_RECORDS_PATH) return undefined;
          return Promise.resolve().then(() => {
            signal?.throwIfAborted();
            const stream = session.openStream({
              ...options,
              compressible: false,
              metadata: encodeOpenHeader({
                method: TERMINAL_RECORDS_MUX_METHOD,
                deadlineMs: 0,
                traceId: "",
              }),
            });
            const cancel = () => stream.reset();
            signal?.addEventListener("abort", cancel, { once: true });
            void stream.finished.then(() => signal?.removeEventListener("abort", cancel));
            return {
              stream,
              opened: {
                head: { status: 200, headers: {} },
                body: stream.messages,
              },
            };
          });
        },
      }
    : {};
  return createChannelManager({
    connect: (_id, early, signal) => connect(early, signal),
    ...protoOptions,
  });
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
    restoreRetiredHost?: boolean;
  } = {},
) {
  const root = mkdtempSync("/tmp/sigo-remote-");
  const { service } = await startLocalService({
    webOrigin: fixture.webOrigin ?? "https://web.example.test",
    ...(fixture.bindings && { bindings: fixture.bindings }),
    ...(fixture.persistService && { persistRoot: join(root, "service") }),
    ...(fixture.rejectStandbyCommit && { rejectStandbyCommit: true }),
    ...(fixture.restoreRetiredHost && { restoreRetiredHost: true }),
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
      async sourceDaemonOrigin() {
        if (!source) throw new Error("Source Host daemon is unavailable.");
        return source.origin;
      },
      browserAccountSession: account.sessionToken,
      destinationSocket: destinationCore.socketPath,
      async destinationOrigin() {
        if (!destination) throw new Error("Destination Host daemon is unavailable.");
        return destination.origin;
      },
      sourceProbe: sourceCore.probe,
      destinationProbe: destinationCore.probe,
      destinationLog: () => destination?.output() ?? "",
      registerLegacy: () => registerLegacyComputer(service, account, "Legacy test computer"),
      clientEnv: (env) => ({ ...env, SIGO_TOKEN: token }),
      run,
      runNew,
      runAsync: (env, ...args) =>
        startSigoCapture({ ...env, SIGO_TOKEN: token }, ["--json", ...args]),
      async restartSource(env = from, executable, fixtureInput) {
        await source?.stop();
        source = runHostDaemon(env, 15_000, false, executable, fixtureInput);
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
          account: { service: service.origin, session: account.sessionToken },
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
      async restartDestination(env = to, executable, fixtureInput) {
        await destination?.stop();
        destination = runHostDaemon(env, 15_000, false, executable, fixtureInput);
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
