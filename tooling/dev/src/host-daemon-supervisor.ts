import { fork, type ChildProcess } from "node:child_process";
import { existsSync, readdirSync, watch, type FSWatcher } from "node:fs";
import { join, relative } from "node:path";

import { hostDaemonChildEnvironment } from "./dev-environment.ts";
import {
  hostDaemonReportSchema,
  type HostDaemonConfig,
  type HostDaemonReport,
} from "./host-daemon-protocol.ts";
import { repositoryRoot } from "./workspace-sources.ts";

// Host daemon for the dev entrypoint: runs directly from source in a child process; restarts whenever Host daemon, contexts, or packages sources change,
// reusing the first port and local credential so page cookies and the Vite proxy stay valid and the frontend reconnects to the original terminal.

const CHILD = join(import.meta.dirname, "host-daemon-child.ts");
const HOOKS = join(import.meta.dirname, "source-hooks.ts");
const RESTART_DEBOUNCE_MS = 150;
const STOP_TIMEOUT_MS = 5_000;

export type HostDaemonReady = Extract<HostDaemonReport, { kind: "ready" }>;

/** Source directories whose edits affect Host daemon: Host daemon itself plus src/ in all contexts and packages. */
function watchedDirectories(root: string): string[] {
  const directories = [join(root, "apps/host-daemon/src")];
  for (const tier of ["contexts", "packages"])
    for (const name of readdirSync(join(root, tier))) {
      const source = join(root, tier, name, "src");
      if (existsSync(source)) directories.push(source);
    }
  return directories;
}

function isRuntimeSource(file: string): boolean {
  return /\.tsx?$/.test(file) && !/\.(test|spec)\.tsx?$/.test(file);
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

  /** Initial start; begins watching source files once ready. */
  async start(): Promise<HostDaemonReady> {
    const ready = await this.#spawn();
    this.#config.port = ready.port;
    for (const directory of watchedDirectories(repositoryRoot))
      this.#watchers.push(
        watch(directory, { recursive: true }, (_event, file) => {
          if (file && isRuntimeSource(file)) this.#schedule(join(directory, file));
        }),
      );
    return ready;
  }

  #schedule(file: string) {
    if (this.#stopped) return;
    clearTimeout(this.#timer);
    this.#timer = setTimeout(() => {
      console.log(`[dev] ${relative(repositoryRoot, file)} changed; restarting Host daemon…`);
      void this.restart();
    }, RESTART_DEBOUNCE_MS);
  }

  /** Stop the current child process and spawn a new one with the same config; logs the reason on failure and waits for the next change. */
  restart(): Promise<void> {
    this.#restarting ??= (async () => {
      await this.#kill();
      if (this.#stopped) return;
      try {
        await this.#spawn();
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

  #spawn(): Promise<HostDaemonReady> {
    const child = fork(CHILD, [], {
      execArgv: ["--import", HOOKS],
      // SIGO_TOKEN belongs to the Desktop main process in agent mode; Host daemon never sees it.
      env: hostDaemonChildEnvironment(process.env, this.#options.computerName),
      stdio: ["inherit", "inherit", "inherit", "ipc"],
    });
    this.#child = child;
    return new Promise((resolve, reject) => {
      child.once("message", (raw: unknown) => {
        const report = hostDaemonReportSchema.parse(raw);
        if (report.kind === "ready") resolve(report);
        else
          reject(
            new Error(`Host daemon is already running for this state directory: ${report.detail}`),
          );
      });
      child.once("exit", (code, signal) => {
        if (this.#child === child) this.#child = undefined;
        reject(new Error(`Host daemon child process exited (${signal ?? code})`));
        if (!this.#stopped && !this.#restarting)
          console.error(
            "[dev] Host daemon exited unexpectedly; it will restart automatically on the next source change.",
          );
      });
      child.send(this.#config);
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
