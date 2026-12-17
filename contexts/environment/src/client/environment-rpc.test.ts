import {
  CorePowerEventKind,
  CorePowerState,
  CoreSelectOutcome,
  createDaemonRpcServer,
  DaemonRpcError,
  DirectoryFreshness,
  DOMAIN_CODES,
  EnvironmentSnapshotReason,
  EnvironmentStreamService,
  LocalCoreConnectionState,
  StatusCode,
  type DaemonRpcServer,
} from "@sigo/daemon-protocol";
import { createFakeRpcClient } from "@sigo/daemon-protocol/testing";
import { TopicUnavailable, type TopicPublication } from "@sigo/relay/channel-client";
import { createMemoryCarrierPair, openLocalSession, type Session } from "@sigo/secure-channel";
import { expect, onTestFinished, test } from "vitest";

import {
  environmentTopic,
  getAccountLinkStatus,
  getCoreLog,
  getCoreState,
  getHostDaemonStatus,
  linkAccount,
  readEnvironmentDirectory,
  reportCorePower,
  selectCore,
  type EnvironmentSnapshotEvent,
} from "../client.ts";

const GENERATION = "0ac42c3c-6eb3-4346-98e4-31a73b3d5b55";

async function serve(setup: (server: DaemonRpcServer) => void): Promise<Session> {
  const [clientCarrier, serverCarrier] = createMemoryCarrierPair();
  const [client, server] = await Promise.all([
    openLocalSession(clientCarrier, "initiator"),
    openLocalSession(serverCarrier, "responder"),
  ]);
  setup(createDaemonRpcServer(server));
  onTestFinished(() => {
    client.close();
    server.close();
  });
  return client;
}

/** Apply publications in order, as the channel manager does, and stop after `count` of them. */
async function follow(
  publications: AsyncIterable<TopicPublication<EnvironmentSnapshotEvent>>,
  count: number,
) {
  const kinds: string[] = [];
  let value: EnvironmentSnapshotEvent | undefined;
  let cursor: unknown;
  for await (const frame of publications) {
    kinds.push(frame.kind);
    cursor = frame.cursor;
    if (frame.kind === "snapshot") value = frame.apply();
    if (frame.kind === "changes" && value) value = frame.apply(value);
    if (kinds.length === count) break;
  }
  return { kinds, value, cursor };
}

const localCore = {
  state: LocalCoreConnectionState.CONNECTED,
  generation: 3,
  freshness: DirectoryFreshness.FRESH,
};
const terminal = { terminalId: "t1", title: "zsh", state: "running" };
const directory = {
  environmentId: "env-1",
  name: "Mac mini",
  freshness: DirectoryFreshness.FRESH,
  cores: [{ coreId: "core-1", name: "main", terminals: [terminal] }],
};

test("core management calls carry typed requests and decode typed replies", async () => {
  const calls: { method: string; input: unknown }[] = [];
  const rpc = createFakeRpcClient(({ method, input }) => {
    calls.push({ method, input });
    switch (method) {
      case "GetCoreState":
        return {
          current: {
            source: { kind: "selected", sockets: ["/tmp/core.sock"] },
            state: "reachable",
            coreIds: ["core-1"],
          },
          candidates: [
            { socket: "/tmp/core.sock", state: "reachable", coreId: "core-1", terminals: 2 },
            { socket: "/tmp/old.sock", state: "unreachable" },
          ],
        };
      case "SelectCore":
        return { outcome: CoreSelectOutcome.SELECTED };
      case "GetCoreLog":
        return { entries: [{ atMs: 10, kind: "connected", detail: "Core connected." }] };
      case "ReportCorePower":
        return { state: CorePowerState.PROBING };
      case "GetHostDaemonStatus":
        return { host: "desktop", pid: 42, startedAtMs: 1_000 };
      default:
        return { linked: { service: "https://sigo.example", accountId: "account-1" } };
    }
  });

  await expect(getCoreState(rpc)).resolves.toEqual({
    current: {
      source: { kind: "selected", sockets: ["/tmp/core.sock"] },
      state: "reachable",
      coreIds: ["core-1"],
    },
    candidates: [
      { socket: "/tmp/core.sock", state: "reachable", coreId: "core-1", terminals: 2 },
      { socket: "/tmp/old.sock", state: "unreachable" },
    ],
  });
  await expect(selectCore(rpc, "/tmp/core.sock")).resolves.toBe("selected");
  await expect(getCoreLog(rpc)).resolves.toMatchObject([{ at: 10, kind: "connected" }]);
  await expect(reportCorePower(rpc, { event: "resume", at: 99 })).resolves.toEqual({
    ok: true,
    state: "probing",
  });
  await expect(getHostDaemonStatus(rpc)).resolves.toEqual({
    host: "desktop",
    pid: 42,
    startedAt: 1_000,
  });
  const linked = {
    linked: { service: "https://sigo.example", accountId: "account-1" },
    login: null,
  };
  await expect(getAccountLinkStatus(rpc)).resolves.toEqual(linked);
  await expect(linkAccount(rpc, { service: "https://sigo.example" })).resolves.toEqual(linked);

  expect(calls[1]?.input).toMatchObject({ socket: "/tmp/core.sock" });
  expect(calls[3]?.input).toMatchObject({ event: CorePowerEventKind.RESUME, atMs: 99 });
  expect(calls.at(-1)).toMatchObject({
    method: "LinkAccount",
    input: { service: "https://sigo.example" },
  });
});

