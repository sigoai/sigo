import { once } from "node:events";
import { mkdtempSync, rmSync } from "node:fs";
import { createServer, type Server, type Socket } from "node:net";
import { join } from "node:path";

import { encodeFrame, FRAME_KIND } from "@sigo/hc-rpc";
import { afterEach, beforeEach, describe, expect, test } from "vitest";

import {
  applyEnvironmentStreamEvent,
  type EnvironmentProjectionState,
  type EnvironmentStreamEvent,
} from "../contract.ts";
import type { CoreLogRecordInput } from "./core-log.ts";
import { CoreIdentityChangedError, CoreSessions } from "./core-sessions.ts";
import type { MachineIdentityMismatchEvent } from "./machine-target-projection.ts";

let root: string;
let server: Server | undefined;
const sockets = new Set<Socket>();

interface FakeMachine {
  id: string;
  name: string;
  state: string;
  since_ms: number | null;
  why: string | null;
  host: string | null;
  version: string | null;
  terminals: { address: string; name: string | null; state: "live" | "finished" }[];
}

async function startMultiTargetCore(
  socketPath: string,
  options: {
    supportMachineList?: boolean;
    hangMachineListOnce?: boolean;
  } = {},
) {
  let framedConnections = 0;
  let machineListCalls = 0;
  let terminalListCalls = 0;
  let seq = 1;
  let nextChannel = 1;
  let activeSocket: Socket | undefined;
  let activeEventChannel: number | undefined;
  const supportMachineList = options.supportMachineList ?? true;
  let hangNextMachineList = options.hangMachineListOnce ?? false;
  const heldMachineLists: (() => void)[] = [];
  const executedOn: string[] = [];
  const docReadOn: string[] = [];

  const localTerminals: { address: string; name: string | null; state: "live" | "finished" }[] = [
    { address: "t1", name: "local-shell", state: "live" },
  ];

  const machines: FakeMachine[] = [
    {
      id: "machine-a",
      name: "alpha",
      state: "connected",
      since_ms: null,
      why: null,
      host: "10.0.0.1",
      version: "0.1.22",
      terminals: [{ address: "t1", name: "alpha-shell", state: "live" }],
    },
    {
      id: "machine-b",
      name: "beta",
      state: "connected",
      since_ms: null,
      why: null,
      host: "10.0.0.2",
      version: "0.1.22",
      terminals: [{ address: "t1", name: "beta-shell", state: "live" }],
    },
  ];

  const snapshotTerminals = () => [
    ...localTerminals,
    ...machines.flatMap((machine) =>
      machine.state === "connected"
        ? machine.terminals.map((terminal) => ({
            ...terminal,
            address: `${machine.name}/${terminal.address}`,
          }))
        : [],
    ),
  ];

  const formatMachines = () => machines.map(({ terminals: _terminals, ...rest }) => ({ ...rest }));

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
            core: { id: "local-core-1", name: "host-mac" },
          });
          if (wantFramed) {
            framed = true;
            framedConnections += 1;
            activeSocket = socket;
          }
          continue;
        }

        if (req.method === "events.subscribe") {
          const ch = framed ? nextChannel++ : null;
          if (ch !== null) activeEventChannel = ch;
          reply(req.id, { channel: ch, seq, terminals: snapshotTerminals() });
          continue;
        }

        if (req.method === "machine.list") {
          machineListCalls += 1;
          if (!supportMachineList) {
            fail(req.id, "method_not_found");
            continue;
          }
          if (hangNextMachineList) {
            hangNextMachineList = false;
            heldMachineLists.push(() => reply(req.id, { machines: formatMachines() }));
            continue;
          }
          reply(req.id, { machines: formatMachines() });
          continue;
        }

        if (req.method === "terminal.list") {
          terminalListCalls += 1;
          reply(req.id, {
            terminals: snapshotTerminals(),
            machines: formatMachines(),
          });
          continue;
        }

        if (req.method === "doc.get") {
          const on = typeof req.params?.["on"] === "string" ? req.params["on"] : "local";
          docReadOn.push(on);
          reply(req.id, { version: 1, value: { spaces: [] } });
          continue;
        }

        if (req.method === "machine.exec") {
          const on = typeof req.params?.["on"] === "string" ? req.params["on"] : "local";
          executedOn.push(on);
          reply(req.id, { code: 0, stdout: "", stderr: "", timed_out: false, truncated: false });
          continue;
        }

        if (req.method === "terminal.get") {
          reply(req.id, { address: req.params?.["terminal"], state: "live" });
          continue;
        }

        fail(req.id, "unknown_method");
      }
    });
  });

  server.listen(socketPath);
  await once(server, "listening");

  const emitMissed = () => {
    if (!activeSocket || activeSocket.destroyed || activeEventChannel === undefined) return;
    seq += 1;
    sendFrame(
      activeSocket,
      activeEventChannel,
      FRAME_KIND.DATA,
      Buffer.from(
        `${JSON.stringify({
          jsonrpc: "2.0",
          method: "missed",
          params: { seq, terminals: snapshotTerminals() },
        })}\n`,
      ),
    );
  };

  const emitEvent = (type: string, terminal: string, data: unknown) => {
    if (!activeSocket || activeSocket.destroyed || activeEventChannel === undefined) return;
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
  };

  return {
    machines,
    localTerminals,
    executedOn,
    docReadOn,
    get framedConnections() {
      return framedConnections;
    },
    get machineListCalls() {
      return machineListCalls;
    },
    get terminalListCalls() {
      return terminalListCalls;
    },
    emitMissed,
    emitEvent,
    setMachine(
      name: string,
      patch: Partial<Pick<FakeMachine, "id" | "state" | "since_ms" | "why" | "terminals">>,
    ) {
      const target = machines.find((item) => item.name === name);
      if (!target) throw new Error(`Unknown machine ${name}`);
      Object.assign(target, patch);
    },
    releaseHeldMachineLists() {
      for (const fn of heldMachineLists.splice(0)) fn();
    },
  };
}

