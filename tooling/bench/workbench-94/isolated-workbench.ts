// Isolated dual-core (local `default` + loopback `Machine target`) 94-pane setup and teardown (SIGO-458).
// Never touches the developer's daily `herdr-core`, `HC_SOCKET`, or `~/.sigo`.
import { execFileSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createConnection } from "node:net";
import { dirname, join } from "node:path";

import { z } from "zod";

import { writeSgrCjkPayload } from "../terminal-compare/payload.ts";
import {
  buildWorkbench94Topology,
  DEFAULT_WORKBENCH_94_SCALE,
  type LayoutSpaceSeed,
  type LayoutTabSeed,
  type Workbench94Topology,
} from "./topology.ts";
import {
  buildAgentSpinnerScript,
  buildNeighborWorkloadScript,
  readAgentCounterFile,
  readNeighborCounterFile,
  type NeighborCounterSnapshot,
  type Workbench94WorkloadId,
} from "./workloads.ts";

const SGR_CJK_SEED_BYTES = 8 * 1024 * 1024;

const serverStatusSchema = z.object({
  pid: z.number().int().positive().optional(),
});

const machineAddSchema = z.object({
  name: z.string().min(1),
});

const terminalRunResultSchema = z.object({
  address: z.string().min(1),
});

const terminalListResultSchema = z.object({
  terminals: z.array(
    z.object({
      address: z.string(),
      state: z.string(),
    }),
  ),
});

const docGetResultSchema = z.object({
  version: z.number().int().nonnegative(),
});

const jsonRpcReplySchema = z.object({
  id: z.number().optional(),
  result: z.unknown().optional(),
  error: z.unknown().optional(),
});

export interface IsolatedCoreHandle {
  readonly hc: string;
  readonly root: string;
  readonly socketPath: string;
  readonly env: Record<string, string>;
}

export interface WorkloadCounterSnapshot {
  readonly neighbor: NeighborCounterSnapshot;
  readonly totalAgentTitleEvents: number;
}

export interface IsolatedWorkbench94 {
  readonly root: string;
  readonly host: IsolatedCoreHandle;
  readonly remote: IsolatedCoreHandle;
  readonly hostCorePid: number;
  readonly remoteCorePid: number;
  readonly topology: Workbench94Topology;
  setWorkloadMode(mode: Workbench94WorkloadId | "stop"): void;
  readWorkloadCounters(): WorkloadCounterSnapshot;
  readTerminalScreen(address: string): string;
  /**
   * Marginal-memory probe (SIGO-531): spawn `count` more idle background shells and append them to the local layout as one more
   * Project of 2-pane Tabs (never shown), returning their addresses.
   */
  addBackgroundPanes(count: number): Promise<string[]>;
  dispose(): Promise<void>;
}

function resolveHcBinary(): string {
  const hc = execFileSync("sh", ["-c", "command -v hc"], { encoding: "utf8" }).trim();
  if (!hc) {
    throw new Error("Could not locate `hc` binary on PATH.");
  }
  return hc;
}

function createIsolatedCoreHandle(hc: string, coreRoot: string): IsolatedCoreHandle {
  mkdirSync(join(coreRoot, "herdr-core"), { recursive: true, mode: 0o700 });
  mkdirSync(join(coreRoot, "state"), { recursive: true, mode: 0o700 });
  const socketPath = join(coreRoot, "herdr-core", "default.sock");
  if (!socketPath.startsWith(coreRoot)) {
    throw new Error(`Refusing non-isolated HC_SOCKET path: ${socketPath}`);
  }
  const pathEnv = `${dirname(hc)}:${process.env.PATH ?? "/usr/bin:/bin:/usr/sbin:/sbin"}`;
  return {
    hc,
    root: coreRoot,
    socketPath,
    env: {
      HOME: coreRoot,
      PATH: pathEnv,
      XDG_RUNTIME_DIR: coreRoot,
      XDG_CONFIG_HOME: coreRoot,
      XDG_STATE_HOME: coreRoot,
      XDG_DATA_HOME: coreRoot,
      XDG_CACHE_HOME: coreRoot,
      SIGO_STATE_DIR: join(coreRoot, "state"),
      HC_SOCKET: socketPath,
    },
  };
}

