import {
  CORE_UNAVAILABLE_DOMAIN_CODE,
  createDaemonRpcServer,
  DaemonRpcError,
  LayoutService,
  PREVIEW_UNAVAILABLE_DOMAIN_CODE,
  StatusCode,
  TerminalDirectoryService,
  type DaemonRpcServer,
} from "@sigo/daemon-protocol";
import { type LayoutView } from "@sigo/layout/client";
import { TopicReader, TopicUnavailable, topicUpdates } from "@sigo/relay/channel-client";
import { createMemoryCarrierPair, openLocalSession } from "@sigo/secure-channel";
import { describe, expect, it, onTestFinished } from "vitest";

import { subscribeLayouts, subscribeTerminalPreviews } from "../environment-api.ts";
import { AccessRefused } from "../environment/join.ts";
import { fakeEnvironmentConnection } from "../test/environment-connection.ts";

const generation = "0ac42c3c-6eb3-4346-98e4-31a73b3d5b55";
const reference = { environmentId: "env-1", coreId: "core-1", address: "t1" };

function layoutSnapshot(version: number, spaceName: string) {
  const root = { id: "p1", type: "block", content: { type: "terminal", address: "t1" } };
  return {
    version,
    valueJson: JSON.stringify({
      spaces: [{ id: "s1", name: spaceName, tabs: [{ id: "tab1", root }] }],
    }),
  };
}

/**
 * Connects Mobile's `EnvironmentConnection.topic` directly to a live `openLocalSession` +
 * `createDaemonRpcServer`, applying `topic.open(session, ...)` publications just like `ChannelManager`.
 */
async function connectProtoTopicEnvironment(setup: (server: DaemonRpcServer) => void) {
  const [clientCarrier, serverCarrier] = createMemoryCarrierPair();
  const [clientSession, hostSession] = await Promise.all([
    openLocalSession(clientCarrier, "initiator"),
    openLocalSession(serverCarrier, "responder"),
  ]);
  const server = createDaemonRpcServer(hostSession);
  setup(server);
  onTestFinished(() => {
    server.dispose();
    clientSession.close();
    hostSession.close();
  });
  return fakeEnvironmentConnection({
    topic(definition, signal, seed) {
      return topicUpdates((push, fail) => {
        const controller = new AbortController();
        const active = AbortSignal.any([signal, controller.signal]);
        void (async () => {
          let current = seed?.value;
          try {
            for await (const pub of definition.open(clientSession, seed?.cursor, active)) {
              if (pub.kind === "snapshot") {
                current = pub.apply();
                push({ cursor: pub.cursor, value: current, live: false });
              } else if (pub.kind === "changes" && current !== undefined) {
                current = pub.apply(current);
                push({ cursor: pub.cursor, value: current, live: true });
              } else if (pub.kind === "caught-up" && current !== undefined) {
                push({ cursor: pub.cursor, value: current, live: true });
              }
            }
            fail(new Error("Stream ended."));
          } catch (error) {
            fail(error);
          }
        })();
        return () => controller.abort();
      }, signal);
    },
  });
}

