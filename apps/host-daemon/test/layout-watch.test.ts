import { execFileSync } from "node:child_process";
import { once } from "node:events";
import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { createServer, type Socket } from "node:net";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";

import { WORKTREE_ENTER_PATH } from "@sigo/environment/contract";
import {
  CoreIdentityChangedError,
  CoreSessions,
  RepositoryProjector,
  type CoreDocuments,
  type CoreSession,
  type DocInvalidatedEvent,
} from "@sigo/environment/server";
import { encodeFrame, FRAME_KIND } from "@sigo/hc-rpc";
import type { LayoutSnapshot } from "@sigo/layout/contract";
import { TerminalControl } from "@sigo/terminals/server";
import { expect, test } from "vitest";

import { LayoutWatchHub, type SharedDocInvalidationSource } from "../src/layout-watch.ts";
import { handleWorkbenchApi, TerminalReruns } from "../src/workbench.ts";

// Layout watch (SIGO-196 / SIGO-264): LayoutWatchHub attaches a single shared event source `SharedDocInvalidationSource`,
// re-reading on document invalidation; duplicate versions are not pushed again, reconnect/missed triggers a catch-up read, and identity changes stop immediately.

/** In-memory documents + shared invalidation source: `emit` fires an invalidation event, `failNextRead` simulates a failed read followed by backoff retry. */
function fakeLayoutContext(coreId = "core-1") {
  let current = { version: 1, value: { spaces: [] } as LayoutSnapshot };
  const listeners = new Set<(event: DocInvalidatedEvent) => void>();
  let subscriptions = 0;
  let unsubscriptions = 0;
  let reads = 0;
  let failNext: Error | undefined;

  const sharedEvents: SharedDocInvalidationSource = {
    onDocInvalidated(listener) {
      subscriptions += 1;
      listeners.add(listener);
      return () => {
        if (listeners.delete(listener)) unsubscriptions += 1;
      };
    },
  };

  function emit(reason: DocInvalidatedEvent["reason"] = "event", version?: number) {
    for (const listener of listeners) {
      listener({
        coreId,
        docName: "herdr-app",
        reason,
        ...(version !== undefined && { version }),
      });
    }
  }

  const documents: CoreDocuments = {
    read: async () => {
      reads += 1;
      if (failNext) {
        const error = failNext;
        failNext = undefined;
        throw error;
      }
      return structuredClone(current);
    },
    async write(name, version, value) {
      if (name !== "herdr-app" || version !== current.version) return { kind: "conflict" };
      current = { version: version + 1, value: structuredClone(value) as LayoutSnapshot };
      emit("event", current.version);
      return { kind: "result", value: { version: current.version } };
    },
  };

  return {
    documents,
    sharedEvents,
    emit,
    counts: () => ({ subscriptions, unsubscriptions, reads }),
    /** External client writes a version directly (bypassing server) and emits a shared invalidation signal. */
    async replace(value: LayoutSnapshot, reason: DocInvalidatedEvent["reason"] = "event") {
      current = { version: current.version + 1, value };
      emit(reason, reason === "event" ? current.version : undefined);
    },
    failNextRead(error: Error) {
      failNext = error;
    },
    version: () => current.version,
  };
}

async function nextWithin<T>(generator: AsyncGenerator<T>, ms = 2000) {
  return Promise.race([
    generator.next(),
    new Promise<never>((_, reject) =>
      setTimeout(() => reject(new Error("Watch did not yield in time.")), ms),
    ),
  ]);
}

/** A core whose document reads/writes are backed by the in-memory stub; when `machine` is present, verifies that machine targets return 501. */
function fakeCore(
  documents: (signal: AbortSignal) => CoreDocuments,
  options?: { machine?: boolean },
): CoreSession {
  const unused = (): never => {
    throw new Error("这个测试只读布局。");
  };
  return {
    coreId: "core-1",
    name: "core",
    ...(options?.machine && {
      machine: {
        id: "core-1",
        name: "tx",
        state: "connected",
        since_ms: null,
        why: null,
        host: "tx",
        version: "0.1.22",
        sourceCoreId: "local-core",
        exec: unused,
      },
    }),
    directory: { cores: [] },
    readDirectory: unused,
    documents,
    terminal: unused,
    observe: unused,
    exec: unused,
    run: unused,
    kill: unused,
    label: unused,
    screen: unused,
    openActive: unused,
    input: unused,
  };
}

