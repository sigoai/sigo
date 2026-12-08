import { once } from "node:events";
import { mkdtempSync, rmSync } from "node:fs";
import { createServer, type Server, type Socket } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { CoreSessions } from "@sigo/environment/server";
import { encodeFrame, FRAME_KIND } from "@sigo/hc-rpc";
import { InboxMarks } from "@sigo/notifications/server";
import { arrangeInbox, type TerminalInbox } from "@sigo/terminals/contract";
import { AgentProjection, readInbox, type InboxProjectionOrigin } from "@sigo/terminals/server";
import { afterEach, expect, test } from "vitest";

import { streamInbox } from "../src/workbench.ts";

// Agent projection verified via shared EnvironmentProjection + framed core protocol stub (SIGO-261 / SIGO-264):
// single connection and single subscription, snapshot plus deltas, on-demand `terminal.get` backfill over the shared
// session when events omit fields, snapshot swap on missed/disconnect/reconnect, live convergence on machine rename
// and host switch, and backfill anti-resurrection.

interface FakeTerminal {
  address: string;
  name: string | null;
  title: string;
  state: "live" | "finished";
  reported: boolean;
  status: { state: string; app?: string; kind?: string; msg?: string; title?: string } | null;
  created_ms: number;
  status_ms: number | null;
  turn: number;
  parent: string | null;
  /** Current working directory from directory/fact state; relied on when an exited terminal has no foreground process (SIGO-195 review C3). */
  cwd?: string;
  foreground: { cwd: string } | null;
}

function terminal(address: string, patch: Partial<FakeTerminal> = {}): FakeTerminal {
  return {
    address,
    name: null,
    title: "",
    state: "live",
    reported: false,
    status: null,
    created_ms: 1000,
    status_ms: null,
    turn: 0,
    parent: null,
    foreground: { cwd: "/work" },
    ...patch,
  };
}

class FakeFramedCore {
  readonly terminals = new Map<string, FakeTerminal>();
  readonly machineTerminals = new Map<string, FakeTerminal>();
  readonly server: Server;
  readonly id: string;
  readonly sockets = new Set<Socket>();
  activeSocket: Socket | undefined;
  activeEventChannel: number | undefined;
  seq = 1;
  framedConnections = 0;
  subscribeCalls = 0;
  listCalls = 0;
  getCalls = 0;
  holdNextGet = false;
  heldGets: (() => void)[] = [];
  notifyGetHeld: (() => void) | undefined;
  machine: { id: string; name: string; state: string } | undefined;