test("a refused core management call keeps its typed status and domain code", async () => {
  const rpc = createFakeRpcClient(() => {
    throw new DaemonRpcError(StatusCode.PERMISSION_DENIED, DOMAIN_CODES.OWNER_ONLY, "Owner only.");
  });
  await expect(getCoreState(rpc)).rejects.toMatchObject({
    status: StatusCode.PERMISSION_DENIED,
    domainCode: "owner_only",
  });
});

test("the directory read forwards refresh and fails when the daemon has no directory", async () => {
  const inputs: unknown[] = [];
  const rpc = createFakeRpcClient(({ method, input }) => {
    expect(method).toBe("ListDirectory");
    inputs.push(input);
    return inputs.length === 1 ? { directory } : {};
  });
  await expect(readEnvironmentDirectory(rpc, { refresh: true })).resolves.toEqual({
    environmentId: "env-1",
    name: "Mac mini",
    freshness: "fresh",
    cores: [
      {
        coreId: "core-1",
        name: "main",
        terminals: [{ terminalId: "t1", name: null, title: "zsh", state: "live" }],
      },
    ],
  });
  expect(inputs[0]).toMatchObject({ refresh: true });
  await expect(readEnvironmentDirectory(rpc)).rejects.toMatchObject({
    domainCode: "core_unavailable",
  });
});

test("the Environment topic folds typed deltas into one snapshot and resumes its cursor", async () => {
  const requests: unknown[] = [];
  const session = await serve((server) => {
    server.handleServerStream(
      EnvironmentStreamService.method.streamEnvironment,
      async function* (request) {
        requests.push(request.resumeCursor);
        yield {
          event: {
            case: "snapshot",
            value: {
              revision: 4,
              generation: 3,
              reason: EnvironmentSnapshotReason.INITIAL,
              incarnation: GENERATION,
              directory,
              localCore,
            },
          },
        };
        yield {
          event: { case: "caughtUp", value: { cursor: { generation: GENERATION, seq: 4 } } },
        };
        yield {
          event: {
            case: "delta",
            value: {
              revision: 5,
              generation: 3,
              coreId: "core-1",
              upserts: [{ terminalId: "t2", title: "vim", state: "running" }],
              removes: ["t1"],
            },
          },
        };
      },
    );
  });
  const cursor = { generation: GENERATION, seq: 2 };
  const followed = await follow(
    environmentTopic.open(session, cursor, AbortSignal.timeout(5_000)),
    3,
  );
  expect(requests).toMatchObject([cursor]);
  expect(followed.kinds).toEqual(["snapshot", "caught-up", "changes"]);
  expect(followed.cursor).toEqual({ generation: GENERATION, seq: 5 });
  expect(followed.value?.directory.cores[0]?.terminals.map(({ terminalId }) => terminalId)).toEqual(
    ["t2"],
  );
});

test("the Environment topic reports an unreachable core as unavailable", async () => {
  const session = await serve((server) => {
    server.handleServerStream(
      EnvironmentStreamService.method.streamEnvironment,
      // oxlint-disable-next-line require-yield -- the daemon refuses before the first frame
      async function* () {
        throw new DaemonRpcError(StatusCode.UNAVAILABLE, "core_unavailable", "No core.");
      },
    );
  });
  await expect(
    follow(environmentTopic.open(session, undefined, AbortSignal.timeout(5_000)), 1),
  ).rejects.toBeInstanceOf(TopicUnavailable);
});
