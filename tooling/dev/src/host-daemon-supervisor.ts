import { execFile, execFileSync, spawn, type ChildProcess } from "node:child_process";
import { existsSync, readdirSync, watch, type FSWatcher } from "node:fs";
import { basename, join, relative } from "node:path";
import { promisify } from "node:util";

import { z } from "zod";

import { hostDaemonChildEnvironment } from "./dev-environment.ts";
import { type HostDaemonConfig, type HostDaemonReport } from "./host-daemon-protocol.ts";
import { readMigrationDrift, type MigrationDrift } from "./migration-drift.ts";
import { repositoryRoot } from "./workspace-sources.ts";

// Host daemon for the dev entrypoint: runs the Rust `sigo daemon run --json` binary and rebuilds/restarts
// when Rust daemon sources or Protobuf definitions change, reusing the first port so page cookies and the
// Vite proxy stay valid and the frontend reconnects to the original terminal.

const RESTART_DEBOUNCE_MS = 250;
const STOP_TIMEOUT_MS = 5_000;
const CARGO_BIN_NAME = process.platform === "win32" ? "sigo.exe" : "sigo";

export type HostDaemonReady = Extract<HostDaemonReport, { kind: "ready" }>;

const runFile = promisify(execFile);

const binaryVersionJsonSchema = z.looseObject({
  version: z.string().trim().min(1).optional(),
});

/** Parse `sigo version` human or `--json` output into a printable version string. */
export function parseBinaryVersion(stdout: string): string | undefined {
  const trimmed = stdout.trim();
  if (!trimmed) return undefined;
  if (trimmed.startsWith("{")) {
    try {
      const parsed: unknown = JSON.parse(trimmed);
      const result = binaryVersionJsonSchema.safeParse(parsed);
      if (result.success && result.data.version !== undefined) return result.data.version;
    } catch {
      // Not JSON despite a leading brace; fall back to the first line.
    }
  }
  const line = trimmed
    .split(/\r?\n/)
    .map((entry) => entry.trim())
    .find(Boolean);
  return line && line.length <= 128 ? line : undefined;
}

/** Query the exact executable's version for diagnostics; never blocks daemon startup on failure. */
export async function readBinaryVersion(binary: string, env: NodeJS.ProcessEnv): Promise<string> {
  try {
    const { stdout } = await runFile(binary, ["version"], { env, timeout: 5_000 });
    return parseBinaryVersion(stdout) ?? "unknown";
  } catch {
    // Diagnostics still identify PID and socket when the version command is unavailable.
    return "unknown";
  }
}

const daemonReadySchema = z.object({
  type: z.literal("daemon_ready"),
  socket: z.string(),
});

const daemonErrorSchema = z.object({
  type: z.literal("error"),
  error: z.object({ message: z.string() }),
});

/** Ensure `@sigo/daemon-protocol` generated TypeScript schemas match current `proto/` definitions. */
export function ensureProtoGenerated(
  root: string = repositoryRoot,
  runCommand: typeof execFileSync = execFileSync,
): void {
  runCommand("pnpm", ["exec", "turbo", "run", "//#proto:gen", "--output-logs=errors-only"], {
    cwd: root,
    stdio: "inherit",
  });
}

/** Directories whose changes require rebuilding the Rust Host daemon (and regenerating TS proto schemas when under `proto/`). */
export function watchedDirectories(root: string): string[] {
  const directories: string[] = [];
  const cratesDir = join(root, "crates");
  if (existsSync(cratesDir)) {
    for (const entry of readdirSync(cratesDir, { withFileTypes: true })) {
      if (entry.isDirectory() && !entry.name.startsWith(".")) {
        directories.push(join(cratesDir, entry.name));
      }
    }
  }
  const protoDir = join(root, "proto");
  if (existsSync(protoDir)) directories.push(protoDir);
  return directories;
}

export function isHostDaemonSource(file: string): boolean {
  const name = basename(file.replaceAll("\\", "/"));
  return (
    file.endsWith(".rs") ||
    file.endsWith(".proto") ||
    name === "Cargo.toml" ||
    name === "domain_codes.json"
  );
}

export function isProtoDefinitionSource(file: string): boolean {
  return file.endsWith(".proto") || basename(file.replaceAll("\\", "/")) === "domain_codes.json";
}

export interface ResolveRustBinaryOptions {
  readonly env?: NodeJS.ProcessEnv | undefined;
  readonly rebuild?: boolean | undefined;
  readonly checkExists?: ((path: string) => boolean) | undefined;
  readonly runCommand?: typeof execFileSync | undefined;
}

/**
 * Resolve the Host daemon executable for dev mode.
 *
 * When `SIGO_HOST_DAEMON_BIN` is explicitly set (e.g. E2E harnesses that precompile a release binary),
 * validate that it exists and reuse it on initial startup. Otherwise always invoke `cargo build --quiet -p sigo`
 * so Cargo's own fingerprint check catches changes from `git pull`, branch switches, `.proto`, `build.rs`, or Rust sources.
 */
export function resolveRustBinary(root: string, options: ResolveRustBinaryOptions = {}): string {
  const env = options.env ?? process.env;
  const rebuild = options.rebuild ?? false;
  const checkExists = options.checkExists ?? existsSync;
  const runCommand = options.runCommand ?? execFileSync;

  const explicit = env["SIGO_HOST_DAEMON_BIN"]?.trim();
  if (explicit && !rebuild) {
    if (!checkExists(explicit)) {
      throw new Error(`SIGO_HOST_DAEMON_BIN does not exist: ${explicit}`);
    }
    return explicit;
  }

  runCommand("cargo", ["build", "--quiet", "-p", "sigo"], { cwd: root, stdio: "inherit" });
  return join(root, "target", "debug", CARGO_BIN_NAME);
}