  constructor(id: string) {
    this.id = id;
    let nextChannel = 1;
    this.server = createServer((socket) => {
      this.sockets.add(socket);
      socket.on("error", () => socket.destroy());
      socket.once("close", () => {
        this.sockets.delete(socket);
        if (this.activeSocket === socket) {
          this.activeSocket = undefined;
          this.activeEventChannel = undefined;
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
              if (this.activeEventChannel === ch) this.activeEventChannel = undefined;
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
              core: { id: this.id, name: "host-local" },
              generation: 1,
              framed: wantFramed,
            });
            framed = wantFramed;
            if (framed) {
              this.framedConnections += 1;
              this.activeSocket = socket;
            }
            continue;
          }

          if (req.method === "events.subscribe") {
            this.subscribeCalls += 1;
            const ch = framed ? nextChannel++ : null;
            if (ch !== null) this.activeEventChannel = ch;
            sendReply(req.id, {
              channel: ch,
              seq: this.seq,
              terminals: this.allTerminals(),
            });
            continue;
          }

          if (req.method === "terminal.list") {
            this.listCalls += 1;
            sendReply(req.id, {
              terminals: this.allTerminals(),
              machines: this.machinesList(),
            });
            continue;
          }

          if (req.method === "machine.list") {
            sendReply(req.id, { machines: this.machinesList() });
            continue;
          }

          if (req.method === "terminal.get") {
            this.getCalls += 1;
            const rawAddress = String(req.params?.["terminal"] ?? "");
            const slash = rawAddress.indexOf("/");
            const local = slash < 0 ? rawAddress : rawAddress.slice(slash + 1);
            const found =
              slash < 0
                ? this.terminals.get(local)
                : this.machine && this.machine.name === rawAddress.slice(0, slash)
                  ? this.machineTerminals.get(local)
                  : undefined;
            const respond = () => {
              if (!found) sendFail(req.id, "not_found");
              else
                sendReply(req.id, {
                  ...found,
                  address: rawAddress,
                });
            };
            if (this.holdNextGet) {
              this.holdNextGet = false;
              this.heldGets.push(respond);
              this.notifyGetHeld?.();
              this.notifyGetHeld = undefined;
              continue;
            }
            respond();
            continue;
          }

          sendReply(req.id, {});
        }
      });
    });
  }

  private allTerminals(): FakeTerminal[] {
    const remote =
      this.machine && this.machine.state === "connected"
        ? [...this.machineTerminals.values()].map((item) => {
            const copy = Object.assign({}, item);
            copy.address = `${this.machine!.name}/${item.address}`;
            return copy;
          })
        : [];
    return [...this.terminals.values(), ...remote];
  }

  private machinesList() {
    if (!this.machine) return [];
    return [
      {
        ...this.machine,
        since_ms: null,
        why: null,
        host: "fixture",
        version: "0.1.22",
        target: "fixture",
        session: null,
        temporary: false,
        via: false,
        keeps_running_after_logout: null,
        logout_linger_user: null,
      },
    ];
  }

  pushEvent(type: string, address: string, data: unknown) {
    if (!this.activeSocket || this.activeEventChannel === undefined) {
      throw new Error("No active event channel");
    }
    this.seq += 1;
    this.activeSocket.write(
      encodeFrame(
        this.activeEventChannel,
        FRAME_KIND.DATA,
        Buffer.from(
          `${JSON.stringify({
            jsonrpc: "2.0",
            method: "event",
            params: { seq: this.seq, type, terminal: address, data },
          })}\n`,
        ),
      ),
    );
  }

  report(address: string, status: FakeTerminal["status"], at: number, turn = 0) {
    const current = this.terminals.get(address)!;
    current.reported = true;
    current.status_ms = at;
    current.turn = turn;
    current.status = status;
    this.pushEvent("status", address, { records: {}, reported: true, status });
  }

  pushMissed() {
    if (!this.activeSocket || this.activeEventChannel === undefined) {
      throw new Error("No active event channel");
    }
    this.seq += 10;
    this.activeSocket.write(
      encodeFrame(
        this.activeEventChannel,
        FRAME_KIND.DATA,
        Buffer.from(
          `${JSON.stringify({
            jsonrpc: "2.0",
            method: "missed",
            params: { seq: this.seq, terminals: this.allTerminals() },
          })}\n`,
        ),
      ),
    );
  }

  dropAll() {
    for (const s of this.sockets) s.destroy();
    this.sockets.clear();
  }

  waitGetHeld(): Promise<void> {
    if (this.heldGets.length > 0) return Promise.resolve();
    return new Promise((resolve) => {
      this.notifyGetHeld = resolve;
    });
  }

  releaseHeldGets() {
    for (const fn of this.heldGets.splice(0)) fn();
  }
}

const cleanups: (() => void)[] = [];

afterEach(() => {
  for (const cleanup of cleanups.splice(0)) cleanup();
});

async function start(setup?: (core: FakeFramedCore) => void) {
  const stop = new AbortController();
  const root = mkdtempSync(join(tmpdir(), "sigo-projection-"));
  const socket = join(root, "core.sock");
  const core = new FakeFramedCore("fake-core");
  setup?.(core);
  core.server.listen(socket);
  await once(core.server, "listening");
  const sessions = new CoreSessions([socket], {
    persistent: true,
    environmentId: "env-1",
    reconnectBaseDelayMs: 40,
    reconnectMaxDelayMs: 80,
  });
  const projection = new AgentProjection(sessions, "env-1");
  void projection.run(stop.signal);
  cleanups.push(() => {
    stop.abort();
    sessions.close();
    core.dropAll();
    core.server.close();
    rmSync(root, { recursive: true, force: true });
  });
  async function inbox(): Promise<TerminalInbox | undefined> {
    return projection.current()?.inbox;
  }
  return { core, sessions, projection, inbox, root, socket };
}