test("先给当前快照，文档变化时再给新快照；同一版本不重复给", async () => {
  const layout = fakeLayoutContext();
  const hub = new LayoutWatchHub(layout.sharedEvents);
  const abort = new AbortController();
  const sub = await hub.subscribe(
    fakeCore(() => layout.documents),
    abort.signal,
  );
  expect((await nextWithin(sub.snapshots)).value).toMatchObject({ version: 1 });

  await layout.replace({ spaces: [] });
  expect((await nextWithin(sub.snapshots)).value).toMatchObject({ version: 2 });

  // Duplicate notification for the same version: do not push again so the UI does not flash back to stale layout.
  layout.emit("event", 2);
  layout.emit("resync");
  await expect(
    Promise.race([
      sub.snapshots.next(),
      new Promise((resolve) => setTimeout(() => resolve("pending"), 150)),
    ]),
  ).resolves.toBe("pending");

  abort.abort();
  await expect(sub.snapshots.next()).resolves.toEqual({ done: true, value: undefined });
});

test("重连或 missed 失效触发补读，补齐断开期间写入的最新文档", async () => {
  const layout = fakeLayoutContext();
  const hub = new LayoutWatchHub(layout.sharedEvents);
  const abort = new AbortController();
  const sub = await hub.subscribe(
    fakeCore(() => layout.documents),
    abort.signal,
  );
  expect((await nextWithin(sub.snapshots)).value).toMatchObject({ version: 1 });

  // Catch-up read fails once during disconnect, then retries with backoff to fetch the latest version.
  layout.failNextRead(new Error("Core connection closed."));
  await layout.replace({ spaces: [] }, "resync");
  const recovered = await nextWithin(sub.snapshots);
  expect(recovered.value).toMatchObject({ version: 2, value: { spaces: [] } });
  abort.abort();
  await expect(sub.snapshots.next()).resolves.toEqual({ done: true, value: undefined });
});

test("retires a layout feed on core identity change without retrying its old snapshot", async () => {
  const layout = fakeLayoutContext();
  const hub = new LayoutWatchHub(layout.sharedEvents);
  const abort = new AbortController();
  const sub = await hub.subscribe(
    fakeCore(() => layout.documents),
    abort.signal,
  );
  await expect(nextWithin(sub.snapshots)).resolves.toMatchObject({
    done: false,
    value: { version: 1 },
  });

  await expect.poll(() => layout.counts().reads).toBe(2);
  layout.failNextRead(new CoreIdentityChangedError());
  layout.emit("resync");
  await expect(nextWithin(sub.snapshots)).resolves.toEqual({ done: true, value: undefined });
  // One invalidation read after initial reconciliation, with no further retries.
  expect(layout.counts().reads).toBe(3);
});

function workbench(
  documents: (signal: AbortSignal) => CoreDocuments,
  sharedEvents: SharedDocInvalidationSource,
  coreOptions?: { machine?: boolean },
) {
  const core = fakeCore(documents, coreOptions);
  class OneCore extends CoreSessions {
    override async find(coreId: string) {
      return coreId === core.coreId ? core : undefined;
    }
  }
  const coreSessions = new OneCore([]);
  const options = {
    coreSessions,
    environmentId: "env-1",
    terminalControl: new TerminalControl(coreSessions, "env-1"),
    reruns: new TerminalReruns(coreSessions, "env-1"),
    layoutWatches: new LayoutWatchHub(sharedEvents, coreSessions),
  };
  let active = true;
  const access = {
    controlScopeId: "scope",
    mayControl: () => true,
    holder: () => ({ kind: "computer" }) as const,
    active: () => active,
    authorize: () => undefined,
    watch: () => () => {},
  };
  return {
    options,
    access,
    close: () => {
      active = false;
    },
  };
}

