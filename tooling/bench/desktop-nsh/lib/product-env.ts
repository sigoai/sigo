// Isolated product-path runtime manager: real isolated `herdr-core` + Rust `sigo` Host daemon
// (`daemon.sock`) + packaged production NSH `Sigo.app` (release or automation mode).
import { execFileSync, spawn, type ChildProcess } from "node:child_process";
import { randomBytes } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";

import { NativeDesktopClient } from "../../../tests/desktop-native-fixture.ts";
import {
  createIsolatedCoreHandle,
  execHc,
  readCorePid,
  resolveHcBinary,
  seedLayoutSnapshot,
  spawnTerminalRpc,
  waitForCondition,
  waitForPidExit,
  type IsolatedCoreHandle,
} from "./shared/core.ts";
import type { LayoutSpaceSeed } from "./shared/topology.ts";

export { buildGridSpaceSeed } from "./pane-poller.ts";

export const REPO_ROOT = resolve(import.meta.dirname, "../../../..");
export const BENCH_ROOT = resolve(import.meta.dirname, "..");

export type AppBuildMode = "release" | "automation";

/** Resolve the packaged NSH Sigo.app bundle path (respecting explicit override or build mode). */
export function resolvePackagedAppPath(mode: AppBuildMode, explicitApp?: string): string {
  if (explicitApp) {
    const resolved = resolve(explicitApp);
    return resolved.endsWith("/Contents/MacOS/Sigo") ? resolve(resolved, "../../..") : resolved;
  }
  return join(REPO_ROOT, "apps/desktop/.nsh/out", mode, "Sigo.app");
}

/** Resolve the Mach-O executable inside a packaged Sigo.app bundle. */
export function resolveAppExecutable(appBundlePath: string): string {
  return appBundlePath.endsWith("/Contents/MacOS/Sigo")
    ? appBundlePath
    : join(appBundlePath, "Contents/MacOS/Sigo");
}

/** Locate the release `sigo` Rust Host daemon binary in this worktree, common git dir, or PATH. */
export function resolveSigoDaemonBinary(explicitBin?: string): string {
  const configured = explicitBin ?? process.env.SIGO_BIN?.trim();
  if (configured && existsSync(configured)) return resolve(configured);
  const candidates = [join(REPO_ROOT, "target/release/sigo"), join(REPO_ROOT, "target/debug/sigo")];
  try {
    const common = execFileSync(
      "git",
      ["rev-parse", "--path-format=absolute", "--git-common-dir"],
      {
        cwd: REPO_ROOT,
        encoding: "utf8",
      },
    ).trim();
    const mainRepo = resolve(common, "..");
    candidates.push(join(mainRepo, "target/release/sigo"), join(mainRepo, "target/debug/sigo"));
  } catch {
    // Ignore git lookup failure outside a worktree.
  }
  for (const candidate of candidates) {
    if (existsSync(candidate)) return candidate;
  }
  const onPath = execFileSync("sh", ["-c", "command -v sigo || true"], { encoding: "utf8" }).trim();
  if (onPath) return onPath;
  throw new Error(
    "Could not locate Rust `sigo` daemon binary. Build `cargo build --release -p sigo-cli` or pass --daemon-bin.",
  );
}

/** Ensure a deterministic 50 MiB SGR+CJK text payload exists under `.scratch/desktop-nsh-bench/payloads/`. */
export function ensureCjkPayloadFile(): string {
  const payloadPath = join(REPO_ROOT, ".scratch/desktop-nsh-bench/payloads/sgr-cjk-50mb.txt");
  if (existsSync(payloadPath)) return payloadPath;
  mkdirSync(join(REPO_ROOT, ".scratch/desktop-nsh-bench/payloads"), { recursive: true });
  const line = Buffer.from(
    "\x1b[38;2;120;200;255m[SIGO-1058]\x1b[0m " +
      "\x1b[1;33m中文性能测试\x1b[0m " +
      "日本語ターミナル描画 " +
      "\x1b[32m한국어출력\x1b[0m " +
      "\x1b[38;5;208m0123456789abcdef\x1b[0m " +
      "abcdefghijklmnopqrstuvwxyz\r\n",
    "utf8",
  );
  const targetBytes = 50 * 1024 * 1024;
  const block = Buffer.concat(Array.from({ length: 4096 }, () => line));
  const chunks: Buffer[] = [];
  let written = 0;
  while (written < targetBytes) {
    chunks.push(block);
    written += block.length;
  }
  writeFileSync(payloadPath, Buffer.concat(chunks).subarray(0, targetBytes));
  return payloadPath;
}

export interface ProductPathStack {
  readonly root: string;
  readonly core: IsolatedCoreHandle;
  readonly corePid: number;
  readonly daemonPid: number;
  readonly daemonSockPath: string;
  readonly stateDir: string;
  spawnCleanShell(name: string): Promise<string>;
  spawnCommand(name: string, argv: readonly string[]): Promise<string>;
  seedLayout(spaces: readonly LayoutSpaceSeed[]): Promise<void>;
  stop(): Promise<void>;
}