test("快照加增量：未上报终端只进降级列表，上报后按分组成条目并带补读的 status_ms", async () => {
  const { core, inbox } = await start((c) => {
    c.terminals.set("t1", terminal("t1", { name: "plain" }));
    c.terminals.set("t2", terminal("t2", { name: "agent" }));
  });
  await expect.poll(inbox).toEqual({
    entries: [],
    fallback: [
      { reference: { environmentId: "env-1", coreId: "fake-core", address: "t1" }, title: "plain" },
      { reference: { environmentId: "env-1", coreId: "fake-core", address: "t2" }, title: "agent" },
    ],
  });
  expect(core.framedConnections).toBe(1);
  expect(core.subscribeCalls).toBe(1);
  core.report("t2", { state: "blocked", app: "codex", kind: "question", msg: "继续吗？" }, 5000);
  await expect
    .poll(async () => (await inbox())?.entries)
    .toEqual([
      {
        reference: { environmentId: "env-1", coreId: "fake-core", address: "t2" },
        group: "attention",
        state: "blocked",
        title: "agent",
        agent: "codex",
        kind: "question",
        message: "继续吗？",
        progress: null,
        since: 5000,
        turn: 0,
        parent: null,
        cwd: "/work",
        request: {
          reference: { environmentId: "env-1", coreId: "fake-core", address: "t2" },
          createdAt: 1000,
          turn: 0,
          blockedAt: 5000,
        },
        createdAt: 1000,
        mark: { read: false, snoozedUntil: null, remindedAt: null, muted: false },
      },
    ]);
  expect((await inbox())?.fallback).toBeNull();
});

test("missed 与断线都换成新快照，不残留旧条目", async () => {
  const { core, inbox } = await start((c) => {
    c.terminals.set("t1", terminal("t1", { reported: true, status: { state: "working" } }));
  });
  await expect.poll(async () => (await inbox())?.entries.map((e) => e.group)).toEqual(["active"]);

  // Subscriber fell behind: core emits missed plus a fresh snapshot where t1 was removed and t3 appeared.
  core.terminals.delete("t1");
  core.terminals.set("t3", terminal("t3", { reported: true, status: { state: "done" } }));
  core.pushMissed();
  await expect
    .poll(async () => (await inbox())?.entries.map((e) => [e.reference.address, e.group]))
    .toEqual([["t3", "done"]]);

  // Subscription interrupted: during disconnect t3 finished and t4 reported error; after reconnect only the fresh snapshot facts remain.
  core.terminals.delete("t3");
  core.terminals.set("t4", terminal("t4", { reported: true, status: { state: "error" } }));
  core.dropAll();
  await expect
    .poll(async () => (await inbox())?.entries.map((e) => [e.reference.address, e.group]))
    .toEqual([["t4", "attention"]]);
});