async function waitFor(check: () => boolean, timeoutMs = 4_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (check()) return;
    await new Promise((resolve) => setTimeout(resolve, 15));
  }
  throw new Error("Timed out waiting for condition.");
}

beforeEach(() => {
  root = mkdtempSync("/tmp/sigo-machine-proj-");
});

afterEach(async () => {
  for (const socket of sockets) socket.destroy();
  sockets.clear();
  if (server) {
    const closing = server;
    server = undefined;
    await new Promise<void>((resolve) => closing.close(() => resolve()));
  }
  rmSync(root, { recursive: true, force: true });
});

describe("MachineTargetProjection 共享调度、故障隔离、恢复与永久身份校验", () => {
  test("单目标掉线只隔离自身并保留断线前终端快照；本机与其他目标继续更新；恢复后对齐新快照并仅推进该目标代次", async () => {
    const socketPath = join(root, "core.sock");
    const core = await startMultiTargetCore(socketPath);
    const diagnostics: CoreLogRecordInput[] = [];
    const sessions = new CoreSessions([socketPath], {
      persistent: true,
      environmentId: "env-machines",
      environmentName: () => "HostMac",
      machines: { recheckIntervalMs: 0 },
      onDiagnostic: (event) => diagnostics.push(event),
    });

    const events: EnvironmentStreamEvent[] = [];
    let clientState: EnvironmentProjectionState | undefined;
    const unsub = sessions.projection!.subscribeStream((event) => {
      events.push(event);
      const applied = applyEnvironmentStreamEvent(clientState, event);
      expect(applied.resyncRequired).toBe(false);
      clientState = applied.state;
    });

    try {
      const initial = await sessions.projection!.ensureReady();
      // Initialize client view from initial snapshot to verify incremental stream application matches state.
      clientState = {
        revision: initial.revision,
        generation: initial.generation,
        directory: initial.directory,
        localCore: initial.localCore,
        machines: initial.machines,
      };

      await waitFor(() => {
        const snap = sessions.projection!.getSnapshot();
        return snap?.machines.length === 2 && core.machineListCalls >= 1;
      });

      // Only one shared control connection is maintained.
      expect(core.framedConnections).toBe(1);
      const beforeDrop = sessions.projection!.getSnapshot()!;
      expect(beforeDrop.localCore.state).toBe("connected");
      expect(beforeDrop.machines.find((m) => m.id === "machine-a")).toMatchObject({
        state: "connected",
        freshness: "fresh",
        generation: 1,
      });
      expect(beforeDrop.machines.find((m) => m.id === "machine-b")).toMatchObject({
        state: "connected",
        freshness: "fresh",
        generation: 1,
      });

      // 1. Disconnect machine A; host emits `missed` (without alpha/t1) and syncs machine.list.
      core.setMachine("alpha", {
        state: "unreachable",
        since_ms: 1_700_000_000_000,
        why: "ssh broken pipe",
      });
      core.emitMissed();

      await waitFor(
        () =>
          sessions.projection!.getSnapshot()?.machines.find((m) => m.id === "machine-a")?.state ===
          "unreachable",
      );

      const duringDrop = sessions.projection!.getSnapshot()!;
      // Local core and machine B stay connected/fresh, unaffected by machine A dropping.
      expect(duringDrop.localCore.state).toBe("connected");
      expect(duringDrop.localCore.freshness).toBe("fresh");
      const alphaDrop = duringDrop.machines.find((m) => m.id === "machine-a")!;
      const betaDrop = duringDrop.machines.find((m) => m.id === "machine-b")!;
      expect(alphaDrop).toMatchObject({
        state: "unreachable",
        freshness: "stale",
        why: "ssh broken pipe",
        generation: 1,
      });
      expect(betaDrop).toMatchObject({
        state: "connected",
        freshness: "fresh",
        generation: 1,
      });
      // Machine A's pre-disconnect Terminal snapshot is preserved so client Panes keep the last frame.
      const alphaCoreDuringDrop = duringDrop.directory.cores.find((c) => c.coreId === "machine-a");
      expect(alphaCoreDuringDrop?.freshness).toBe("stale");
      expect(alphaCoreDuringDrop?.terminals.map((t) => t.address)).toEqual(["t1"]);

      // Local and machine B continue receiving live incremental events during the outage.
      core.localTerminals.push({ address: "t2", name: "local-live", state: "live" });
      core.emitEvent("created", "t2", { address: "t2", name: "local-live", state: "live" });
      core.machines[1]!.terminals.push({ address: "t2", name: "beta-live", state: "live" });
      core.emitEvent("created", "beta/t2", {
        address: "beta/t2",
        name: "beta-live",
        state: "live",
      });

      await waitFor(() => {
        const snap = sessions.projection!.getSnapshot()!;
        const localAddrs = snap.directory.cores
          .find((c) => c.coreId === "local-core-1")
          ?.terminals.map((t) => t.address);
        const betaAddrs = snap.directory.cores
          .find((c) => c.coreId === "machine-b")
          ?.terminals.map((t) => t.address);
        return Boolean(localAddrs?.includes("t2") && betaAddrs?.includes("t2"));
      });

      // 2. Machine A recovers (same permanent identity machine-a) with new Terminal t3 created while disconnected.
      core.setMachine("alpha", {
        state: "connected",
        since_ms: null,
        why: null,
        terminals: [
          { address: "t1", name: "alpha-shell", state: "live" },
          { address: "t3", name: "alpha-after-recover", state: "live" },
        ],
      });
      core.emitMissed();

      await waitFor(() => {
        const snap = sessions.projection!.getSnapshot()!;
        const alpha = snap.machines.find((m) => m.id === "machine-a");
        const addrs = snap.directory.cores
          .find((c) => c.coreId === "machine-a")
          ?.terminals.map((t) => t.address);
        return alpha?.state === "connected" && Boolean(addrs?.includes("t3"));
      });

      const afterRecover = sessions.projection!.getSnapshot()!;
      expect(afterRecover.machines.find((m) => m.id === "machine-a")).toMatchObject({
        state: "connected",
        freshness: "fresh",
        generation: 2,
      });
      // Machine B's generation is unchanged, proving it was isolated from machine A's recovery.
      expect(afterRecover.machines.find((m) => m.id === "machine-b")?.generation).toBe(1);
      expect(clientState?.machines.find((m) => m.id === "machine-a")?.generation).toBe(2);
      expect(
        diagnostics.some(
          (entry) => entry.scope === "machine_target" && entry.outcome === "recovered",
        ),
      ).toBe(true);
    } finally {
      unsub();
      sessions.close();
    }
  });

  test("同址/同名机器目标返回不同永久 id 时标为 identity_mismatch，绝不绑定到新 core 或混入新终端", async () => {
    const socketPath = join(root, "core-identity.sock");
    const core = await startMultiTargetCore(socketPath);
    const diagnostics: CoreLogRecordInput[] = [];
    const mismatches: MachineIdentityMismatchEvent[] = [];
    const sessions = new CoreSessions([socketPath], {
      persistent: true,
      environmentId: "env-identity",
      environmentName: () => "HostMac",
      machines: {
        recheckIntervalMs: 0,
        onIdentityMismatch: (event) => mismatches.push(event),
      },
      onDiagnostic: (event) => diagnostics.push(event),
    });

    try {
      await sessions.projection!.ensureReady();
      await waitFor(() => sessions.projection!.getSnapshot()?.machines.length === 2);

      // Same-address alpha replaced with new permanent identity machine-a-new, exposing t1 and new Terminal t99.
      core.setMachine("alpha", {
        id: "machine-a-new",
        state: "connected",
        terminals: [
          { address: "t1", name: "hijacked-shell", state: "live" },
          { address: "t99", name: "new-core-only", state: "live" },
        ],
      });
      core.emitMissed();

      await waitFor(
        () =>
          sessions.projection!.getSnapshot()?.machines.find((m) => m.id === "machine-a")?.state ===
          "identity_mismatch",
      );

      const snap = sessions.projection!.getSnapshot()!;
      const alphaStatus = snap.machines.find((m) => m.id === "machine-a")!;
      expect(alphaStatus).toMatchObject({
        id: "machine-a",
        name: "alpha",
        state: "identity_mismatch",
        freshness: "stale",
        expectedId: "machine-a",
        actualId: "machine-a-new",
        why: "Remote machine permanent identity changed; refused to bind the new core at the same address.",
      });
      // Must not silently mix the new same-address core into the directory as an available target.
      expect(snap.machines.some((m) => m.id === "machine-a-new")).toBe(false);
      // Old target keeps its pre-mismatch Terminal snapshot (alpha-shell), never mixing in t99 or hijacked-shell.
      const alphaCore = snap.directory.cores.find((c) => c.coreId === "machine-a")!;
      expect(alphaCore.machine?.state).toBe("identity_mismatch");
      expect(alphaCore.terminals.map((t) => ({ address: t.address, name: t.name }))).toEqual([
        { address: "t1", name: "alpha-shell" },
      ]);

      // Incremental events from the new same-address core are blocked and never enter the old target.
      core.emitEvent("created", "alpha/t100", {
        address: "alpha/t100",
        name: "should-be-blocked",
        state: "live",
      });
      await new Promise((resolve) => setTimeout(resolve, 40));
      expect(
        sessions
          .projection!.getSnapshot()!
          .directory.cores.find((c) => c.coreId === "machine-a")
          ?.terminals.some((t) => t.address === "t100"),
      ).toBe(false);

      // Operating on old target machine-a via CoreSessions rejects with CoreIdentityChangedError without hitting the new core.
      const ac = new AbortController();
      const oldSession = await sessions.find("machine-a", ac.signal);
      expect(oldSession).toBeDefined();
      await expect(oldSession!.documents(ac.signal).read("herdr-app")).rejects.toBeInstanceOf(
        CoreIdentityChangedError,
      );
      await expect(oldSession!.machine!.exec({ argv: ["true"] }, ac.signal)).rejects.toBeInstanceOf(
        CoreIdentityChangedError,
      );
      await expect(oldSession!.terminal("t1", ac.signal)).rejects.toBeInstanceOf(
        CoreIdentityChangedError,
      );
      expect(core.docReadOn).toEqual([]);
      expect(core.executedOn).toEqual([]);

      // Healthy machine B remains unaffected and works normally.
      const betaSession = await sessions.find("machine-b", ac.signal);
      expect(betaSession?.machine?.state).toBe("connected");
      await expect(betaSession!.documents(ac.signal).read("herdr-app")).resolves.toBeDefined();
      expect(core.docReadOn).toEqual(["beta"]);

      // Emits structured identity mismatch diagnostic and callback.
      expect(mismatches).toHaveLength(1);
      expect(mismatches[0]).toMatchObject({
        machineName: "alpha",
        expectedId: "machine-a",
        actualId: "machine-a-new",
      });
      expect(
        diagnostics.some(
          (entry) =>
            entry.scope === "machine_target" &&
            entry.stage === "identity" &&
            entry.code === "identity_changed" &&
            entry.outcome === "identity_changed",
        ),
      ).toBe(true);
    } finally {
      sessions.close();
    }
  });

  test("machine.list 共享调度器支持低频复核与单次超时隔离，不影响宿主本机 core 会话", async () => {
    const socketPath = join(root, "core-recheck.sock");
    const core = await startMultiTargetCore(socketPath, { hangMachineListOnce: true });
    const diagnostics: CoreLogRecordInput[] = [];
    const sessions = new CoreSessions([socketPath], {
      persistent: true,
      environmentId: "env-recheck",
      environmentName: () => "HostMac",
      machines: { recheckIntervalMs: 80, rpcTimeoutMs: 60 },
      onDiagnostic: (event) => diagnostics.push(event),
    });

    try {
      await sessions.projection!.ensureReady();
      // After the first machine.list timeout, only machine_target degradation is logged without disrupting the host local core session.
      await waitFor(() =>
        diagnostics.some(
          (entry) =>
            entry.scope === "machine_target" &&
            entry.stage === "rpc" &&
            entry.code === "timeout" &&
            entry.outcome === "stale",
        ),
      );
      expect(sessions.projection!.getSnapshot()!.localCore.state).toBe("connected");

      // Change beta state without event push to verify low-frequency recheck schedules a second machine.list and syncs state.
      core.setMachine("beta", { state: "connecting", since_ms: 1_700_000_000_000 });
      await waitFor(
        () =>
          core.machineListCalls >= 2 &&
          sessions.projection!.getSnapshot()?.machines.find((m) => m.id === "machine-b")?.state ===
            "reconnecting",
      );
      expect(sessions.projection!.getSnapshot()!.localCore.state).toBe("connected");
      expect(sessions.projection!.getSnapshot()!.localCore.generation).toBe(1);
      expect(
        sessions.projection!.getSnapshot()!.machines.find((m) => m.id === "machine-a")?.state,
      ).toBe("connected");
      expect(sockets.size).toBe(1);
      core.releaseHeldMachineLists();
    } finally {
      sessions.close();
    }
  });

  test("旧版 core 不支持 machine.list 时优雅降级为 terminal.list 回退并沿用永久身份校验", async () => {
    const socketPath = join(root, "core-fallback.sock");
    const core = await startMultiTargetCore(socketPath, { supportMachineList: false });
    const sessions = new CoreSessions([socketPath], {
      persistent: true,
      environmentId: "env-fallback",
      environmentName: () => "HostMac",
      machines: { recheckIntervalMs: 0 },
    });

    try {
      await sessions.projection!.ensureReady();
      await waitFor(() => sessions.projection!.getSnapshot()?.machines.length === 2);
      expect(sessions.projection!.getSnapshot()!.machines.map((m) => m.id)).toEqual([
        "machine-a",
        "machine-b",
      ]);

      // Fallback mode also blocks same-address identity changes.
      core.setMachine("alpha", { id: "machine-a-changed" });
      await sessions.projection!.refresh();
      expect(
        sessions.projection!.getSnapshot()!.machines.find((m) => m.id === "machine-a")?.state,
      ).toBe("identity_mismatch");
    } finally {
      sessions.close();
    }
  });
});