/** Start an isolated `herdr-core` + Rust `sigo daemon run --json` stack on a short `/tmp` root. */
export async function startProductPathStack(options?: {
  readonly daemonBin?: string;
  readonly logDir?: string;
  readonly env?: Record<string, string | undefined>;
  readonly beforeDaemon?: (params: {
    readonly root: string;
    readonly stateDir: string;
    readonly core: IsolatedCoreHandle;
  }) => Promise<void>;
}): Promise<ProductPathStack> {
  const root = mkdtempSync("/tmp/sigo-b-");
  chmodSync(root, 0o700);
  const hcBin = resolveHcBinary();
  const sigoBin = resolveSigoDaemonBinary(options?.daemonBin);
  const core = createIsolatedCoreHandle(hcBin, root);
  const stateDir = join(root, "state");
  const daemonSockPath = join(stateDir, "daemon.sock");
  const logDir = options?.logDir ?? join(root, "logs");
  mkdirSync(logDir, { recursive: true });

  execHc(core, ["server", "start"]);
  const corePid = readCorePid(core);
  if (options?.beforeDaemon) {
    try {
      await options.beforeDaemon({ root, stateDir, core });
    } catch (error) {
      try {
        execHc(core, ["server", "stop"]);
      } catch {
        // Core may still be starting or already stopped.
      }
      rmSync(root, { recursive: true, force: true });
      throw error;
    }
  }

  let daemonStdout = "";
  let daemonStderr = "";
  const explicitEnv = Object.fromEntries(
    Object.entries(options?.env ?? {}).filter(
      (entry): entry is [string, string] => entry[1] !== undefined,
    ),
  );
  const daemonEnv: Record<string, string> = {
    ...core.env,
    SIGO_PORT: "0",
    SIGO_RELAY_ORIGIN: "https://127.0.0.1:1",
    ...explicitEnv,
  };
  if (
    explicitEnv.SIGO_SERVICE_ORIGIN !== undefined &&
    explicitEnv.SIGO_RELAY_ORIGIN === undefined
  ) {
    delete daemonEnv.SIGO_RELAY_ORIGIN;
  }
  const daemonChild = spawn(sigoBin, ["daemon", "run", "--json"], {
    cwd: root,
    env: daemonEnv,
    stdio: ["ignore", "pipe", "pipe"],
  });
  daemonChild.stdout?.on("data", (chunk: Buffer) => {
    daemonStdout += chunk.toString("utf8");
  });
  daemonChild.stderr?.on("data", (chunk: Buffer) => {
    daemonStderr += chunk.toString("utf8");
  });

  const daemonPid = daemonChild.pid;
  if (daemonPid === undefined) {
    throw new Error(`Failed to spawn isolated Host daemon: ${sigoBin}`);
  }

  try {
    await waitForCondition(
      () => existsSync(daemonSockPath) && daemonStdout.includes('"daemon_ready"'),
      `isolated Host daemon ready at ${daemonSockPath}`,
      15_000,
    );
  } catch (error: unknown) {
    daemonChild.kill("SIGKILL");
    execHc(core, ["server", "stop"]);
    rmSync(root, { recursive: true, force: true });
    throw new Error(`Isolated Host daemon failed to become ready.\nstderr:\n${daemonStderr}`, {
      cause: error,
    });
  }

  let stopped = false;
  return {
    root,
    core,
    corePid,
    daemonPid,
    daemonSockPath,
    stateDir,
    async spawnCleanShell(name: string): Promise<string> {
      return spawnTerminalRpc(core.socketPath, {
        cwd: root,
        name,
        argv: [
          "/usr/bin/env",
          "-i",
          `HOME=${root}`,
          "PATH=/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin",
          "TERM=xterm-256color",
          "COLORTERM=truecolor",
          "LANG=en_US.UTF-8",
          "PS1=%# ",
          "/bin/zsh",
          "-f",
        ],
      });
    },
    async spawnCommand(name: string, argv: readonly string[]): Promise<string> {
      return spawnTerminalRpc(core.socketPath, { cwd: root, name, argv });
    },
    async seedLayout(spaces: readonly LayoutSpaceSeed[]): Promise<void> {
      await seedLayoutSnapshot(core.socketPath, spaces);
    },
    async stop(): Promise<void> {
      if (stopped) return;
      stopped = true;
      writeFileSync(join(logDir, "daemon.stdout.log"), daemonStdout);
      writeFileSync(join(logDir, "daemon.stderr.log"), daemonStderr);
      if (daemonChild.exitCode === null && daemonChild.signalCode === null) {
        daemonChild.kill("SIGTERM");
        await waitForPidExit(daemonPid, "isolated Host daemon", 5_000).catch(() => {
          daemonChild.kill("SIGKILL");
        });
      }
      try {
        execHc(core, ["server", "stop"]);
      } catch {
        // Core may already be stopped.
      }
      await waitForPidExit(corePid, "isolated herdr-core", 5_000).catch(() => {
        try {
          process.kill(corePid, "SIGKILL");
        } catch {
          // Process already exited.
        }
      });
      rmSync(root, { recursive: true, force: true });
    },
  };
}