test("Kept 终端等待替代 shell（没有前台）时终端仍算在：静音不丢，请求不可回答；终端结束才删", async () => {
  const { core, projection, inbox, root } = await start((c) => {
    c.terminals.set(
      "t1",
      terminal("t1", { reported: true, status: { state: "blocked" }, status_ms: 5000 }),
    );
  });
  await expect.poll(async () => (await inbox())?.entries.length).toBe(1);
  const [entry] = (await inbox())!.entries;
  const marks = new InboxMarks(root, "env-1");
  try {
    marks.mark("mute", entry!);
    // Previous foreground process exited, and core has not started the replacement shell yet.
    core.terminals.set("t1", terminal("t1", { foreground: null }));
    core.pushMissed();
    await expect.poll(async () => (await inbox())?.fallback).toEqual([]);
    const projected = projection.current()!;
    expect(projected.resolve(entry!.reference)).not.toEqual({ status: "terminal_unavailable" });
    expect(projected.resolve(entry!.request!)).toEqual({ status: "terminal_unavailable" });
    marks.settle(projection);
    expect(marks.decorate({ entries: [entry!], fallback: null }).entries[0]?.mark.muted).toBe(true);
    // Terminal finished: mute mark is removed along with it.
    core.terminals.set("t1", terminal("t1", { state: "finished", foreground: null }));
    core.pushMissed();
    await expect
      .poll(() => projection.current()?.resolve(entry!.reference))
      .toEqual({ status: "terminal_unavailable" });
    marks.settle(projection);
    expect(marks.decorate({ entries: [entry!], fallback: null }).entries[0]?.mark.muted).toBe(
      false,
    );
  } finally {
    marks.close();
  }
});

test("远端子 Agent 按父 core 的主机名归入本机 Agent 的树", async () => {
  const { inbox } = await start((c) => {
    c.terminals.set("t1", terminal("t1", { reported: true, status: { state: "working" } }));
    c.machine = { id: "machine-1", name: "tx", state: "connected" };
    c.machineTerminals.set(
      "t2",
      terminal("t2", {
        parent: "host-local/t1",
        reported: true,
        status: { state: "blocked" },
      }),
    );
  });
  await expect
    .poll(async () => {
      const entries = (await inbox())?.entries ?? [];
      return arrangeInbox(entries).find(({ group }) => group === "attention")?.rows;
    })
    .toMatchObject([
      {
        entry: { reference: { coreId: "fake-core", address: "t1" } },
        helpers: [{ reference: { coreId: "machine-1", address: "t2" } }],
      },
    ]);
});

test("机器改名后共享投影按新机器名收敛终端事实", async () => {
  const { core, sessions, projection } = await start((c) => {
    c.machine = { id: "machine-1", name: "tx", state: "connected" };
    c.machineTerminals.set("t1", terminal("t1", { foreground: { cwd: "/remote" } }));
  });
  await expect.poll(() => projection.cwds("machine-1").get("t1")).toBe("/remote");

  // `hc machine rename tx tx2`: after rename, shared sync picks up the new machine name and new terminal.
  core.machine = { id: "machine-1", name: "tx2", state: "connected" };
  core.machineTerminals.clear();
  core.machineTerminals.set("t2", terminal("t2", { foreground: { cwd: "/renamed" } }));
  await sessions.projection?.refresh();
  await expect.poll(() => projection.cwds("machine-1").get("t2")).toBe("/renamed");
  expect(projection.cwds("machine-1").get("t1")).toBeUndefined();
});

test("同一机器从 core A 换到 core B 提供时投影按新宿主收敛（SIGO-195 review C1）", async () => {
  const stop = new AbortController();
  const root = mkdtempSync(join(tmpdir(), "sigo-projection-switch-"));
  const socketA = join(root, "core-a.sock");
  const socketB = join(root, "core-b.sock");
  const coreA = new FakeFramedCore("core-a");
  coreA.machine = { id: "machine-1", name: "tx", state: "connected" };
  coreA.machineTerminals.set("ta", terminal("ta", { foreground: { cwd: "/core-a" } }));
  const coreB = new FakeFramedCore("core-b");
  coreB.machine = { id: "machine-1", name: "tx", state: "connected" };
  coreB.machineTerminals.set("tb", terminal("tb", { foreground: { cwd: "/core-b" } }));
  coreA.server.listen(socketA);
  coreB.server.listen(socketB);
  await Promise.all([once(coreA.server, "listening"), once(coreB.server, "listening")]);

  let activeSocket = socketA;
  const sessions = new CoreSessions(async () => [activeSocket], {
    persistent: true,
    environmentId: "env-1",
  });
  const projection = new AgentProjection(sessions, "env-1");
  cleanups.push(() => {
    stop.abort();
    sessions.close();
    coreA.dropAll();
    coreB.dropAll();
    coreA.server.close();
    coreB.server.close();
    rmSync(root, { recursive: true, force: true });
  });

  void projection.run(stop.signal);
  await expect.poll(() => projection.cwds("machine-1").get("ta")).toBe("/core-a");

  activeSocket = socketB;
  sessions.reset();
  projection.refresh();
  await expect.poll(() => projection.cwds("machine-1").get("tb")).toBe("/core-b");
  expect(projection.cwds("machine-1").get("ta")).toBeUndefined();
});

