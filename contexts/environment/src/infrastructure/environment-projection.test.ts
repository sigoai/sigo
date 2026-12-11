import { once } from "node:events";
import { mkdtempSync, rmSync } from "node:fs";
import { createServer, type Server, type Socket } from "node:net";
import { join } from "node:path";

import { encodeFrame, FRAME_KIND } from "@sigo/hc-rpc";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

import type { EnvironmentStreamEvent } from "../contract.ts";
import { CoreInputUnavailable, CoreSessions } from "./core-sessions.ts";
import type { DocInvalidatedEvent, EnvironmentTerminalDelta } from "./environment-projection.ts";

let root: string;
let server: Server | undefined;
const sockets = new Set<Socket>();

interface FakeTerminal {
  address: string;
  name: string | null;
  title?: string;
  state: "live" | "finished";
  cwd?: string;
  exit_code?: number | null;
  finished_ms?: number | null;
}

async function startFakeProjectionCore(socketPath: string) {
  let framedConnections = 0;
  let subscribeCalls = 0;
  let listCalls = 0;
  let getCalls = 0;
  let nextChannel = 1;
  let seq = 10;
  let snapshotTerminals: FakeTerminal[] = [
    { address: "t1", name: "shell", title: "initial", state: "live" },
    { address: "t2", name: "temp", title: "to-delete", state: "live" },
  ];
  let listTerminals: FakeTerminal[] = [
    { address: "t1", name: "shell", title: "initial", state: "live" },
    { address: "t2", name: "temp", title: "to-delete", state: "live" },
    {
      address: "t3",
      name: "done-job",
      title: "job",
      state: "finished",
      exit_code: 137,
      finished_ms: 9_000,
    },
  ];
  let listMachines: Record<string, unknown>[] = [];
  const terminalMap = new Map<string, FakeTerminal>(listTerminals.map((t) => [t.address, t]));

  let activeSocket: Socket | undefined;
  let activeEventChannel: number | undefined;
  let holdList = false;
  const heldLists: { release: () => void }[] = [];
  let notifyListHeld: (() => void) | undefined;
  let coalesceFirstSubscribe:
    | { event: { type: string; terminal: string; data: unknown }; closeAfter?: boolean }
    | undefined;

  const sendFrame = (socket: Socket, channel: number, kind: number, payload: Buffer) => {
    if (socket.destroyed) return;
    socket.write(encodeFrame(channel, kind, payload));
  };

  server = createServer((socket) => {
    sockets.add(socket);
    socket.on("error", () => socket.destroy());
    socket.once("close", () => sockets.delete(socket));
    let framed = false;
    let buf: Buffer = Buffer.alloc(0);

    const reply = (id: number, result: unknown) => {
      const json = Buffer.from(JSON.stringify({ jsonrpc: "2.0", id, result }));
      if (framed) sendFrame(socket, 0, FRAME_KIND.DATA, json);
      else socket.write(Buffer.concat([json, Buffer.from("\n")]));
    };

    const fail = (id: number, kind: string) => {
      const json = Buffer.from(
        JSON.stringify({ jsonrpc: "2.0", id, error: { code: -32000, data: { kind } } }),
      );
      if (framed) sendFrame(socket, 0, FRAME_KIND.DATA, json);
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
          reply(req.id, {
            generation: 1,
            framed: wantFramed,
            core: { id: "core-proj-1", name: "mac" },
          });
          framed = wantFramed;
          if (framed) {
            framedConnections += 1;
            activeSocket = socket;
          }
          continue;
        }

        if (req.method === "events.subscribe") {
          subscribeCalls += 1;
          const ch = nextChannel++;
          activeEventChannel = ch;
          if (coalesceFirstSubscribe && subscribeCalls === 1 && framed) {
            const spec = coalesceFirstSubscribe;
            coalesceFirstSubscribe = undefined;
            const replyJson = Buffer.from(
              JSON.stringify({
                jsonrpc: "2.0",
                id: req.id,
                result: {
                  channel: ch,
                  seq,
                  terminals: structuredClone(snapshotTerminals),
                },
              }),
            );
            seq += 1;
            const eventJson = Buffer.from(
              `${JSON.stringify({
                jsonrpc: "2.0",
                method: "event",
                params: {
                  seq,
                  type: spec.event.type,
                  terminal: spec.event.terminal,
                  data: spec.event.data,
                },
              })}\n`,
            );
            const frames = [
              encodeFrame(0, FRAME_KIND.DATA, replyJson),
              encodeFrame(ch, FRAME_KIND.DATA, eventJson),
            ];
            if (spec.closeAfter) {
              activeEventChannel = undefined;
              frames.push(encodeFrame(ch, FRAME_KIND.CLOSE, Buffer.alloc(0)));
            }
            if (!socket.destroyed) socket.write(Buffer.concat(frames));
            continue;
          }
          reply(req.id, {
            channel: ch,
            seq,
            terminals: structuredClone(snapshotTerminals),
          });
          continue;
        }

        if (req.method === "terminal.list") {
          listCalls += 1;
          const payloadObj = {
            terminals: structuredClone(listTerminals),
            machines: structuredClone(listMachines),
          };
          if (holdList) {
            heldLists.push({ release: () => reply(req.id, payloadObj) });
            notifyListHeld?.();
            notifyListHeld = undefined;
            continue;
          }
          reply(req.id, payloadObj);
          continue;
        }

        if (req.method === "terminal.get") {
          getCalls += 1;
          const addr = String(req.params?.["terminal"] ?? "");
          const found = terminalMap.get(addr);
          if (!found) fail(req.id, "not_found");
          else reply(req.id, { ...found });
          continue;
        }

        if (req.method === "terminal.send" || req.method === "terminal.keys") {
          const addr = String(req.params?.["terminal"] ?? "");
          const found = terminalMap.get(addr);
          if (!found) fail(req.id, "not_found");
          else if (found.state === "finished") fail(req.id, "finished");
          else reply(req.id, { ok: true });
          continue;
        }

        reply(req.id, {});
      }
    });
  });

  server.listen(socketPath);
  await once(server, "listening");

  return {
    setCoalesceFirstSubscribe(spec: {
      event: { type: string; terminal: string; data: unknown };
      closeAfter?: boolean;
    }) {
      coalesceFirstSubscribe = spec;
    },
    setHoldList(hold: boolean) {
      holdList = hold;
    },
    waitListHeld() {
      if (heldLists.length > 0) return Promise.resolve();
      return new Promise<void>((resolve) => {
        notifyListHeld = resolve;
      });
    },
    releaseHeldLists() {
      for (const item of heldLists.splice(0)) item.release();
    },
    setSnapshotTerminals(next: FakeTerminal[]) {
      snapshotTerminals = next;
    },
    setListTerminals(next: FakeTerminal[]) {
      listTerminals = next;
      terminalMap.clear();
      for (const t of next) terminalMap.set(t.address, t);
    },
    setListMachines(next: Record<string, unknown>[]) {
      listMachines = next;
    },
    pushEvent(type: string, terminal: string, data: unknown) {
      if (!activeSocket || activeEventChannel === undefined) {
        throw new Error("No active event channel");
      }
      seq += 1;
      sendFrame(
        activeSocket,
        activeEventChannel,
        FRAME_KIND.DATA,
        Buffer.from(
          `${JSON.stringify({
            jsonrpc: "2.0",
            method: "event",
            params: { seq, type, terminal, data },
          })}\n`,
        ),
      );
      return seq;
    },
    pushMissed(terminals: FakeTerminal[]) {
      if (!activeSocket || activeEventChannel === undefined) {
        throw new Error("No active event channel");
      }
      seq += 10;
      sendFrame(
        activeSocket,
        activeEventChannel,
        FRAME_KIND.DATA,
        Buffer.from(
          `${JSON.stringify({
            jsonrpc: "2.0",
            method: "missed",
            params: { seq, terminals },
          })}\n`,
        ),
      );
      return seq;
    },
    closeEventChannelOnly() {
      if (!activeSocket || activeEventChannel === undefined) {
        throw new Error("No active event channel");
      }
      const ch = activeEventChannel;
      activeEventChannel = undefined;
      sendFrame(activeSocket, ch, FRAME_KIND.CLOSE, Buffer.alloc(0));
    },
    stats() {
      return { framedConnections, subscribeCalls, listCalls, getCalls, activeEventChannel };
    },
  };
}