export interface DevHostDaemonOptions {
  /** Called on every ready start/restart with the current PID, version, and socket for diagnostics. */
  onReady?: ((ready: HostDaemonReady) => void | Promise<void>) | undefined;
  /** Called after a start/restart when the Host daemon reports Migration drift. */
  onMigrationDrift?: ((drifts: readonly MigrationDrift[]) => void) | undefined;
}

export class DevHostDaemon {
  readonly #config: HostDaemonConfig;
  readonly #options: DevHostDaemonOptions;
  #child: ChildProcess | undefined;
  #watchers: FSWatcher[] = [];
  #timer: NodeJS.Timeout | undefined;
  #stopped = false;
  #restarting: Promise<void> | undefined;

  #pendingProtoRegen = false;

  constructor(config: HostDaemonConfig, options: DevHostDaemonOptions) {
    this.#config = { ...config };
    this.#options = options;
  }

  /** Initial start; begins watching Rust/Proto source files once ready. */
  async start(): Promise<HostDaemonReady> {
    const ready = await this.#spawn(false);
    for (const directory of watchedDirectories(repositoryRoot))
      this.#watchers.push(
        watch(directory, { recursive: true }, (_event, file) => {
          if (file && isHostDaemonSource(file)) this.#schedule(join(directory, file));
        }),
      );
    return ready;
  }

  #schedule(file: string) {
    if (this.#stopped) return;
    if (isProtoDefinitionSource(file)) this.#pendingProtoRegen = true;
    clearTimeout(this.#timer);
    this.#timer = setTimeout(() => {
      console.log(`[dev] ${relative(repositoryRoot, file)} changed; rebuilding Host daemon…`);
      void this.restart();
    }, RESTART_DEBOUNCE_MS);
  }

  /** Rebuild and restart the Rust daemon with the same config. */
  restart(): Promise<void> {
    this.#restarting ??= (async () => {
      const regenProto = this.#pendingProtoRegen;
      this.#pendingProtoRegen = false;
      await this.#kill();
      if (this.#stopped) return;
      try {
        if (regenProto) ensureProtoGenerated(repositoryRoot);
        await this.#spawn(true);
        console.log("[dev] Host daemon restarted; the page will reconnect automatically.");
      } catch (error: unknown) {
        if (regenProto) this.#pendingProtoRegen = true;
        console.error(
          `[dev] Host daemon failed to start: ${String(error)}. It will retry after the next save.`,
        );
      }
    })().finally(() => {
      this.#restarting = undefined;
    });
    return this.#restarting;
  }

  async #spawn(rebuild: boolean): Promise<HostDaemonReady> {
    const binary = resolveRustBinary(repositoryRoot, { rebuild });
    const childEnv = {
      ...hostDaemonChildEnvironment(process.env),
      SIGO_STATE_DIR: this.#config.stateDirectory,
      HC_SOCKET: this.#config.coreSocket,
    };
    const child = spawn(binary, ["daemon", "run", "--json"], {
      env: childEnv,
      stdio: ["ignore", "pipe", "inherit"],
    });
    this.#child = child;
    const socket = await new Promise<string>((resolve, reject) => {
      let buffer = "";
      let settled = false;
      child.stdout.setEncoding("utf8").on("data", (chunk: string) => {
        if (settled) return;
        buffer += chunk;
        const lines = buffer.split("\n");
        buffer = lines.pop() ?? "";
        for (const line of lines) {
          const trimmed = line.trim();
          if (!trimmed) continue;
          let parsedJson: unknown;
          try {
            parsedJson = JSON.parse(trimmed);
          } catch {
            continue;
          }
          const ready = daemonReadySchema.safeParse(parsedJson);
          if (ready.success) {
            settled = true;
            resolve(ready.data.socket);
            return;
          }
          const err = daemonErrorSchema.safeParse(parsedJson);
          if (err.success) {
            settled = true;
            reject(new Error(err.data.error.message));
            return;
          }
        }
      });
      child.once("error", (error) => {
        if (!settled) {
          settled = true;
          reject(error);
        }
      });
      child.once("exit", (code, signal) => {
        if (this.#child === child) this.#child = undefined;
        if (!settled) {
          settled = true;
          reject(new Error(`Host daemon child process exited (${signal ?? code})`));
        }
        if (!this.#stopped && !this.#restarting)
          console.error(
            "[dev] Host daemon exited unexpectedly; it will restart automatically on the next source change.",
          );
      });
    });
    const pid = child.pid;
    if (pid === undefined) throw new Error("Host daemon child process has no PID.");
    const version = await readBinaryVersion(binary, childEnv);
    const ready: HostDaemonReady = { kind: "ready", socket, pid, version };
    await this.#options.onReady?.(ready);
    // Not awaited: the instance is usable, and only the drifted features are not.
    void readMigrationDrift(binary, childEnv).then((drifts) => {
      if (drifts.length > 0 && !this.#stopped) this.#options.onMigrationDrift?.(drifts);
    });
    return ready;
  }

  async #kill() {
    const child = this.#child;
    if (!child || child.exitCode !== null || child.signalCode !== null) return;
    const exited = new Promise<void>((resolve) => child.once("exit", () => resolve()));
    child.kill("SIGTERM");
    const timer = setTimeout(() => child.kill("SIGKILL"), STOP_TIMEOUT_MS);
    await exited;
    clearTimeout(timer);
  }

  /** Stop watching and shut down the child process. */
  async stop(): Promise<void> {
    this.#stopped = true;
    clearTimeout(this.#timer);
    for (const watcher of this.#watchers.splice(0)) watcher.close();
    await this.#restarting;
    await this.#kill();
  }
}