test("已结束终端退回目录里的 cwd，Space 落点不永久 pending（SIGO-195 review C3）", async () => {
  const { projection } = await start((c) => {
    c.terminals.set("t1", terminal("t1", { state: "finished", foreground: null, cwd: "/gone" }));
  });
  await expect.poll(() => projection.cwds("fake-core").get("t1")).toBe("/gone");
});

test("未启用共享 EnvironmentProjection 时 AgentProjection 拒绝运行（无旧回退路径）", async () => {
  const sessions = new CoreSessions([]);
  const projection = new AgentProjection(sessions, "env-1");
  await expect(projection.run(AbortSignal.timeout(1000))).rejects.toThrow(
    "AgentProjection requires CoreSessions with shared EnvironmentProjection enabled.",
  );
});

test("共享事件源模式：单连接单订阅、无重复 subscribeCore、明确区分 snapshot/event/missed 且补读防复活", async () => {
  const stop = new AbortController();
  const root = mkdtempSync(join(tmpdir(), "sigo-projection-shared-"));
  const socket = join(root, "core.sock");
  const framedCore = new FakeFramedCore("shared-core");
  framedCore.terminals.set("t1", terminal("t1", { name: "local-agent" }));
  framedCore.machine = { id: "machine-1", name: "tx", state: "connected" };
  framedCore.machineTerminals.set(
    "t2",
    terminal("t2", {
      name: "remote-agent",
      parent: "host-local/t1",
      reported: true,
      status: { state: "blocked", app: "codex", msg: "远端旧问题" },
      status_ms: 4000,
      turn: 1,
    }),
  );
  framedCore.server.listen(socket);
  await once(framedCore.server, "listening");

  const sessions = new CoreSessions([socket], {
    persistent: true,
    environmentId: "env-shared",
    reconnectBaseDelayMs: 40,
    reconnectMaxDelayMs: 80,
  });
  const projection = new AgentProjection(sessions, "env-shared");
  const history: { origin: InboxProjectionOrigin | undefined; addresses: string[] }[] = [];
  projection.subscribe(() => {
    const current = projection.current();
    history.push({
      origin: current?.origin,
      addresses:
        current?.inbox.entries.map((e) => `${e.reference.coreId}:${e.reference.address}`) ?? [],
    });
  });

  try {
    void projection.run(stop.signal);
    await expect
      .poll(() =>
        projection
          .current()
          ?.inbox.entries.map((e) => `${e.reference.coreId}:${e.reference.address}`),
      )
      .toEqual(["machine-1:t2"]);

    // 1. Even with both a local core and a Machine target, only 1 shared framed connection and 1 logical `events.subscribe` subscription are opened.
    expect(framedCore.framedConnections).toBe(1);
    expect(framedCore.subscribeCalls).toBe(1);
    expect(projection.current()?.origin).toBe("snapshot");

    // 2. New incremental status event: backfills `status_ms` on demand over the shared session and publishes `origin === "event"` without opening a new connection.
    framedCore.report("t1", { state: "blocked", app: "codex", msg: "本地新问题" }, 6000, 1);
    await expect
      .poll(
        () => projection.current()?.inbox.entries.find((e) => e.reference.address === "t1")?.since,
      )
      .toBe(6000);
    expect(projection.current()?.origin).toBe("event");
    expect(framedCore.framedConnections).toBe(1);
    expect(framedCore.subscribeCalls).toBe(1);

    // 3. Concurrent backfill anti-resurrection: if t1 is removed while `terminal.get` is in flight, the late reply must not resurrect t1.
    framedCore.holdNextGet = true;
    framedCore.report("t1", { state: "done", app: "codex" }, 7000, 1);
    await framedCore.waitGetHeld();
    framedCore.terminals.delete("t1");
    framedCore.pushEvent("removed", "t1", null);
    await expect
      .poll(() => projection.current()?.inbox.entries.some((e) => e.reference.address === "t1"))
      .toBe(false);
    framedCore.releaseHeldGets();
    await new Promise((resolve) => setTimeout(resolve, 60));
    expect(projection.current()?.inbox.entries.some((e) => e.reference.address === "t1")).toBe(
      false,
    );

    // 4. `missed` snapshot: refreshes to the new snapshot and sets `origin === "missed"`.
    framedCore.terminals.set(
      "t3",
      terminal("t3", {
        name: "missed-agent",
        reported: true,
        status: { state: "blocked", app: "codex", msg: "missed期间出现" },
        status_ms: 8000,
        turn: 1,
      }),
    );
    framedCore.pushMissed();
    await expect
      .poll(() => projection.current()?.inbox.entries.some((e) => e.reference.address === "t3"))
      .toBe(true);
    expect(
      history.some((item) => item.origin === "missed" && item.addresses.includes("shared-core:t3")),
    ).toBe(true);

    // 5. Underlying connection drops and reconnects: automatically recovers the latest state with `origin === "snapshot"`, without opening a separate subscription.
    framedCore.terminals.delete("t3");
    framedCore.terminals.set(
      "t4",
      terminal("t4", {
        name: "reconnected-agent",
        reported: true,
        status: { state: "error", app: "codex", msg: "断线期间出错" },
        status_ms: 9000,
        turn: 1,
      }),
    );
    framedCore.dropAll();
    await expect
      .poll(() => projection.current()?.inbox.entries.map((e) => e.reference.address))
      .toEqual(expect.arrayContaining(["t4", "t2"]));
    expect(projection.current()?.inbox.entries.some((e) => e.reference.address === "t3")).toBe(
      false,
    );
    expect(projection.current()?.origin).toBe("snapshot");
    expect(framedCore.subscribeCalls).toBe(2);
  } finally {
    stop.abort();
    sessions.close();
    framedCore.dropAll();
    framedCore.server.close();
    rmSync(root, { recursive: true, force: true });
  }
});