function execHc(handle: IsolatedCoreHandle, args: readonly string[]): string {
  return execFileSync(handle.hc, [...args], {
    env: handle.env,
    cwd: handle.root,
    encoding: "utf8",
    timeout: 20_000,
    stdio: ["ignore", "pipe", "pipe"],
  });
}

async function coreJsonRpc(
  socketPath: string,
  method: string,
  params: Record<string, unknown> = {},
): Promise<unknown> {
  const socket = createConnection(socketPath).setEncoding("utf8");
  try {
    socket.write(
      [
        JSON.stringify({ jsonrpc: "2.0", id: 1, method: "hello", params: { generation: 1 } }),
        JSON.stringify({ jsonrpc: "2.0", id: 2, method, params }),
        "",
      ].join("\n"),
    );
    let pending = "";
    for await (const chunk of socket) {
      pending += chunk;
      const lines = pending.split("\n");
      pending = lines.pop() ?? "";
      for (const line of lines) {
        if (!line.trim()) continue;
        const parsed = jsonRpcReplySchema.safeParse(JSON.parse(line) as unknown);
        if (!parsed.success) continue;
        if (parsed.data.id === 2) {
          if (parsed.data.error !== undefined) {
            throw new Error(`Core RPC ${method} failed: ${JSON.stringify(parsed.data.error)}`);
          }
          return parsed.data.result;
        }
      }
    }
    throw new Error(`Core closed Unix socket without replying to ${method}.`);
  } finally {
    socket.destroy();
  }
}

async function seedLayoutSnapshot(
  socketPath: string,
  spaces: readonly LayoutSpaceSeed[],
  machineName?: string,
): Promise<void> {
  const getRaw = await coreJsonRpc(socketPath, "doc.get", {
    name: "herdr-app",
    ...(machineName !== undefined && { on: machineName }),
  });
  const current = docGetResultSchema.safeParse(getRaw);
  const version = current.success ? current.data.version : 0;
  await coreJsonRpc(socketPath, "doc.set", {
    name: "herdr-app",
    version,
    value: { spaces },
    ...(machineName !== undefined && { on: machineName }),
  });
}

async function spawnTerminalRpc(
  socketPath: string,
  params: {
    readonly argv: readonly string[];
    readonly cwd: string;
    readonly name?: string;
    readonly on?: string;
  },
): Promise<string> {
  const raw = await coreJsonRpc(socketPath, "terminal.run", {
    argv: params.argv,
    cwd: params.cwd,
    no_parent: true,
    no_notify: true,
    ...(params.name !== undefined && { name: params.name }),
    ...(params.on !== undefined && { on: params.on }),
  });
  const parsed = terminalRunResultSchema.safeParse(raw);
  if (!parsed.success) {
    throw new Error(`terminal.run returned unexpected payload: ${JSON.stringify(raw)}`);
  }
  return parsed.data.address;
}

async function mapInBatches<T, R>(
  items: readonly T[],
  batchSize: number,
  worker: (item: T) => Promise<R>,
): Promise<R[]> {
  const results: R[] = [];
  for (let i = 0; i < items.length; i += batchSize) {
    const slice = items.slice(i, i + batchSize);
    const batch = await Promise.all(slice.map(worker));
    results.push(...batch);
  }
  return results;
}

function isPidAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error: unknown) {
    return error instanceof Error && "code" in error && error.code === "EPERM";
  }
}

async function waitForPidExit(pid: number, label: string, timeoutMs = 15_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (isPidAlive(pid)) {
    if (Date.now() >= deadline) {
      throw new Error(`Timed out waiting for ${label} (PID ${pid}) to exit.`);
    }
    await new Promise((r) => setTimeout(r, 100));
  }
}

function readCorePid(handle: IsolatedCoreHandle): number {
  const raw = execHc(handle, ["server", "status", "--json"]);
  const parsed = serverStatusSchema.safeParse(JSON.parse(raw) as unknown);
  if (!parsed.success || parsed.data.pid === undefined) {
    throw new Error(`Could not determine isolated herdr-core PID from status: ${raw}`);
  }
  return parsed.data.pid;
}