async function readLines(reader: ReadableStreamDefaultReader<string>, count: number) {
  let text = "";
  while (text.split("\n").length <= count) {
    const { done, value } = await reader.read();
    if (done) break;
    text += value;
  }
  return text
    .split("\n")
    .slice(0, count)
    .map((line): unknown => JSON.parse(line));
}

test("/api/layout/watch：先发快照，文档变化再发；取消后卸载共享失效监听", async () => {
  const layout = fakeLayoutContext();
  const { options, access } = workbench(() => layout.documents, layout.sharedEvents);
  const response = await handleWorkbenchApi(
    {
      method: "POST",
      path: "/api/layout/watch",
      json: async () => ({ coreId: "core-1" }),
    },
    options,
    access,
  );
  expect(response.status).toBe(200);
  expect(response.headers.get("content-type")).toBe("application/x-ndjson");
  if (!response.body) throw new Error("布局流没有响应体。");
  const reader = response.body.pipeThrough(new TextDecoderStream()).getReader();
  expect(await readLines(reader, 1)).toEqual([
    { kind: "snapshot", snapshot: { version: 1, value: { spaces: [] } }, home: homedir() },
  ]);
  expect(layout.counts().subscriptions).toBe(1);

  await layout.replace({ spaces: [] });
  expect(await readLines(reader, 1)).toEqual([
    { kind: "snapshot", snapshot: { version: 2, value: { spaces: [] } }, home: homedir() },
  ]);

  await reader.cancel();
  await expect.poll(() => layout.counts().unsubscriptions).toBe(1);
});

test("/api/layout/watch：推送带首终端落点，不读 Git", async () => {
  const layout = fakeLayoutContext();
  await layout.replace({
    spaces: [
      {
        id: "sp-a",
        name: "",
        folder: "/repo",
        tabs: [
          {
            id: "tb-a",
            name: "",
            root: {
              id: "tb-a",
              type: "row",
              children: [{ id: "p-a", type: "block", content: { terminal: "t1" } }],
            },
          },
        ],
      },
    ],
  });
  const base = workbench(() => layout.documents, layout.sharedEvents);
  const options = {
    ...base.options,
    repositories: {
      cwds: () => new Map([["t1", "/repo/apps/web"]]),
      projectorFor: () => ({
        project: async () => undefined,
        addWorktree: async () => ({ kind: "rejected" as const, reason: "failed" as const }),
      }),
    },
  };
  const response = await handleWorkbenchApi(
    { method: "POST", path: "/api/layout/watch", json: async () => ({ coreId: "core-1" }) },
    options,
    base.access,
  );
  expect(response.status).toBe(200);
  if (!response.body) throw new Error("布局流没有响应体。");
  const reader = response.body.pipeThrough(new TextDecoderStream()).getReader();
  expect(await readLines(reader, 1)).toEqual([
    {
      kind: "snapshot",
      snapshot: { version: 2, value: { spaces: [expect.objectContaining({ id: "sp-a" })] } },
      places: { "sp-a": "/repo/apps/web" },
      home: homedir(),
    },
  ]);
  await reader.cancel();
});

test("/api/layout/watch：机器目标回 501，读不到 core 时 404", async () => {
  const layout = fakeLayoutContext();
  const machine = workbench(() => layout.documents, layout.sharedEvents, { machine: true });
  const response = await handleWorkbenchApi(
    { method: "POST", path: "/api/layout/watch", json: async () => ({ coreId: "core-1" }) },
    machine.options,
    machine.access,
  );
  expect({ status: response.status, body: await response.json() }).toEqual({
    status: 501,
    body: { error: "watch_unavailable" },
  });

  const missing = workbench(() => layout.documents, layout.sharedEvents);
  const notFound = await handleWorkbenchApi(
    { method: "POST", path: "/api/layout/watch", json: async () => ({ coreId: "other" }) },
    missing.options,
    missing.access,
  );
  expect(notFound.status).toBe(404);
  await notFound.body?.cancel();
});

