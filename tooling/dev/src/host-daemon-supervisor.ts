import { execFileSync, spawn, type ChildProcess } from "node:child_process";
import { existsSync, readdirSync, watch, type FSWatcher } from "node:fs";
import { join, relative } from "node:path";

import { z } from "zod";

import { hostDaemonChildEnvironment } from "./dev-environment.ts";
import { type HostDaemonConfig, type HostDaemonReport } from "./host-daemon-protocol.ts";
import { repositoryRoot } from "./workspace-sources.ts";

// Host daemon for the dev entrypoint: runs the Rust `sigo daemon run --json` binary and rebuilds/restarts
// when Rust daemon sources or Protobuf definitions change, reusing the first port so page cookies and the
// Vite proxy stay valid and the frontend reconnects to the original terminal.

const RESTART_DEBOUNCE_MS = 250;
const STOP_TIMEOUT_MS = 5_000;

export type HostDaemonReady = Extract<HostDaemonReport, { kind: "ready" }>;

const daemonReadySchema = z.object({
  type: z.literal("daemon_ready"),
  origin: z.url(),
  workbenchUrl: z.url(),
});

const daemonErrorSchema = z.object({
  type: z.literal("error"),
  error: z.object({ message: z.string() }),
});

/** Source directories whose edits affect the Rust Host daemon. */
function watchedDirectories(root: string): string[] {
  const directories: string[] = [];
  const cratesDir = join(root, "crates");
  if (existsSync(cratesDir)) {
    for (const name of readdirSync(cratesDir)) {
      const source = join(cratesDir, name, "src");
      if (existsSync(source)) directories.push(source);
    }
  }
  const protoDir = join(root, "proto");
  if (existsSync(protoDir)) directories.push(protoDir);
  return directories;
}

function isRustOrProtoSource(file: string): boolean {
  return /\.(?:rs|proto)$/.test(file);
}

function resolveRustBinary(root: string, forceBuild = false): string {
  const explicit = process.env.SIGO_HOST_DAEMON_BIN;
  if (explicit && existsSync(explicit) && !forceBuild) return explicit;
  const debugBin = join(root, "target/debug/sigo");
  const releaseBin = join(root, "target/release/sigo");
  if (!forceBuild) {
    if (existsSync(debugBin)) return debugBin;
    if (existsSync(releaseBin)) return releaseBin;
  }
  execFileSync("cargo", ["build", "-p", "sigo"], { cwd: root, stdio: "inherit" });
  return debugBin;
}

export interface DevHostDaemonOptions {
  /** Computer name shown in "My computers" (`--agent` names it after the worktree); hostname when omitted. */
  computerName?: string | undefined;
}

export class DevHostDaemon {
  readonly #config: HostDaemonConfig;
  readonly #options: DevHostDaemonOptions;
  #child: ChildProcess | undefined;
  #watchers: FSWatcher[] = [];
  #timer: NodeJS.Timeout | undefined;
  #stopped = false;
  #restarting: Promise<void> | undefined;

  constructor(config: HostDaemonConfig, options: DevHostDaemonOptions = {}) {
    this.#config = { ...config };
    this.#options = options;
  }

  /** Initial start; begins watching Rust/Proto source files once ready. */
  async start(): Promise<HostDaemonReady> {
    const ready = await this.#spawn(false);
    this.#config.port = ready.port;
    for (const directory of watchedDirectories(repositoryRoot))
      this.#watchers.push(
        watch(directory, { recursive: true }, (_event, file) => {
          if (file && isRustOrProtoSource(file)) this.#schedule(join(directory, file));
        }),
      );
    return ready;
  }

  #schedule(file: string) {
    if (this.#stopped) return;
    clearTimeout(this.#timer);
    this.#timer = setTimeout(() => {
      console.log(`[dev] ${relative(repositoryRoot, file)} changed; rebuilding Host daemon…`);
      void this.restart();
    }, RESTART_DEBOUNCE_MS);
  }

  /** Rebuild and restart the Rust daemon with the same config. */
  restart(): Promise<void> {
    this.#restarting ??= (async () => {
      await this.#kill();
      if (this.#stopped) return;
      try {
        await this.#spawn(true);
        console.log("[dev] Host daemon restarted; the page will reconnect automatically.");
      } catch (error: unknown) {
        console.error(
          `[dev] Host daemon failed to start: ${String(error)}. It will retry after the next save.`,
        );
      }
    })().finally(() => {
      this.#restarting = undefined;
    });
    return this.#restarting;
  }

  #spawn(forceBuild: boolean): Promise<HostDaemonReady> {
    const binary = resolveRustBinary(repositoryRoot, forceBuild);
    const childEnv = {
      ...hostDaemonChildEnvironment(process.env, this.#options.computerName),
      SIGO_STATE_DIR: this.#config.stateDirectory,
      HC_SOCKET: this.#config.coreSocket,
      SIGO_PORT: String(this.#config.port),
      ...(this.#config.webAssets && { SIGO_WEB_ASSETS: this.#config.webAssets }),
      ...(this.#config.pageOrigins?.length && {
        SIGO_PAGE_ORIGINS: this.#config.pageOrigins.join(","),
      }),
    };
    const child = spawn(binary, ["daemon", "run", "--json"], {
      env: childEnv,
      stdio: ["ignore", "pipe", "inherit"],
    });
    this.#child = child;
    return new Promise((resolve, reject) => {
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
            const originUrl = new URL(ready.data.origin);
            resolve({
              kind: "ready",
              port: Number(originUrl.port),
              localWorkbenchUrl: ready.data.workbenchUrl,
            });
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