describe("Mobile LayoutService & TerminalDirectoryService Protobuf contract", () => {
  it("streams LayoutService/WatchLayout snapshots and RFC 6902 patches through subscribeLayouts", async () => {
    const requests: unknown[] = [];
    const connection = await connectProtoTopicEnvironment((server) => {
      server.handleServerStream(LayoutService.method.watchLayout, async function* (req) {
        requests.push(req);
        yield {
          coreId: "core-1",
          cursor: { generation, seq: 1 },
          snapshot: layoutSnapshot(1, "Workspace"),
          places: { s1: "/repo" },
          home: "/Users/dev",
          pendingRepositories: [],
          repositoriesJson: {},
        };
        yield {
          cursor: { generation, seq: 1 },
          caughtUp: { cursor: { generation, seq: 1 } },
        };
        yield {
          coreId: "core-1",
          cursor: { generation, seq: 2 },
          patch: {
            coreId: "core-1",
            patchJson: JSON.stringify([
              { op: "set", path: ["version"], value: 2 },
              { op: "set", path: ["value", "spaces", 0, "name"], value: "Mobile" },
            ]),
          },
        };
      });
    });

    const controller = new AbortController();
    const reader = new TopicReader<Record<string, LayoutView>>();
    const updates: Array<{ version: number; name: string | null | undefined }> = [];
    for await (const views of subscribeLayouts(connection, ["core-1"], reader, controller.signal)) {
      const view = views["core-1"];
      if (!view) continue;
      updates.push({ version: view.version, name: view.value?.spaces[0]?.name });
      if (updates.length === 2) controller.abort();
    }

    expect(requests).toMatchObject([{ coreIds: ["core-1"] }]);
    expect(updates).toEqual([
      { version: 1, name: "Workspace" },
      { version: 2, name: "Mobile" },
    ]);
  });

  it("maps LayoutService core unavailability to TopicUnavailable and preserves revocation", async () => {
    const unavailable = await connectProtoTopicEnvironment((server) => {
      // oxlint-disable-next-line require-yield -- Server stream rejects before emitting frames.
      server.handleServerStream(LayoutService.method.watchLayout, async function* () {
        throw new DaemonRpcError(
          StatusCode.UNAVAILABLE,
          CORE_UNAVAILABLE_DOMAIN_CODE,
          "Core offline",
        );
      });
    });

    await expect(
      subscribeLayouts(
        unavailable,
        ["core-1"],
        new TopicReader<Record<string, LayoutView>>(),
        AbortSignal.timeout(5_000),
      ).next(),
    ).rejects.toBeInstanceOf(TopicUnavailable);

    const revoked = fakeEnvironmentConnection({
      // oxlint-disable-next-line require-yield -- Revocation refuses before emitting layouts.
      topic: async function* () {
        throw new AccessRefused("device_revoked");
      },
    });
    await expect(
      subscribeLayouts(
        revoked,
        ["core-1"],
        new TopicReader<Record<string, LayoutView>>(),
        AbortSignal.timeout(5_000),
      ).next(),
    ).rejects.toBeInstanceOf(AccessRefused);
  });

  it("streams TerminalDirectoryService/StreamTerminalPreviews snapshots and deltas through subscribeTerminalPreviews", async () => {
    const requests: unknown[] = [];
    const connection = await connectProtoTopicEnvironment((server) => {
      server.handleServerStream(
        TerminalDirectoryService.method.streamTerminalPreviews,
        async function* (req) {
          requests.push(req);
          yield {
            revision: 1,
            cursor: { generation, seq: 1 },
            event: {
              case: "snapshot",
              value: { previews: { "env-1:core-1:t1": "cargo test", "env-1:core-1:t2": "idle" } },
            },
          };
          yield {
            revision: 1,
            cursor: { generation, seq: 1 },
            event: { case: "caughtUp", value: { cursor: { generation, seq: 1 } } },
          };
          yield {
            revision: 2,
            cursor: { generation, seq: 2 },
            event: {
              case: "delta",
              value: {
                removes: ["env-1:core-1:t2"],
                upserts: { "env-1:core-1:t1": "test result: ok." },
              },
            },
          };
        },
      );
    });

    const controller = new AbortController();
    const reader = new TopicReader<Record<string, string>>();
    const snapshots: Record<string, string>[] = [];
    for await (const previews of subscribeTerminalPreviews(
      connection,
      [reference],
      22,
      reader,
      controller.signal,
    )) {
      snapshots.push(previews);
      if (snapshots.length === 2) controller.abort();
    }

    expect(requests).toMatchObject([{ references: [reference], lines: 22 }]);
    expect(snapshots).toEqual([
      { "env-1:core-1:t1": "cargo test", "env-1:core-1:t2": "idle" },
      { "env-1:core-1:t1": "test result: ok." },
    ]);
  });

  it("maps TerminalDirectoryService preview unavailability to TopicUnavailable", async () => {
    const connection = await connectProtoTopicEnvironment((server) => {
      server.handleServerStream(
        TerminalDirectoryService.method.streamTerminalPreviews,
        // oxlint-disable-next-line require-yield -- Server stream rejects before emitting frames.
        async function* () {
          throw new DaemonRpcError(
            StatusCode.UNAVAILABLE,
            PREVIEW_UNAVAILABLE_DOMAIN_CODE,
            "Previews unavailable",
          );
        },
      );
    });

    await expect(
      subscribeTerminalPreviews(
        connection,
        [reference],
        22,
        new TopicReader<Record<string, string>>(),
        AbortSignal.timeout(5_000),
      ).next(),
    ).rejects.toBeInstanceOf(TopicUnavailable);
  });
});