test("incremental O(1) title updates normalize shownTitle and skip Inbox rebuild/stream broadcast when masked or unchanged", async () => {
  const stop = new AbortController();
  const root = mkdtempSync(join(tmpdir(), "sigo-projection-title-o1-"));
  const socket = join(root, "core.sock");
  const framedCore = new FakeFramedCore("title-core");
  framedCore.terminals.set(
    "t1",
    terminal("t1", {
      title: "raw-1",
      reported: true,
      status: { state: "working", app: "claude", title: "Reported status title" },
      status_ms: 1000,
      turn: 1,
    }),
  );
  framedCore.terminals.set(
    "t2",
    terminal("t2", {
      name: "Explicit custom name",
      title: "raw-2",
      reported: true,
      status: { state: "working", app: "codex" },
      status_ms: 2000,
      turn: 1,
    }),
  );
  framedCore.terminals.set("t3", terminal("t3", { title: "plain-shell", reported: false }));
  framedCore.terminals.set(
    "t4",
    terminal("t4", {
      name: null,
      title: "✳ Initial agent task ⠋",
      reported: true,
      status: { state: "working", app: "claude" },
      status_ms: 3000,
      turn: 1,
    }),
  );
  framedCore.server.listen(socket);
  await once(framedCore.server, "listening");

  // Direct non-projection `readInbox` entrypoint must also normalize spinner frames via `shownTitle`.
  const directRead = await readInbox(new CoreSessions([socket]), "env-title-o1");
  expect(directRead.inbox.entries.find((e) => e.reference.address === "t4")?.title).toBe(
    "Initial agent task",
  );

  const sessions = new CoreSessions([socket], {
    persistent: true,
    environmentId: "env-title-o1",
  });
  const projection = new AgentProjection(sessions, "env-title-o1");

  const lifetime = new AbortController();
  const access = {
    active: () => !lifetime.signal.aborted,
    watch(controller: AbortController) {
      const abort = () => controller.abort();
      lifetime.signal.addEventListener("abort", abort, { once: true });
      return () => lifetime.signal.removeEventListener("abort", abort);
    },
  };

  try {
    void projection.run(stop.signal);
    await expect
      .poll(() =>
        projection
          .current()
          ?.inbox.entries.map((e) => e.reference.address)
          .sort(),
      )
      .toEqual(["t1", "t2", "t4"]);

    const response = streamInbox(projection, access);
    const reader = response.body!.pipeThrough(new TextDecoderStream()).getReader();
    let buffer = "";
    const nextStreamEvent = async () => {
      while (!buffer.includes("\n")) {
        const chunk = await reader.read();
        if (chunk.done) throw new Error("Inbox stream ended unexpectedly");
        buffer += chunk.value;
      }
      const nl = buffer.indexOf("\n");
      const line = buffer.slice(0, nl);
      buffer = buffer.slice(nl + 1);
      return JSON.parse(line) as Record<string, unknown>;
    };

    const firstEvent = await nextStreamEvent();
    expect(firstEvent["kind"]).toBe("snapshot");

    const beforeEntries = projection.current()!.inbox.entries;
    const entryT1Before = beforeEntries.find((e) => e.reference.address === "t1")!;
    const entryT2Before = beforeEntries.find((e) => e.reference.address === "t2")!;
    const entryT4Before = beforeEntries.find((e) => e.reference.address === "t4")!;
    expect(entryT4Before.title).toBe("Initial agent task");

    let notifications = 0;
    projection.subscribe(() => {
      notifications += 1;
    });

    // Masked by status.title (t1), masked by custom name (t2), unreported plain shell (t3),
    // and spinner-only rotation on t4: all must produce 0 AgentProjection notifications and 0 stream pushes.
    framedCore.pushEvent("title", "t1", { title: "✳ New underlying OSC 1" });
    framedCore.pushEvent("title", "t2", { title: "✳ New underlying OSC 2" });
    framedCore.pushEvent("title", "t3", { title: "✳ New plain shell OSC" });
    framedCore.pushEvent("title", "t4", { title: "⠋ Initial agent task" });
    framedCore.pushEvent("title", "t4", { title: "Initial agent task ◓" });

    await new Promise((resolve) => setTimeout(resolve, 60));
    expect(notifications).toBe(0);
    expect(buffer).toBe("");

    // Unmasked real title change on t4 updates ONLY t4 in O(1) (preserving sibling entry references) and pushes 1 upsert.
    framedCore.pushEvent("title", "t4", { title: "✳ Updated agent task ⠋" });
    await expect.poll(() => notifications).toBe(1);

    const streamDelta = await nextStreamEvent();
    expect(streamDelta).toMatchObject({
      kind: "entry",
      entry: {
        reference: { address: "t4" },
        title: "Updated agent task",
      },
    });

    const afterEntries = projection.current()!.inbox.entries;
    expect(afterEntries.find((e) => e.reference.address === "t1")).toBe(entryT1Before);
    expect(afterEntries.find((e) => e.reference.address === "t2")).toBe(entryT2Before);
    expect(afterEntries.find((e) => e.reference.address === "t4")?.title).toBe(
      "Updated agent task",
    );

    lifetime.abort();
    await reader.cancel().catch(() => undefined);
  } finally {
    lifetime.abort();
    stop.abort();
    sessions.close();
    framedCore.dropAll();
    framedCore.server.close();
    rmSync(root, { recursive: true, force: true });
  }
});