test("/api/layout/watch：多 core 经 coreIds 复用单条流，每帧带 coreId，取消后全部卸载", async () => {
  const layoutA = fakeLayoutContext("core-a");
  const layoutB = fakeLayoutContext("core-b");
  const listeners = new Set<(event: DocInvalidatedEvent) => void>();
  const combinedEvents: SharedDocInvalidationSource = {
    onDocInvalidated(listener) {
      listeners.add(listener);
      const stopA = layoutA.sharedEvents.onDocInvalidated(listener);
      const stopB = layoutB.sharedEvents.onDocInvalidated(listener);
      return () => {
        listeners.delete(listener);
        stopA();
        stopB();
      };
    },
  };
  const coreA: CoreSession = { ...fakeCore(() => layoutA.documents), coreId: "core-a" };
  const coreB: CoreSession = { ...fakeCore(() => layoutB.documents), coreId: "core-b" };
  class TwoCores extends CoreSessions {
    override async find(coreId: string) {
      if (coreId === "core-a") return coreA;
      if (coreId === "core-b") return coreB;
      return undefined;
    }
  }
  const coreSessions = new TwoCores([]);
  const options = {
    coreSessions,
    environmentId: "env-multi",
    terminalControl: new TerminalControl(coreSessions, "env-multi"),
    reruns: new TerminalReruns(coreSessions, "env-multi"),
    layoutWatches: new LayoutWatchHub(combinedEvents, coreSessions),
  };
  const access = {
    controlScopeId: "scope",
    mayControl: () => true,
    holder: () => ({ kind: "computer" }) as const,
    active: () => true,
    authorize: () => undefined,
    watch: () => () => {},
  };

  const response = await handleWorkbenchApi(
    {
      method: "POST",
      path: "/api/layout/watch",
      json: async () => ({ coreIds: ["core-a", "core-b"] }),
    },
    options,
    access,
  );
  expect(response.status).toBe(200);
  if (!response.body) throw new Error("多 core 布局流没有响应体。");
  const reader = response.body.pipeThrough(new TextDecoderStream()).getReader();
  expect(await readLines(reader, 2)).toEqual([
    {
      kind: "snapshot",
      coreId: "core-a",
      snapshot: { version: 1, value: { spaces: [] } },
      home: homedir(),
    },
    {
      kind: "snapshot",
      coreId: "core-b",
      snapshot: { version: 1, value: { spaces: [] } },
      home: homedir(),
    },
  ]);

  await layoutB.replace({ spaces: [{ id: "sp-b", name: "B", folder: "", tabs: [] }] });
  expect(await readLines(reader, 1)).toEqual([
    {
      kind: "snapshot",
      coreId: "core-b",
      snapshot: {
        version: 2,
        value: { spaces: [{ id: "sp-b", name: "B", folder: "", tabs: [] }] },
      },
      home: homedir(),
    },
  ]);

  const subscribedA = layoutA.counts().subscriptions;
  const subscribedB = layoutB.counts().subscriptions;
  expect(subscribedA).toBeGreaterThan(0);
  expect(subscribedB).toBeGreaterThan(0);
  await reader.cancel();
  await expect.poll(() => layoutA.counts().unsubscriptions).toBe(subscribedA);
  await expect.poll(() => layoutB.counts().unsubscriptions).toBe(subscribedB);
});