export interface LaunchedNshApp {
  readonly pid: number;
  readonly mode: AppBuildMode;
  readonly client: NativeDesktopClient | null;
  readonly logs: () => string;
  close(): Promise<void>;
}

/**
 * Launch packaged NSH `Sigo.app` connected to an already-started isolated `ProductPathStack`.
 */
export async function launchPackagedNshApp(params: {
  readonly stack: ProductPathStack;
  readonly appBundlePath: string;
  readonly mode: AppBuildMode;
  readonly env?: Record<string, string | undefined>;
  readonly launchTimeoutMs?: number;
  readonly waitForPanes?: boolean;
}): Promise<LaunchedNshApp> {
  const executablePath = resolveAppExecutable(params.appBundlePath);
  if (!existsSync(executablePath)) {
    throw new Error(
      `Packaged Sigo.app executable not found at ${executablePath}. Run \`pnpm --filter @sigo/desktop ${params.mode === "automation" ? "package:automation" : "package:mac"}\` first.`,
    );
  }
  const appDataDir = join(params.stack.root, `app-${Date.now()}`);
  mkdirSync(appDataDir, { recursive: true, mode: 0o700 });
  const socketPath = join(appDataDir, "automation.sock");
  const keychainFile = join(appDataDir, "keychain.json");
  const token = randomBytes(16).toString("hex");

  const env = Object.fromEntries(
    Object.entries({
      HOME: params.stack.root,
      PATH: process.env.PATH ?? "",
      XDG_RUNTIME_DIR: params.stack.root,
      XDG_CONFIG_HOME: params.stack.root,
      XDG_STATE_HOME: params.stack.root,
      XDG_DATA_HOME: params.stack.root,
      XDG_CACHE_HOME: params.stack.root,
      SIGO_STATE_DIR: params.stack.stateDir,
      HC_SOCKET: params.stack.core.socketPath,
      SIGO_MANAGE_HOST_DAEMON: "0",
      SIGO_DESKTOP_DAEMON_MODE: "external",
      SIGO_DISABLE_AUTO_UPDATE: "1",
      SIGO_RELAY_ORIGIN: "https://127.0.0.1:1",
      ...(params.mode === "automation"
        ? {
            SIGO_AUTOMATION_SOCKET: socketPath,
            SIGO_AUTOMATION_TOKEN: token,
            SIGO_TEST_KEYCHAIN_FILE: keychainFile,
            SIGO_TEST_DATA_DIR: appDataDir,
          }
        : {}),
      ...params.env,
    }).filter((entry): entry is [string, string] => entry[1] !== undefined),
  );

  let output = "";
  const child: ChildProcess = spawn(executablePath, [], {
    cwd: params.stack.root,
    env,
    stdio: ["ignore", "pipe", "pipe"],
  });
  child.stdout?.on("data", (chunk: Buffer) => {
    output += chunk.toString("utf8");
  });
  child.stderr?.on("data", (chunk: Buffer) => {
    output += chunk.toString("utf8");
  });

  const pid = child.pid;
  if (pid === undefined) {
    throw new Error(`Failed to spawn packaged Sigo.app binary: ${executablePath}`);
  }

  let client: NativeDesktopClient | null = null;
  if (params.mode === "automation") {
    client = new NativeDesktopClient(socketPath, token);
    const deadline = Date.now() + (params.launchTimeoutMs ?? 20_000);
    while (Date.now() < deadline) {
      if (child.exitCode !== null || child.signalCode !== null) {
        throw new Error(
          `Sigo.app exited early (code=${String(child.exitCode)}, signal=${String(child.signalCode)}):\n${output}`,
        );
      }
      try {
        await client.health();
        break;
      } catch {
        await new Promise((r) => setTimeout(r, 50));
      }
    }
    await client.health();
    if (params.waitForPanes !== false) {
      const paneDeadline = Date.now() + (params.launchTimeoutMs ?? 20_000);
      while (Date.now() < paneDeadline) {
        const snap = await client.snapshot().catch(() => undefined);
        if (snap && snap.connectionState === "connected" && snap.panes.length > 0) {
          break;
        }
        await new Promise((r) => setTimeout(r, 100));
      }
    }
  } else {
    await new Promise((r) => setTimeout(r, 1_500));
    if (child.exitCode !== null || child.signalCode !== null) {
      throw new Error(`Release Sigo.app exited early:\n${output}`);
    }
  }

  let closed = false;
  return {
    pid,
    mode: params.mode,
    client,
    logs: () => output,
    async close(): Promise<void> {
      if (closed) return;
      closed = true;
      if (child.exitCode === null && child.signalCode === null) {
        if (client) await client.requestQuit().catch(() => undefined);
        child.kill("SIGTERM");
        await waitForPidExit(pid, "Sigo.app", 3_000).catch(() => {
          child.kill("SIGKILL");
        });
      }
    },
  };
}
