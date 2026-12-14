// Isolated herdr-core process, JSON-RPC, and terminal-spawn helpers (SIGO-458).
import { execFileSync } from "node:child_process";
import { mkdirSync } from "node:fs";
import { createConnection } from "node:net";
import { dirname, join } from "node:path";

import { z } from "zod";

import type { LayoutSpaceSeed } from "../topology.ts";

const serverStatusSchema = z.object({
  pid: z.number().int().positive().optional(),
});

const terminalRunResultSchema = z.object({
  address: z.string().min(1),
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

export function resolveHcBinary(): string {
  const hc = execFileSync("sh", ["-c", "command -v hc"], { encoding: "utf8" }).trim();
  if (!hc) {
    throw new Error("Could not locate `hc` binary on PATH.");
  }
  return hc;
}

export function createIsolatedCoreHandle(hc: string, coreRoot: string): IsolatedCoreHandle {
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

export function execHc(handle: IsolatedCoreHandle, args: readonly string[]): string {
  return execFileSync(handle.hc, [...args], {
    env: handle.env,
    cwd: handle.root,
    encoding: "utf8",
    timeout: 20_000,
    stdio: ["ignore", "pipe", "pipe"],
  });
}

export async function coreJsonRpc(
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

export async function seedLayoutSnapshot(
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

export async function spawnTerminalRpc(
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

export async function mapInBatches<T, R>(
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

export async function waitForPidExit(
  pid: number,
  label: string,
  timeoutMs = 15_000,
): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (isPidAlive(pid)) {
    if (Date.now() >= deadline) {
      throw new Error(`Timed out waiting for ${label} (PID ${pid}) to exit.`);
    }
    await new Promise((r) => setTimeout(r, 100));
  }
}

export function readCorePid(handle: IsolatedCoreHandle): number {
  const raw = execHc(handle, ["server", "status", "--json"]);
  const parsed = serverStatusSchema.safeParse(JSON.parse(raw) as unknown);
  if (!parsed.success || parsed.data.pid === undefined) {
    throw new Error(`Could not determine isolated herdr-core PID from status: ${raw}`);
  }
  return parsed.data.pid;
}

export async function waitForCondition(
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