beforeEach(() => {
  root = mkdtempSync("/tmp/sigo-env-proj-");
});

afterEach(async () => {
  vi.useRealTimers();
  for (const socket of sockets) socket.destroy();
  sockets.clear();
  if (server) {
    const closing = server;
    server = undefined;
    const closed = once(closing, "close");
    closing.close();
    await closed;
  }
  rmSync(root, { recursive: true, force: true });
});

describe("EnvironmentProjection 共享实时投影与寻址", () => {
  test("单连接唯一逻辑事件订阅：增量推送、doc 失效回调、已结束终端补读与防竞态覆盖/复活", async () => {
    const socketPath = join(root, "core.sock");
    const core = await startFakeProjectionCore(socketPath);
    // Hold the post-initial terminal.list { all: true } supplementary read to create concurrent update and delete races.
    core.setHoldList(true);

    const sessions = new CoreSessions([socketPath], {
      persistent: true,
      environmentId: "env-proj-1",
      environmentName: () => "Mac",
      projection: { resubscribeBaseDelayMs: 40, resubscribeMaxDelayMs: 120 },
    });
    const projection = sessions.projection!;
    const streamEvents: EnvironmentStreamEvent[] = [];
    const deltas: EnvironmentTerminalDelta[] = [];
    const docInvalidations: DocInvalidatedEvent[] = [];
    projection.subscribeStream((event) => streamEvents.push(event));
    projection.subscribeDeltas((delta) => deltas.push(delta));
    projection.onDocInvalidated((event) => docInvalidations.push(event));

    try {
      const initial = await projection.ensureReady();
      expect(initial.revision).toBe(1);
      expect(core.stats().framedConnections).toBe(1);
      expect(core.stats().subscribeCalls).toBe(1);

      // Wait until the supplementary read request is sent and held in flight (listTerminals still has old title, t2, and finished t3).
      await core.waitListHeld();

      // Before the supplementary read returns, push concurrent update (t1 title), removal (t2 removed), and doc change over the event stream.
      core.pushEvent("title", "t1", { title: "concurrent-new-title" });
      core.pushEvent("removed", "t2", null);
      core.pushEvent("doc", "", { name: "herdr-app", version: 5 });

      // Wait for the event stream to consume all three events (ordered on the same channel, so receiving the final doc means the first two arrived).
      await expect.poll(() => docInvalidations.length).toBeGreaterThan(0);

      // Release the delayed terminal.list { all: true } response (containing stale t1 title "initial", deleted t2, and finished t3).
      core.releaseHeldLists();
      // Wait for the backfill merge to complete (finished t3 can only come from backfill).
      await expect
        .poll(() =>
          projection
            .getSnapshot()
            ?.directory.cores[0]?.terminals.some((t) => t.address === "t3" && t.exitCode === 137),
        )
        .toBe(true);

      const after = projection.getSnapshot()!;
      const terminals = after.directory.cores[0]?.terminals ?? [];

      // 1) t1 preserves the concurrent updated title instead of being overwritten by the stale terminal.list!
      expect(terminals.find((t) => t.address === "t1")?.title).toBe("concurrent-new-title");
      // 2) t2 stays deleted instead of being resurrected by the stale terminal.list!
      expect(terminals.find((t) => t.address === "t2")).toBeUndefined();
      // 3) Finished terminal t3 not covered by the event snapshot gets its exitCode and finishedAt via supplementary read!
      expect(terminals.find((t) => t.address === "t3")).toMatchObject({
        address: "t3",
        state: "finished",
        exitCode: 137,
        finishedAt: 9_000,
      });
      // 4) doc invalidation callback receives version: 5, and deltas distinguish snapshot vs event origin.
      expect(docInvalidations).toContainEqual({
        coreId: "core-proj-1",
        docName: "herdr-app",
        version: 5,
        reason: "event",
      });
      expect(deltas.some((d) => d.origin === "snapshot")).toBe(true);
      expect(deltas.some((d) => d.origin === "event" && d.changedAddress === "t1")).toBe(true);

      // 5) Steady-state list() and find() read from the shared projection without extra terminal.list calls; actual ops verify state in core.
      const listsBefore = core.stats().listCalls;
      const found = await sessions.find("core-proj-1", AbortSignal.timeout(2_000));
      expect(found?.coreId).toBe("core-proj-1");
      await sessions.list(AbortSignal.timeout(2_000), { finished: true });
      expect(core.stats().listCalls).toBe(listsBefore);

      // Real input goes to core: sending input to finished t3 is rejected by core with CoreInputUnavailable.
      await expect(
        found!.input("t3", { text: "hello" }, AbortSignal.timeout(2_000)),
      ).rejects.toBeInstanceOf(CoreInputUnavailable);
      // Sending input to non-existent t999 is also rejected by core.
      await expect(
        found!.input("t999", { text: "hello" }, AbortSignal.timeout(2_000)),
      ).rejects.toBeInstanceOf(CoreInputUnavailable);
    } finally {
      sessions.close();
    }
  });

  test("forwards core size events as terminal grid changes and ignores malformed ones", async () => {
    const socketPath = join(root, "core-size.sock");
    const core = await startFakeProjectionCore(socketPath);
    const sessions = new CoreSessions([socketPath], {
      persistent: true,
      environmentId: "env-proj-size",
      environmentName: () => "Mac",
    });
    const projection = sessions.projection!;
    const sizes: unknown[] = [];
    const stop = projection.onTerminalSize((event) => sizes.push(event));
    try {
      await projection.ensureReady();
      core.pushEvent("size", "t1", { cols: 0, rows: 30 });
      core.pushEvent("size", "t1", { cols: 70, rows: 20 });
      await expect
        .poll(() => sizes)
        .toEqual([{ coreId: "core-proj-1", address: "t1", cols: 70, rows: 20 }]);
      stop();
      core.pushEvent("size", "t1", { cols: 90, rows: 28 });
      core.pushEvent("doc", "", { name: "herdr-app", version: 6 });
      await new Promise((resolve) => setTimeout(resolve, 50));
      expect(sizes).toHaveLength(1);
    } finally {
      sessions.close();
    }
  });

  test("事件流单独中断保留上次目录、不判失联、同会话自动退避重订阅，missed 快照校正目录并触发 doc 失效", async () => {
    const socketPath = join(root, "core-ev-drop.sock");
    const core = await startFakeProjectionCore(socketPath);

    const sessions = new CoreSessions([socketPath], {
      persistent: true,
      environmentId: "env-proj-2",
      environmentName: () => "Mac",
      projection: { resubscribeBaseDelayMs: 40, resubscribeMaxDelayMs: 120 },
    });
    const projection = sessions.projection!;
    const streamEvents: EnvironmentStreamEvent[] = [];
    const docInvalidations: DocInvalidatedEvent[] = [];
    const deltas: EnvironmentTerminalDelta[] = [];
    // The "syncing" state while the event channel is closed lasts only until backoff resubscribe completes: capture the snapshot right when the status event fires instead of timing a sleep.
    let duringSync: ReturnType<typeof projection.getSnapshot> | undefined;
    projection.subscribeStream((event) => {
      streamEvents.push(event);
      if (event.kind === "status" && event.freshness === "syncing")
        duringSync ??= projection.getSnapshot();
    });
    projection.onDocInvalidated((event) => docInvalidations.push(event));
    projection.subscribeDeltas((delta) => deltas.push(delta));

    try {
      await projection.ensureReady();
      await expect.poll(() => core.stats().subscribeCalls).toBe(1);
      expect(core.stats().framedConnections).toBe(1);

      // Server closes only the event channel (keeping channel 0 open): retain last directory, stay connected, and mark syncing.
      core.setSnapshotTerminals([
        { address: "t1", name: "shell", title: "after-resub", state: "live" },
      ]);
      core.setListTerminals([
        { address: "t1", name: "shell", title: "after-resub", state: "live" },
      ]);
      core.closeEventChannelOnly();

      await expect.poll(() => duringSync !== undefined).toBe(true);
      expect(duringSync?.localCore.state).toBe("connected");
      expect(duringSync?.localCore.freshness).toBe("syncing");
      expect(duringSync?.directory.cores[0]?.terminals.length).toBeGreaterThanOrEqual(2);

      // Wait for backoff auto-resubscribe to finish: reuses the same framed connection and freshness returns to fresh.
      // Wait for the resubscribe call itself before waiting for fresh (checking fresh alone could match the pre-resubscribe state).
      await expect.poll(() => core.stats().subscribeCalls).toBe(2);
      await expect.poll(() => projection.getSnapshot()?.localCore.freshness).toBe("fresh");
      expect(core.stats().framedConnections).toBe(1);
      const recovered = projection.getSnapshot()!;
      expect(recovered.localCore.state).toBe("connected");
      expect(recovered.localCore.freshness).toBe("fresh");
      expect(recovered.directory.cores[0]?.terminals.find((t) => t.address === "t1")?.title).toBe(
        "after-resub",
      );

      // Push missed snapshot: reconcile directory, mark origin === "missed", and emit layout invalidation signal.
      core.setListTerminals([
        { address: "t5", name: "missed-live", state: "live" },
        { address: "t6", name: "missed-fin", state: "finished", exit_code: 1, finished_ms: 5_000 },
      ]);
      core.pushMissed([{ address: "t5", name: "missed-live", state: "live" }]);

      await expect
        .poll(() => projection.getSnapshot()?.directory.cores[0]?.terminals.map((t) => t.address))
        .toContain("t6");
      const afterMissed = projection.getSnapshot()!;
      const addrs = afterMissed.directory.cores[0]?.terminals.map((t) => t.address) ?? [];
      expect(addrs).toContain("t5");
      expect(addrs).toContain("t6");
      expect(addrs).not.toContain("t1");
      expect(
        afterMissed.directory.cores[0]?.terminals.find((t) => t.address === "t6"),
      ).toMatchObject({ state: "finished", exitCode: 1, finishedAt: 5_000 });
      expect(deltas.some((d) => d.origin === "missed")).toBe(true);
      expect(docInvalidations.some((d) => d.reason === "missed")).toBe(true);
      expect(streamEvents.some((e) => e.kind === "snapshot" && e.reason === "missed")).toBe(true);
    } finally {
      sessions.close();
    }
  });

  test("delta 携带机器目标与移除信号，readTerminal 复用共享会话，missed 同步通知机器目标文档失效", async () => {
    const socketPath = join(root, "core-machine-delta.sock");
    const core = await startFakeProjectionCore(socketPath);
    core.setListMachines([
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
    ]);

    const sessions = new CoreSessions([socketPath], {
      persistent: true,
      environmentId: "env-proj-3",
      environmentName: () => "Mac",
    });
    const projection = sessions.projection!;
    const deltas: EnvironmentTerminalDelta[] = [];
    const docInvalidations: DocInvalidatedEvent[] = [];
    projection.subscribeDeltas((delta) => deltas.push(delta));
    projection.onDocInvalidated((event) => docInvalidations.push(event));

    try {
      await projection.ensureReady();
      await expect
        .poll(() => deltas.some((d) => d.machines?.some((m) => m.id === "machine-tx")))
        .toBe(true);

      // currentDeltas returns raw terminal facts and machine list for currently ready cores.
      const current = projection.currentDeltas();
      expect(current).toHaveLength(1);
      expect(current[0]?.coreId).toBe("core-proj-1");
      expect(current[0]?.machines?.map((m) => m.id)).toEqual(["machine-tx"]);

      // readTerminal reuses the shared control session (zero new framed connections).
      const framedBefore = core.stats().framedConnections;
      const fetched = await projection.readTerminal("core-proj-1", "t1");
      expect(fetched).toMatchObject({ address: "t1", name: "shell" });
      expect(core.stats().framedConnections).toBe(framedBefore);
      expect(core.stats().getCalls).toBe(1);

      // After missed, both local core and connected machine targets receive docInvalidated signals.
      docInvalidations.length = 0;
      core.pushMissed([{ address: "t1", name: "shell", state: "live" }]);
      await expect
        .poll(() =>
          docInvalidations
            .filter((e) => e.reason === "missed")
            .map((e) => e.coreId)
            .sort(),
        )
        .toEqual(["core-proj-1", "machine-tx"]);

      // On reset, emit a removed signal to delta subscribers.
      projection.reset();
      expect(deltas.at(-1)).toMatchObject({
        coreId: "core-proj-1",
        origin: "snapshot",
        removed: true,
      });
    } finally {
      sessions.close();
    }
  });

  test("机器目标身份失配（identity_mismatch）后不向其误发 docInvalidated，且 readTerminal 拒绝被拦截前缀", async () => {
    const socketPath = join(root, "core-machine-mismatch-doc.sock");
    const core = await startFakeProjectionCore(socketPath);
    const makeMachine = (id: string) => ({
      id,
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
    });
    core.setListMachines([makeMachine("machine-tx-old")]);

    const sessions = new CoreSessions([socketPath], {
      persistent: true,
      environmentId: "env-proj-4",
      environmentName: () => "Mac",
    });
    const projection = sessions.projection!;
    const docInvalidations: DocInvalidatedEvent[] = [];
    projection.onDocInvalidated((event) => docInvalidations.push(event));

    try {
      await projection.ensureReady();
      await expect
        .poll(() =>
          projection
            .getSnapshot()
            ?.machines.some((m) => m.id === "machine-tx-old" && m.state === "connected"),
        )
        .toBe(true);

      // Simulate same-named machine changing permanent identity followed by missed: must lock to identity_mismatch and never emit docInvalidated for the mismatched target.
      docInvalidations.length = 0;
      core.setListMachines([makeMachine("machine-tx-new")]);
      core.pushMissed([
        { address: "t1", name: "shell", state: "live" },
        { address: "tx/t9", name: "rogue", state: "live" },
      ]);

      await expect
        .poll(
          () => projection.getSnapshot()?.machines.find((m) => m.id === "machine-tx-old")?.state,
        )
        .toBe("identity_mismatch");

      expect(
        docInvalidations.some((e) => e.coreId === "core-proj-1" && e.reason === "missed"),
      ).toBe(true);
      expect(
        docInvalidations.some(
          (e) => e.coreId === "machine-tx-old" || e.coreId === "machine-tx-new",
        ),
      ).toBe(false);
      await expect(projection.readTerminal("core-proj-1", "tx/t9")).rejects.toThrow(
        /identity mismatch/i,
      );
    } finally {
      sessions.close();
    }
  });

  test("events.subscribe 首包与增量事件及 CLOSE 同 chunk 到达时不丢事件、不触发 TDZ 且自动重订阅（Spec C1）", async () => {
    const socketPath = join(root, "core-same-chunk-race.sock");
    const core = await startFakeProjectionCore(socketPath);
    // Hold supplementary read so it cannot overwrite same-chunk events, isolating the sequence of events.subscribe initial frame + same-chunk delta event + CLOSE.
    core.setHoldList(true);
    core.setCoalesceFirstSubscribe({
      event: { type: "title", terminal: "t1", data: { title: "same-chunk-title" } },
      closeAfter: true,
    });

    const sessions = new CoreSessions([socketPath], {
      persistent: true,
      environmentId: "env-proj-c1",
      environmentName: () => "Mac",
      projection: { resubscribeBaseDelayMs: 40, resubscribeMaxDelayMs: 120 },
    });
    const projection = sessions.projection!;
    const seenTitles: string[] = [];
    projection.subscribeStream((event) => {
      if (event.kind === "delta" && event.upserts) {
        for (const terminal of event.upserts) {
          seenTitles.push(terminal.title);
        }
      }
    });

    try {
      await projection.ensureReady();
      // Same-chunk delta events must be consumed after initial frame initialization instead of being written first and wiped by terminals.clear().
      expect(seenTitles).toContain("same-chunk-title");

      // Same-chunk CLOSE must trigger same-session auto-resubscribe rather than hitting a TDZ crash or stalling permanently.
      await expect.poll(() => core.stats().subscribeCalls).toBeGreaterThanOrEqual(2);
      expect(core.stats().framedConnections).toBe(1);
    } finally {
      sessions.close();
    }
  });

  test("全量补读 #supplementDirectory 清理在结果中已消失且 seq <= startSeq 的机器旧终端，保留 seq > startSeq 的新事件终端（Spec C4）", async () => {
    const socketPath = join(root, "core-machine-cleanup.sock");
    const core = await startFakeProjectionCore(socketPath);
    const txMachine = {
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
    };
    core.setListMachines([txMachine]);
    core.setSnapshotTerminals([
      { address: "t1", name: "shell", title: "local", state: "live" },
      { address: "tx/t1", name: "keep", title: "keep", state: "live" },
      { address: "tx/t2", name: "gone", title: "gone", state: "live" },
    ]);
    core.setListTerminals([
      { address: "t1", name: "shell", title: "local", state: "live" },
      { address: "tx/t1", name: "keep", title: "keep", state: "live" },
      { address: "tx/t2", name: "gone", title: "gone", state: "live" },
    ]);

    const sessions = new CoreSessions([socketPath], {
      persistent: true,
      environmentId: "env-proj-c4",
      environmentName: () => "Mac",
    });
    const projection = sessions.projection!;

    try {
      await projection.ensureReady();
      await expect
        .poll(() =>
          projection
            .getSnapshot()
            ?.directory.cores.find((c) => c.coreId === "machine-tx")
            ?.terminals.map((t) => t.address)
            .sort(),
        )
        .toEqual(["t1", "t2"]);

      // Simulate full supplementary read after machine recovery: tx/t2 exited and was removed remotely, leaving only tx/t1;
      // meanwhile, after the read was sent and before its reply arrived, tx/t3 was created via live events (seq > startSeq).
      core.setHoldList(true);
      core.setListTerminals([
        { address: "t1", name: "shell", title: "local", state: "live" },
        { address: "tx/t1", name: "keep", title: "keep", state: "live" },
      ]);

      void projection.syncHostTerminals(socketPath);
      await core.waitListHeld();

      core.pushEvent("created", "tx/t3", {
        address: "tx/t3",
        name: "fresh",
        title: "fresh",
        state: "live",
      });
      // Wait for live events to merge into the directory before releasing the delayed backfill.
      await expect
        .poll(() =>
          projection
            .getSnapshot()
            ?.directory.cores.find((c) => c.coreId === "machine-tx")
            ?.terminals.map((t) => t.address),
        )
        .toContain("t3");

      core.releaseHeldLists();
      await expect
        .poll(() =>
          projection
            .getSnapshot()
            ?.directory.cores.find((c) => c.coreId === "machine-tx")
            ?.terminals.map((t) => t.address)
            .sort(),
        )
        .toEqual(["t1", "t3"]);
    } finally {
      sessions.close();
    }
  });

  test("normalizes shownTitle, drops 10 Hz spinner rotations, throttles real title bursts at 0ms leading + 200ms trailing, and passes lifecycle events at 0ms", async () => {
    const flushIo = async () => {
      for (let i = 0; i < 6; i += 1) {
        await new Promise<void>((resolve) => setImmediate(resolve));
      }
    };

    const socketPath = join(root, "proj-title-throttle.sock");
    const core = await startFakeProjectionCore(socketPath);
    core.setSnapshotTerminals([
      { address: "t1", name: null, title: "✳ Implement feature", state: "live" },
    ]);
    core.setListTerminals([
      { address: "t1", name: null, title: "✳ Implement feature", state: "live" },
    ]);

    const sessions = new CoreSessions([socketPath], {
      persistent: true,
      environmentId: "env-proj-title",
      environmentName: () => "Mac",
    });
    const projection = sessions.projection!;
    const streamEvents: EnvironmentStreamEvent[] = [];
    const deltas: EnvironmentTerminalDelta[] = [];
    projection.subscribeStream((event) => streamEvents.push(event));
    projection.subscribeDeltas((delta) => deltas.push(delta));

    try {
      const initial = await projection.ensureReady();
      expect(initial.directory.cores[0]?.terminals[0]?.title).toBe("Implement feature");
      await expect.poll(() => core.stats().listCalls).toBeGreaterThanOrEqual(1);
      await flushIo();

      vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
      streamEvents.length = 0;
      deltas.length = 0;

      // 1. 10 Hz spinner-only rotations that normalize to the same title produce 0 downstream pushes.
      const spinnerFrames = [
        "⠋ Implement feature",
        "⠙ Implement feature",
        "⠹ Implement feature",
        "⠸ Implement feature",
        "✳ Implement feature",
        "✶ Implement feature",
        "✻ Implement feature",
        "✽ Implement feature",
        "Implement feature ⠋",
        "✳ Implement feature ◓",
      ];
      for (const frame of spinnerFrames) {
        core.pushEvent("title", "t1", { title: frame });
      }
      await flushIo();
      await vi.advanceTimersByTimeAsync(500);
      expect(streamEvents).toEqual([]);
      expect(deltas).toEqual([]);

      // 2. First real normalized title change emits at 0 ms (Leading edge).
      core.pushEvent("title", "t1", { title: "✳ Step 1" });
      await flushIo();
      expect(streamEvents).toHaveLength(1);
      expect(streamEvents[0]).toMatchObject({
        kind: "delta",
        upserts: [{ address: "t1", title: "Step 1" }],
      });
      expect(deltas).toHaveLength(1);
      expect(deltas[0]).toMatchObject({
        origin: "event",
        changedAddress: "t1",
        eventType: "title",
      });
      expect(deltas[0]?.terminals.get("t1")?.title).toBe("Step 1");

      streamEvents.length = 0;
      deltas.length = 0;

      // 3. Rapid real title changes inside the 200 ms window buffer until the trailing edge,
      // while status, foreground, and created events pass through at 0 ms immediately.
      core.pushEvent("title", "t1", { title: "⠋ Step 2" });
      core.pushEvent("title", "t1", { title: "⠙ Step 3" });
      core.pushEvent("title", "t1", { title: "Step 4 ⠹" });
      await flushIo();
      await vi.advanceTimersByTimeAsync(199);
      expect(streamEvents).toEqual([]);
      expect(deltas).toEqual([]);

      core.pushEvent("status", "t1", { status: { app: "claude" } });
      core.pushEvent("foreground", "t1", { cwd: "/workspace/step4", argv: ["claude"] });
      core.pushEvent("created", "t4", {
        address: "t4",
        name: "worker",
        title: "✳ Spawned task ⠋",
        state: "live",
      });
      await flushIo();

      expect(deltas.map((d) => d.eventType)).toEqual(["status", "foreground", "created"]);
      expect(
        streamEvents.some(
          (e) =>
            e.kind === "delta" &&
            e.upserts?.some((u) => u.address === "t4" && u.title === "Spawned task"),
        ),
      ).toBe(true);
      expect(
        streamEvents.some(
          (e) =>
            e.kind === "delta" &&
            e.upserts?.some((u) => u.address === "t1" && u.cwd === "/workspace/step4"),
        ),
      ).toBe(true);

      streamEvents.length = 0;
      deltas.length = 0;

      // Advance the final 1 ms to hit 200 ms: trailing edge emits coalesced "Step 4" once.
      await vi.advanceTimersByTimeAsync(1);
      expect(streamEvents).toHaveLength(1);
      expect(streamEvents[0]).toMatchObject({
        kind: "delta",
        upserts: [{ address: "t1", title: "Step 4", cwd: "/workspace/step4" }],
      });
      expect(deltas).toHaveLength(1);
      expect(deltas[0]?.eventType).toBe("title");
      expect(deltas[0]?.terminals.get("t1")?.title).toBe("Step 4");

      streamEvents.length = 0;
      deltas.length = 0;

      // 4. While in the post-trailing cooldown window, another title change + immediate `finished`
      // delivers `finished` at 0 ms and cancels the pending title timer so no late event fires.
      core.pushEvent("title", "t1", { title: "✳ Final step" });
      core.pushEvent("finished", "t1", { exit_code: 0, finished_ms: 12_345 });
      await flushIo();

      expect(deltas.map((d) => d.eventType)).toEqual(["finished"]);
      expect(streamEvents).toHaveLength(1);
      expect(streamEvents[0]).toMatchObject({
        kind: "delta",
        upserts: [{ address: "t1", state: "finished", title: "Final step", exitCode: 0 }],
      });

      streamEvents.length = 0;
      deltas.length = 0;
      await vi.advanceTimersByTimeAsync(500);
      expect(streamEvents).toEqual([]);
      expect(deltas).toEqual([]);

      sessions.close();
      expect(vi.getTimerCount()).toBe(0);
    } finally {
      sessions.close();
    }
  });

  test("derives readonly scratch metadata from sigo.scratch without exposing raw labels and emits upsert deltas when scratch label changes", async () => {
    const socketPath = join(root, "core-scratch-labels.sock");
    const core = await startFakeProjectionCore(socketPath);
    const sessions = new CoreSessions([socketPath], {
      persistent: true,
      environmentId: "env-scratch-labels",
      environmentName: () => "Mac",
    });
    const projection = sessions.projection!;
    const streamEvents: EnvironmentStreamEvent[] = [];
    const stopStream = projection.subscribeStream((event) => streamEvents.push(event));

    try {
      await projection.ensureReady();
      streamEvents.length = 0;

      // 1. Created terminal with sigo.scratch derives `scratch: { root }` and strips raw `labels`.
      core.pushEvent("created", "t9", {
        address: "t9",
        name: null,
        title: "zsh",
        state: "live",
        labels: { "sigo.scratch": "/repo/main", "other.internal": "do-not-leak" },
      });

      await vi.waitFor(() => {
        expect(
          streamEvents.some(
            (e) => e.kind === "delta" && e.upserts?.some((u) => u.address === "t9"),
          ),
        ).toBe(true);
      });

      const createdUpsert = streamEvents
        .flatMap((e) => (e.kind === "delta" ? (e.upserts ?? []) : []))
        .find((u) => u.address === "t9");
      expect(createdUpsert).toMatchObject({
        address: "t9",
        scratch: { root: "/repo/main" },
      });
      expect("labels" in (createdUpsert ?? {})).toBe(false);

      streamEvents.length = 0;

      // 2. Unrelated label changes do not emit stream upserts.
      core.pushEvent("labels", "t9", {
        labels: { "sigo.scratch": "/repo/main", "herdr.seen": "2" },
      });
      await new Promise((resolve) => setTimeout(resolve, 40));
      expect(streamEvents).toEqual([]);

      // 3. Clearing sigo.scratch emits a terminal upsert delta removing `scratch`.
      core.pushEvent("labels", "t9", {
        labels: { "herdr.seen": "2" },
      });
      await vi.waitFor(() => {
        expect(
          streamEvents.some(
            (e) => e.kind === "delta" && e.upserts?.some((u) => u.address === "t9"),
          ),
        ).toBe(true);
      });

      const clearedUpsert = streamEvents
        .flatMap((e) => (e.kind === "delta" ? (e.upserts ?? []) : []))
        .find((u) => u.address === "t9");
      expect(clearedUpsert).toBeDefined();
      expect(clearedUpsert?.scratch).toBeUndefined();
      expect("labels" in (clearedUpsert ?? {})).toBe(false);

      // Snapshot also reflects the cleared scratch metadata.
      const snapshotTerminal = projection
        .getSnapshot()
        ?.directory.cores[0]?.terminals.find((t) => t.address === "t9");
      expect(snapshotTerminal).toBeDefined();
      expect(snapshotTerminal?.scratch).toBeUndefined();

      stopStream();
    } finally {
      sessions.close();
    }
  });

  test("derives scratch foregroundBusy for child shells and shell scripts (PID and argv fallback) and emits foreground deltas", async () => {
    const socketPath = join(root, "core-scratch-fg.sock");
    const core = await startFakeProjectionCore(socketPath);
    const sessions = new CoreSessions([socketPath], {
      persistent: true,
      environmentId: "env-scratch-fg",
      environmentName: () => "Mac",
      projection: {
        resolveProgram: (_app, argv) => {
          const bin = argv[0]?.split("/").at(-1) ?? "";
          if (bin === "zsh" || bin === "sh" || bin === "bash") {
            return { key: "shell", name: bin, agent: false };
          }
          return { key: "program", name: bin || "cmd", agent: false };
        },
      },
    });
    const projection = sessions.projection!;
    const streamEvents: EnvironmentStreamEvent[] = [];
    const stopStream = projection.subscribeStream((event) => streamEvents.push(event));

    try {
      await projection.ensureReady();
      streamEvents.length = 0;

      // 1. Scratch terminal starts with root shell pid=100; idle foreground has same pid=100.
      core.pushEvent("created", "s1", {
        address: "s1",
        name: null,
        title: "zsh",
        state: "live",
        pid: 100,
        argv: ["/bin/zsh", "-l"],
        foreground: { pid: 100, argv: ["/bin/zsh", "-l"], cwd: "/repo/main" },
        labels: { "sigo.scratch": "/repo/main" },
      });

      await vi.waitFor(() => {
        expect(
          streamEvents.some(
            (e) => e.kind === "delta" && e.upserts?.some((u) => u.address === "s1"),
          ),
        ).toBe(true);
      });
      const initialUpsert = streamEvents
        .flatMap((e) => (e.kind === "delta" ? (e.upserts ?? []) : []))
        .find((u) => u.address === "s1");
      expect(initialUpsert?.program).toEqual({ key: "shell", name: "zsh", agent: false });
      expect(initialUpsert?.scratch).toEqual({ root: "/repo/main", foregroundBusy: false });

      streamEvents.length = 0;

      // 2. Child shell script (`sh -c "sleep 100"`) resolves to program.key="shell" but distinct pid=205 -> foregroundBusy: true.
      core.pushEvent("foreground", "s1", {
        pid: 205,
        argv: ["sh", "-c", "sleep 100"],
        cwd: "/repo/main",
      });
      await vi.waitFor(() => {
        expect(
          streamEvents.some(
            (e) =>
              e.kind === "delta" &&
              e.upserts?.some((u) => u.address === "s1" && u.scratch?.foregroundBusy === true),
          ),
        ).toBe(true);
      });
      const childShellUpsert = streamEvents
        .flatMap((e) => (e.kind === "delta" ? (e.upserts ?? []) : []))
        .find((u) => u.address === "s1");
      expect(childShellUpsert?.program).toEqual({ key: "shell", name: "sh", agent: false });
      expect(childShellUpsert?.scratch).toEqual({ root: "/repo/main", foregroundBusy: true });

      streamEvents.length = 0;

      // 3. Returning to root shell pid=100 clears foregroundBusy back to false.
      core.pushEvent("foreground", "s1", {
        pid: 100,
        argv: ["/bin/zsh", "-l"],
        cwd: "/repo/main",
      });
      await vi.waitFor(() => {
        expect(
          streamEvents.some(
            (e) =>
              e.kind === "delta" &&
              e.upserts?.some((u) => u.address === "s1" && u.scratch?.foregroundBusy === false),
          ),
        ).toBe(true);
      });

      streamEvents.length = 0;

      // 4. Synthetic terminal without PIDs compares foreground argv vs root argv (`bash ./dev.sh` -> busy, root argv -> idle).
      core.pushEvent("created", "s2", {
        address: "s2",
        name: null,
        title: "zsh",
        state: "live",
        argv: ["/bin/zsh", "-l"],
        foreground: { argv: ["bash", "./dev.sh"], cwd: "/repo/main" },
        labels: { "sigo.scratch": "/repo/main" },
      });
      await vi.waitFor(() => {
        expect(
          streamEvents.some(
            (e) =>
              e.kind === "delta" &&
              e.upserts?.some((u) => u.address === "s2" && u.scratch?.foregroundBusy === true),
          ),
        ).toBe(true);
      });

      core.pushEvent("foreground", "s2", {
        argv: ["/bin/zsh", "-l"],
        cwd: "/repo/main",
      });
      await vi.waitFor(() => {
        expect(
          streamEvents.some(
            (e) =>
              e.kind === "delta" &&
              e.upserts?.some((u) => u.address === "s2" && u.scratch?.foregroundBusy === false),
          ),
        ).toBe(true);
      });

      stopStream();
    } finally {
      sessions.close();
    }
  });
});