async function waitForCondition(
  predicate: () => Promise<boolean> | boolean,
  description: string,
  timeoutMs = 20_000,
): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!(await predicate())) {
    if (Date.now() >= deadline) {
      throw new Error(`Timed out waiting for ${description}.`);
    }
    await new Promise((r) => setTimeout(r, 80));
  }
}

/** Start local + loopback Machine target isolated cores, 154 terminals, and the 94-pane layout. */
export async function startIsolatedWorkbench94(): Promise<IsolatedWorkbench94> {
  const hc = resolveHcBinary();
  // Use `/tmp` rather than macOS `/var/folders/...` so Unix `sun_path` stays well below 103 bytes.
  const root = mkdtempSync("/tmp/sigo-wb94-");
  const host = createIsolatedCoreHandle(hc, join(root, "host"));
  const remote = createIsolatedCoreHandle(hc, join(root, "remote"));

  const agentControlPath = join(root, "agents.mode");
  const neighborControlPath = join(root, "neighbor.mode");
  const neighborCounterPath = join(root, "neighbor-count.json");
  const agentCounterPaths = Array.from(
    { length: DEFAULT_WORKBENCH_94_SCALE.backgroundAgentCount },
    (_, i) => join(root, `agent-count-${i + 1}.txt`),
  );

  const setWorkloadMode = (mode: Workbench94WorkloadId | "stop"): void => {
    if (mode === "stop") {
      writeFileSync(agentControlPath, "stop", "utf8");
      writeFileSync(neighborControlPath, "stop", "utf8");
    } else if (mode === "neighbor-10hz") {
      writeFileSync(agentControlPath, "idle", "utf8");
      writeFileSync(neighborControlPath, "10hz", "utf8");
    } else if (mode === "agent-title-churn") {
      writeFileSync(agentControlPath, "churn", "utf8");
      writeFileSync(neighborControlPath, "idle", "utf8");
    } else if (mode === "neighbor-cjk-flood") {
      writeFileSync(agentControlPath, "idle", "utf8");
      writeFileSync(neighborControlPath, "cjk-flood", "utf8");
    } else {
      writeFileSync(agentControlPath, "idle", "utf8");
      writeFileSync(neighborControlPath, "idle", "utf8");
    }
  };

  setWorkloadMode("idle");

  let hostCorePid: number | undefined;
  let remoteCorePid: number | undefined;

  const stopCoresAndRemoveRoot = async () => {
    const errors: unknown[] = [];
    try {
      setWorkloadMode("stop");
    } catch {
      // Ignore if root was already removed.
    }
    if (hostCorePid !== undefined) {
      try {
        execHc(host, ["server", "stop"]);
      } catch {
        // Ignore if host core already stopped.
      }
      try {
        await waitForPidExit(hostCorePid, "isolated host herdr-core");
      } catch (error) {
        errors.push(error);
      }
    }
    if (remoteCorePid !== undefined) {
      try {
        execHc(remote, ["server", "stop"]);
      } catch {
        // Ignore if remote core already stopped.
      }
      try {
        await waitForPidExit(remoteCorePid, "isolated remote herdr-core");
      } catch (error) {
        errors.push(error);
      }
    }
    try {
      rmSync(root, { recursive: true, force: true });
    } catch (error) {
      errors.push(error);
    }
    if (errors.length > 0) throw errors[0];
  };

  try {
    const cjkPayloadPath = join(root, "sgr-cjk-payload.txt");
    await writeSgrCjkPayload(cjkPayloadPath, SGR_CJK_SEED_BYTES);

    const neighborScriptPath = join(root, "neighbor-workload.py");
    writeFileSync(
      neighborScriptPath,
      buildNeighborWorkloadScript({
        controlPath: neighborControlPath,
        counterPath: neighborCounterPath,
        cjkPayloadPath,
      }),
      "utf8",
    );

    const agentScriptPaths = agentCounterPaths.map((counterPath, index) => {
      const scriptPath = join(root, `agent-spinner-${index + 1}.py`);
      writeFileSync(
        scriptPath,
        buildAgentSpinnerScript({
          controlPath: agentControlPath,
          counterPath,
          agentIndex: index + 1,
        }),
        "utf8",
      );
      return scriptPath;
    });

    execHc(remote, ["server", "start"]);
    remoteCorePid = readCorePid(remote);

    execHc(host, ["server", "start"]);
    hostCorePid = readCorePid(host);

    const viaScript = join(root, "via.sh");
    writeFileSync(
      viaScript,
      [
        "#!/bin/sh",
        `export HOME=${JSON.stringify(remote.root)}`,
        `export PATH=${JSON.stringify(remote.env.PATH ?? "")}`,
        `export XDG_RUNTIME_DIR=${JSON.stringify(remote.root)}`,
        `export XDG_CONFIG_HOME=${JSON.stringify(remote.root)}`,
        `export XDG_STATE_HOME=${JSON.stringify(remote.root)}`,
        `export XDG_DATA_HOME=${JSON.stringify(remote.root)}`,
        `export XDG_CACHE_HOME=${JSON.stringify(remote.root)}`,
        `export HC_SOCKET=${JSON.stringify(remote.socketPath)}`,
        'exec /bin/sh -c "$1"',
        "",
      ].join("\n"),
      "utf8",
    );
    chmodSync(viaScript, 0o700);

    const remoteMachineName = DEFAULT_WORKBENCH_94_SCALE.remoteMachineName;
    const addedRaw = execHc(host, [
      "machine",
      "add",
      "--temp",
      "--via",
      viaScript,
      "--name",
      remoteMachineName,
      "--json",
    ]);
    const addedParsed = machineAddSchema.safeParse(JSON.parse(addedRaw) as unknown);
    if (!addedParsed.success || addedParsed.data.name !== remoteMachineName) {
      throw new Error(`Unexpected hc machine add output: ${addedRaw}`);
    }

    // 1. Foreground interactive echo shell (clean zsh -f without user rc files).
    const echoTerminal = await spawnTerminalRpc(host.socketPath, {
      cwd: host.root,
      name: "echo",
      argv: [
        "/usr/bin/env",
        "-i",
        `HOME=${host.root}`,
        "PATH=/usr/bin:/bin:/usr/sbin:/sbin",
        "TERM=xterm-256color",
        "PS1=wb94% ",
        "/bin/zsh",
        "-f",
      ],
    });

    // 2. Foreground neighbor workload terminal.
    const neighborTerminal = await spawnTerminalRpc(host.socketPath, {
      cwd: host.root,
      name: "neighbor",
      argv: ["python3", "-u", neighborScriptPath],
    });

    // 3. 5 background `In progress` agent terminals (omit `name` so OSC 0 titles are not masked in Inbox).
    const agentTerminals = await Promise.all(
      agentScriptPaths.map((scriptPath) =>
        spawnTerminalRpc(host.socketPath, {
          cwd: host.root,
          argv: ["python3", "-u", scriptPath],
        }),
      ),
    );

    // 4. 83 background live local terminals (lightweight `exec sleep` after initial ANSI output).
    const bgLiveIndices = Array.from({ length: 83 }, (_, i) => i + 1);
    const backgroundLiveTerminals = await mapInBatches(bgLiveIndices, 16, (idx) =>
      spawnTerminalRpc(host.socketPath, {
        cwd: host.root,
        name: `bg-shell-${idx}`,
        argv: [
          "/bin/sh",
          "-c",
          'printf "\\033[38;2;140;180;230m[bg-%s]\\033[0m workspace session ready\\n" "$1"; exec /bin/sleep 7200',
          "bg",
          String(idx),
        ],
      }),
    );

    // 5. 60 finished local terminals.
    const finishedIndices = Array.from(
      { length: DEFAULT_WORKBENCH_94_SCALE.localFinishedTerminals },
      (_, i) => i + 1,
    );
    const finishedTerminals = await mapInBatches(finishedIndices, 16, (idx) =>
      spawnTerminalRpc(host.socketPath, {
        cwd: host.root,
        name: `done-task-${idx}`,
        argv: [
          "/bin/sh",
          "-c",
          'printf "[task-%s] completed with exit code 0\\n" "$1"',
          "done",
          String(idx),
        ],
      }),
    );

    // 6. 4 live terminals on loopback Machine target `bench-remote`.
    const remoteIndices = Array.from(
      { length: DEFAULT_WORKBENCH_94_SCALE.remoteMountedPanes },
      (_, i) => i + 1,
    );
    const remoteTerminals = await Promise.all(
      remoteIndices.map((idx) =>
        spawnTerminalRpc(host.socketPath, {
          cwd: remote.root,
          name: `remote-service-${idx}`,
          on: remoteMachineName,
          argv: [
            "/bin/sh",
            "-c",
            'printf "\\033[38;2;180;220;160m[remote-%s]\\033[0m connected\\n" "$1"; exec /bin/sleep 7200',
            "remote",
            String(idx),
          ],
        }),
      ),
    );

    // Wait for agent & neighbor scripts to write initial ready counters and all 60 finished terminals to exit.
    await waitForCondition(
      () =>
        existsSync(neighborCounterPath) &&
        agentCounterPaths.every((counterPath) => existsSync(counterPath)),
      "agent and neighbor workload PTY scripts to initialize",
    );

    const finishedSet = new Set(finishedTerminals);
    await waitForCondition(async () => {
      const listRaw = await coreJsonRpc(host.socketPath, "terminal.list", { all: true });
      const listParsed = terminalListResultSchema.safeParse(listRaw);
      if (!listParsed.success) return false;
      const doneCount = listParsed.data.terminals.filter(
        (t) => finishedSet.has(t.address) && t.state === "finished",
      ).length;
      return doneCount === finishedTerminals.length;
    }, "all 60 finished local terminals to reach state=finished");

    const topology = buildWorkbench94Topology({
      echoTerminal,
      neighborTerminal,
      agentTerminals,
      backgroundLiveTerminals,
      finishedTerminals,
      remoteMachineName,
      remoteTerminals,
    });

    await seedLayoutSnapshot(host.socketPath, topology.localLayout.spaces);
    await seedLayoutSnapshot(host.socketPath, topology.remoteLayout.spaces, remoteMachineName);

    return {
      root,
      host,
      remote,
      hostCorePid,
      remoteCorePid,
      topology,
      setWorkloadMode,
      readWorkloadCounters(): WorkloadCounterSnapshot {
        const neighbor = readNeighborCounterFile(neighborCounterPath);
        const totalAgentTitleEvents = agentCounterPaths.reduce(
          (sum, path) => sum + readAgentCounterFile(path),
          0,
        );
        return { neighbor, totalAgentTitleEvents };
      },
      readTerminalScreen(address: string): string {
        return execHc(host, ["read", address]);
      },
      async addBackgroundPanes(count: number): Promise<string[]> {
        const indices = Array.from({ length: count }, (_, i) => i + 1);
        const addresses = await mapInBatches(indices, 16, (idx) =>
          spawnTerminalRpc(host.socketPath, {
            cwd: host.root,
            name: `marginal-shell-${idx}`,
            argv: [
              "/bin/sh",
              "-c",
              'printf "\\033[38;2;140;180;230m[marginal-%s]\\033[0m workspace session ready\\n" "$1"; exec /bin/sleep 7200',
              "marginal",
              String(idx),
            ],
          }),
        );
        const tabs: LayoutTabSeed[] = [];
        for (let t = 0; t * 2 < addresses.length; t += 1) {
          const pair = addresses.slice(t * 2, t * 2 + 2);
          tabs.push({
            id: `marginal-tab-${t + 1}`,
            name: `Marginal ${t + 1}`,
            root: {
              id: `marginal-row-${t + 1}`,
              type: "row",
              children: pair.map((terminal, p) => ({
                id: `marginal-${t + 1}-${p + 1}`,
                type: "block",
                content: { terminal },
              })),
            },
          });
        }
        await seedLayoutSnapshot(host.socketPath, [
          ...topology.localLayout.spaces,
          { id: "marginal", name: "Marginal", folder: "", tabs },
        ]);
        return addresses;
      },
      dispose: stopCoresAndRemoveRoot,
    };
  } catch (error) {
    await stopCoresAndRemoveRoot().catch(() => {
      // Preserve original setup error after best-effort teardown.
    });
    throw error;
  }
}