test("挂载共享 EnvironmentProjection.onDocInvalidated：零独立 watchCoreDocument、missed 与重连后本机及机器目标布局收敛、旧版本写入 409 不覆盖（SIGO-261）", async () => {
  const dir = mkdtempSync(join(tmpdir(), "sigo-layout-shared-"));
  const socketPath = join(dir, "core.sock");
  let localDoc: { version: number; value: LayoutSnapshot } = {
    version: 1,
    value: { spaces: [{ id: "sp-local", name: "初始本机", folder: "", tabs: [] }] },
  };
  let machineDoc: { version: number; value: LayoutSnapshot } = {
    version: 1,
    value: { spaces: [{ id: "sp-remote", name: "初始机器", folder: "", tabs: [] }] },
  };
  let seq = 1;
  let nextChannel = 1;
  let framedConnections = 0;
  let plainConnections = 0;
  let subscribeCalls = 0;
  let dedicatedDocSubscribeCalls = 0;
  const sockets = new Set<Socket>();
  let activeSocket: Socket | undefined;
  let activeEventChannel: number | undefined;

  const server = createServer((socket) => {
    sockets.add(socket);
    socket.on("error", () => socket.destroy());
    socket.once("close", () => {
      sockets.delete(socket);
      if (activeSocket === socket) {
        activeSocket = undefined;
        activeEventChannel = undefined;
      }
    });
    let framed = false;
    let buf: Buffer = Buffer.alloc(0);

    const sendReply = (replyId: number, result: unknown) => {
      if (socket.destroyed) return;
      const json = Buffer.from(JSON.stringify({ jsonrpc: "2.0", id: replyId, result }));
      if (framed) socket.write(encodeFrame(0, FRAME_KIND.DATA, json));
      else socket.write(Buffer.concat([json, Buffer.from("\n")]));
    };
    const sendFail = (replyId: number, kind: string) => {
      if (socket.destroyed) return;
      const json = Buffer.from(
        JSON.stringify({ jsonrpc: "2.0", id: replyId, error: { code: -32000, data: { kind } } }),
      );
      if (framed) socket.write(encodeFrame(0, FRAME_KIND.DATA, json));
      else socket.write(Buffer.concat([json, Buffer.from("\n")]));
    };

    socket.on("data", (chunk: Buffer) => {
      buf = buf.length > 0 ? Buffer.concat([buf, chunk]) : chunk;
      while (buf.length > 0) {
        let payload: Buffer;
        if (framed) {
          if (buf.length < 9) return;
          const ch = buf.readUInt32LE(0);
          const kind = buf.readUInt8(4);
          const len = buf.readUInt32LE(5);
          if (buf.length < 9 + len) return;
          payload = buf.subarray(9, 9 + len);
          buf = buf.subarray(9 + len);
          if (kind === FRAME_KIND.CLOSE) {
            if (activeEventChannel === ch) activeEventChannel = undefined;
            continue;
          }
          if (ch !== 0 || kind !== FRAME_KIND.DATA) continue;
        } else {
          const nl = buf.indexOf(10);
          if (nl < 0) return;
          payload = buf.subarray(0, nl);
          buf = buf.subarray(nl + 1);
        }

        const req = JSON.parse(payload.toString()) as {
          id: number;
          method: string;
          params?: Record<string, unknown>;
        };
        if (req.method === "hello") {
          const wantFramed = req.params?.["framed"] === true;
          sendReply(req.id, {
            core: { id: "local-core", name: "mac" },
            generation: 1,
            framed: wantFramed,
          });
          framed = wantFramed;
          if (framed) {
            framedConnections += 1;
            activeSocket = socket;
          } else {
            plainConnections += 1;
          }
          continue;
        }
        if (req.method === "events.subscribe") {
          subscribeCalls += 1;
          const docs = req.params?.["docs"];
          if (Array.isArray(docs) && docs.length > 0) dedicatedDocSubscribeCalls += 1;
          const ch = framed ? nextChannel++ : null;
          if (ch !== null) activeEventChannel = ch;
          sendReply(req.id, { channel: ch, seq, terminals: [] });
          continue;
        }
        if (req.method === "terminal.list") {
          sendReply(req.id, {
            terminals: [],
            machines: [
              {
                id: "machine-tx",
                name: "tx",
                state: "connected",
                since_ms: null,
                why: null,
                host: "tx-host",
                version: "0.1.22",
                target: "tx-host",
                session: null,
                temporary: false,
                via: false,
                keeps_running_after_logout: null,
                logout_linger_user: null,
              },
            ],
          });
          continue;
        }
        if (req.method === "doc.get") {
          const on = req.params?.["on"];
          sendReply(req.id, structuredClone(on === "tx" ? machineDoc : localDoc));
          continue;
        }
        if (req.method === "doc.set") {
          const on = req.params?.["on"];
          const target = on === "tx" ? machineDoc : localDoc;
          if (req.params?.["version"] !== target.version) {
            sendFail(req.id, "conflict");
            continue;
          }
          const next = {
            version: target.version + 1,
            value: structuredClone(req.params["value"]) as LayoutSnapshot,
          };
          if (on === "tx") machineDoc = next;
          else localDoc = next;
          sendReply(req.id, { version: next.version });
          if (!on && activeSocket && activeEventChannel !== undefined) {
            seq += 1;
            activeSocket.write(
              encodeFrame(
                activeEventChannel,
                FRAME_KIND.DATA,
                Buffer.from(
                  `${JSON.stringify({
                    jsonrpc: "2.0",
                    method: "event",
                    params: {
                      seq,
                      type: "doc",
                      terminal: "",
                      data: { name: "herdr-app", version: next.version },
                    },
                  })}\n`,
                ),
              ),
            );
          }
          continue;
        }
        sendReply(req.id, {});
      }
    });
  });
  server.listen(socketPath);
  await once(server, "listening");

  const coreSessions = new CoreSessions([socketPath], {
    persistent: true,
    environmentId: "env-layout-shared",
    reconnectBaseDelayMs: 40,
    reconnectMaxDelayMs: 80,
  });
  const hub = new LayoutWatchHub(coreSessions.projection!, coreSessions);
  const options = {
    coreSessions,
    environmentId: "env-layout-shared",
    terminalControl: new TerminalControl(coreSessions, "env-layout-shared"),
    reruns: new TerminalReruns(coreSessions, "env-layout-shared"),
    layoutWatches: hub,
  };
  const access = {
    controlScopeId: "scope",
    mayControl: () => true,
    holder: () => ({ kind: "computer" }) as const,
    active: () => true,
    authorize: () => undefined,
    watch: () => () => {},
  };

  const abortLocal = new AbortController();
  const abortMachine = new AbortController();
  try {
    await coreSessions.projection!.ensureReady();
    await expect
      .poll(async () => Boolean(await coreSessions.find("machine-tx", AbortSignal.timeout(1000))))
      .toBe(true);

    const localCore = (await coreSessions.find("local-core", AbortSignal.timeout(1000)))!;
    const machineCore = (await coreSessions.find("machine-tx", AbortSignal.timeout(1000)))!;

    const localSub = await hub.subscribe(localCore, abortLocal.signal);
    const machineSub = await hub.subscribe(machineCore, abortMachine.signal);

    expect((await nextWithin(localSub.snapshots)).value).toMatchObject({
      version: 1,
      value: { spaces: [expect.objectContaining({ name: "初始本机" })] },
    });
    expect((await nextWithin(machineSub.snapshots)).value).toMatchObject({
      version: 1,
      value: { spaces: [expect.objectContaining({ name: "初始机器" })] },
    });

    // 1. Zero standalone watchCoreDocument connections: reuses the shared framed control connection and single events.subscribe.
    expect(dedicatedDocSubscribeCalls).toBe(0);
    expect(plainConnections).toBe(0);
    expect(framedConnections).toBe(1);
    expect(subscribeCalls).toBe(1);

    // 2. Write a new local version via /api/layout/edit, then attempt a stale write expecting 409 without overwriting the newer layout.
    const editOk = await handleWorkbenchApi(
      {
        method: "POST",
        path: "/api/layout/edit",
        json: async () => ({
          coreId: "local-core",
          version: 1,
          intent: { kind: "rename", spaceId: "sp-local", name: "端A新布局" },
        }),
      },
      options,
      access,
    );
    expect(editOk.status).toBe(200);
    expect((await nextWithin(localSub.snapshots)).value).toMatchObject({
      version: 2,
      value: { spaces: [expect.objectContaining({ name: "端A新布局" })] },
    });

    const staleEdit = await handleWorkbenchApi(
      {
        method: "POST",
        path: "/api/layout/edit",
        json: async () => ({
          coreId: "local-core",
          version: 1,
          intent: { kind: "rename", spaceId: "sp-local", name: "端B过期覆盖" },
        }),
      },
      options,
      access,
    );
    expect(staleEdit.status).toBe(409);
    expect(await staleEdit.json()).toMatchObject({
      version: 2,
      value: { spaces: [expect.objectContaining({ name: "端A新布局" })] },
    });
    expect(localDoc.value.spaces[0]?.name).toBe("端A新布局");

    // 3. On missed, both local and machine target layouts automatically reconcile and converge.
    localDoc = {
      version: 3,
      value: { spaces: [{ id: "sp-local", name: "missed后本机", folder: "", tabs: [] }] },
    };
    machineDoc = {
      version: 2,
      value: { spaces: [{ id: "sp-remote", name: "missed后机器", folder: "", tabs: [] }] },
    };
    seq += 10;
    activeSocket!.write(
      encodeFrame(
        activeEventChannel!,
        FRAME_KIND.DATA,
        Buffer.from(
          `${JSON.stringify({ jsonrpc: "2.0", method: "missed", params: { seq, terminals: [] } })}\n`,
        ),
      ),
    );
    expect((await nextWithin(localSub.snapshots)).value).toMatchObject({
      version: 3,
      value: { spaces: [expect.objectContaining({ name: "missed后本机" })] },
    });
    expect((await nextWithin(machineSub.snapshots)).value).toMatchObject({
      version: 2,
      value: { spaces: [expect.objectContaining({ name: "missed后机器" })] },
    });

    // 4. Underlying session disconnects and reconnects: both local and machine layouts modified while offline auto-converge with no short-lived fallback connections.
    localDoc = {
      version: 4,
      value: { spaces: [{ id: "sp-local", name: "重连后本机", folder: "", tabs: [] }] },
    };
    machineDoc = {
      version: 3,
      value: { spaces: [{ id: "sp-remote", name: "重连后机器", folder: "", tabs: [] }] },
    };
    for (const s of sockets) s.destroy();
    sockets.clear();

    expect((await nextWithin(localSub.snapshots, 3000)).value).toMatchObject({
      version: 4,
      value: { spaces: [expect.objectContaining({ name: "重连后本机" })] },
    });
    expect((await nextWithin(machineSub.snapshots, 3000)).value).toMatchObject({
      version: 3,
      value: { spaces: [expect.objectContaining({ name: "重连后机器" })] },
    });
    expect(dedicatedDocSubscribeCalls).toBe(0);
    expect(plainConnections).toBe(0);

    localSub.close();
    machineSub.close();
  } finally {
    abortLocal.abort();
    abortMachine.abort();
    coreSessions.close();
    for (const s of sockets) s.destroy();
    server.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("Worktree entry checks session access after verifying an existing Space checkout", async () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "sigo-worktree-access-")));
  const projector = new RepositoryProjector();
  try {
    execFileSync("git", ["init", "-q"], { cwd: root });
    const layout = fakeLayoutContext();
    await layout.replace({ spaces: [{ id: "space", folder: root, tabs: [] }] });
    const { options, access, close } = workbench(() => layout.documents, layout.sharedEvents);
    const target = projector.worktreeTarget();
    const verify = target.verify.bind(target);
    let verifications = 0;
    target.verify = async (source, path) => {
      const found = await verify(source, path);
      // The catalog verifies first, and the Space entry rechecks before sending its receipt.
      if (++verifications === 2) close();
      return found;
    };
    const response = await handleWorkbenchApi(
      {
        method: "POST",
        path: WORKTREE_ENTER_PATH,
        json: async () => ({
          coreId: "core-1",
          spaceId: "space",
          source: { checkout: root, commonDir: join(root, ".git") },
          choice: { kind: "open", path: root },
        }),
      },
      {
        ...options,
        repositories: {
          cwds: () => new Map(),
          projectorFor: () => ({
            project: () => projector.project([root]),
            addWorktree: (base, request) => projector.addWorktree(base, request),
            worktreeTarget: () => target,
          }),
        },
      },
      access,
    );
    expect(verifications).toBe(2);
    expect(response.status).toBe(401);
    expect(await response.json()).toEqual({ error: "session_required" });
  } finally {
    projector.close();
    rmSync(root, { recursive: true, force: true });
  }
});
