import {
  createDaemonRpcServer,
  DaemonRpcError,
  StatusCode,
  TerminalDirectoryService,
} from "@sigo/daemon-protocol";
import { createFakeRpcClient } from "@sigo/daemon-protocol/testing";
import { createMemoryCarrierPair, openLocalSession } from "@sigo/secure-channel";
import { expect, onTestFinished, test } from "vitest";

import {
  followOfflineInbox,
  OFFLINE_INBOX_SNAPSHOT_SCHEMA_VERSION,
  readFinishedScreen,
  removeScratch,
  rerunTerminal,
  summonScratch,
  terminalPreviewsTopic,
  type ProtoInboxDisplayEvent,
} from "../client.ts";

const reference = { environmentId: "env-1", coreId: "core-1", terminalId: "t1" };
const generation = "0ac42c3c-6eb3-4346-98e4-31a73b3d5b55";

test("terminal actions send typed references and return typed results", async () => {
  const calls: { method: string; input: unknown }[] = [];
  const rpc = createFakeRpcClient(({ method, input }) => {
    calls.push({ method, input });
    if (method === "RerunTerminal") return { terminalId: "t2" };
    if (method === "ReadFinishedScreen") return { text: "exit 0" };
    if (method === "SummonScratch") return { reference, root: "/repo", name: "scratch" };
    return {};
  });
  await expect(rerunTerminal(rpc, reference)).resolves.toBe("t2");
  await expect(readFinishedScreen(rpc, reference)).resolves.toBe("exit 0");
  await expect(
    summonScratch(rpc, { kind: "space", environmentId: "env-1", coreId: "core-1", spaceId: "s1" }),
  ).resolves.toEqual({ reference, root: "/repo", name: "scratch" });
  await removeScratch(rpc, reference);
  expect(calls.map(({ method }) => method)).toEqual([
    "RerunTerminal",
    "ReadFinishedScreen",
    "SummonScratch",
    "RemoveScratch",
  ]);
  expect(calls[0]?.input).toMatchObject({ reference });
  expect(calls[2]?.input).toMatchObject({
    target: { case: "space", value: { coreId: "core-1", spaceId: "s1" } },
  });
});

test("a missing terminal has no finished screen, but other failures stay typed", async () => {
  let failure = new DaemonRpcError(StatusCode.NOT_FOUND, "terminal_unavailable", "Gone.");
  const rpc = createFakeRpcClient(() => {
    throw failure;
  });
  await expect(readFinishedScreen(rpc, reference)).resolves.toBeNull();
  failure = new DaemonRpcError(StatusCode.PERMISSION_DENIED, "control_denied", "Denied.");
  await expect(readFinishedScreen(rpc, reference)).rejects.toBe(failure);
  await expect(rerunTerminal(rpc, reference)).rejects.toBe(failure);
});

test("the previews topic applies typed removes and upserts on top of its snapshot", async () => {
  const [clientCarrier, serverCarrier] = createMemoryCarrierPair();
  const [client, host] = await Promise.all([
    openLocalSession(clientCarrier, "initiator"),
    openLocalSession(serverCarrier, "responder"),
  ]);
  onTestFinished(() => {
    client.close();
    host.close();
  });
  const requests: unknown[] = [];
  createDaemonRpcServer(host).handleServerStream(
    TerminalDirectoryService.method.streamTerminalPreviews,
    async function* (request) {
      requests.push(request);
      yield {
        revision: 1,
        cursor: { generation, seq: 1 },
        event: { case: "snapshot", value: { previews: { a: "one", b: "two" } } },
      };
      yield {
        revision: 1,
        cursor: { generation, seq: 1 },
        event: { case: "caughtUp", value: { cursor: { generation, seq: 1 } } },
      };
      yield {
        revision: 2,
        cursor: { generation, seq: 2 },
        event: { case: "delta", value: { removes: ["a"], upserts: { b: "three" } } },
      };
    },
  );
  const topic = terminalPreviewsTopic({ references: [reference], lines: 4 });
  let value: Record<string, string> = {};
  const kinds: string[] = [];
  for await (const frame of topic.open(client, undefined, AbortSignal.timeout(5_000))) {
    kinds.push(frame.kind);
    if (frame.kind === "snapshot") value = frame.apply();
    if (frame.kind === "changes") value = frame.apply(value);
  }
  expect(kinds).toEqual(["snapshot", "caught-up", "changes"]);
  expect(value).toEqual({ b: "three" });
  expect(requests).toMatchObject([{ references: [reference], lines: 4 }]);
  expect(topic.key).toContain("/sigo.terminals.v1.TerminalDirectoryService/StreamTerminalPreviews");
  expect(topic.key).not.toBe(terminalPreviewsTopic({ references: [reference] }).key);
});

test("the offline Inbox keeps its cached rows when the display stream only resumes", async () => {
  const value = { schemaVersion: OFFLINE_INBOX_SNAPSHOT_SCHEMA_VERSION, savedAt: 5, entries: [] };
  const saved: unknown[] = [];
  const opened: unknown[] = [];
  async function* events(): AsyncGenerator<ProtoInboxDisplayEvent> {
    yield { kind: "resumed", cursor: { generation, seq: 3 } };
    yield {
      kind: "snapshot",
      cursor: { generation, seq: 4 },
      value: { schemaVersion: OFFLINE_INBOX_SNAPSHOT_SCHEMA_VERSION, savedAt: 9, entries: [] },
    };
  }
  await followOfflineInbox(
    {
      read: () => Promise.resolve({ value, cursor: { generation, seq: 2 } }),
      save: (next, cursor) => saved.push([next.savedAt, cursor.seq]),
    },
    (cursor) => {
      opened.push(cursor);
      return events();
    },
    new AbortController().signal,
  );
  expect(opened).toEqual([{ generation, seq: 2 }]);
  expect(saved).toEqual([
    [5, 3],
    [9, 4],
  ]);
});

test("the offline Inbox discards legacy v1 cached snapshots and requests a fresh snapshot", async () => {
  const opened: unknown[] = [];
  async function* events(): AsyncGenerator<ProtoInboxDisplayEvent> {
    yield {
      kind: "snapshot",
      cursor: { generation, seq: 1 },
      value: { schemaVersion: OFFLINE_INBOX_SNAPSHOT_SCHEMA_VERSION, savedAt: 10, entries: [] },
    };
  }
  await followOfflineInbox(
    {
      read: () =>
        Promise.resolve({ value: { savedAt: 5, entries: [] }, cursor: { generation, seq: 2 } }),
      save: () => {},
    },
    (cursor) => {
      opened.push(cursor);
      return events();
    },
    new AbortController().signal,
  );
  expect(opened).toEqual([undefined]);
});
