import { spawn, type ChildProcess } from "node:child_process";
import { setTimeout as delay } from "node:timers/promises";

import type { HostDaemonHolder, HostDaemonState } from "@sigo/environment/contract";

import type { DesktopUnixDaemonConnection } from "./unix-daemon-connection.ts";

export interface UnixHostDaemonSpawnOptions {
  /** Path to the Rust `sigo` binary to run as a Desktop-owned foreground Host daemon if none is serving. */
  readonly executable: string;
  readonly stateDirectory: string;
  readonly env?: Readonly<Record<string, string | undefined>>;
  readonly restartDelayMs?: number;
}

export interface UnixHostDaemonOptions {
  readonly connection: DesktopUnixDaemonConnection;
  readonly onChange: () => void;
  /**
   * Optional probe returning the currently serving daemon holder before deciding whether to spawn
   * a Desktop-owned Rust daemon (single-service guarantee).
   */
  readonly probe?: (signal: AbortSignal) => Promise<HostDaemonHolder | undefined>;
  /**
   * Optional foreground Rust daemon spawn config for unpackaged proto runs where no OS-managed or
   * CLI-started daemon is running. When set, Desktop also surfaces externally started CLI daemons
   * as `{ state: "external", holder }` and never stops them on quit.
   */
  readonly spawnDaemon?: UnixHostDaemonSpawnOptions;
}

const DEFAULT_RESTART_DELAY_MS = 1_000;
const MAX_RESTART_DELAY_MS = 10_000;
const CHILD_STOP_TIMEOUT_MS = 3_000;

function statesEqual(a: HostDaemonState, b: HostDaemonState): boolean {
  if (a.state !== b.state) return false;
  if (a.state === "external" && b.state === "external") {
    return a.holder.pid === b.holder.pid && a.holder.startedAt === b.holder.startedAt;
  }
  return true;
}

/**
 * Desktop Host daemon lifecycle controller under `VITE_SIGO_DAEMON_PROTOCOL=proto` (SIGO-831, SIGO-840).
 *
 * Connects directly to the Rust Host daemon over its local Unix domain socket instead of spawning
 * an in-process Electron utility Host daemon. Keeps `serving` true across fast daemon restarts via
 * `DesktopUnixDaemonConnection`'s silent reconnect grace window so the renderer sees no disconnect
 * notice. When `spawnDaemon` is configured and no existing daemon is serving the state directory,
 * supervises a single Rust `sigo daemon run` child process and cleanly shuts down only its own
 * spawned child (never killing an externally started or OS-managed daemon).
 */
export class UnixHostDaemon {
  readonly #connection: DesktopUnixDaemonConnection;
  readonly #onChange: () => void;
  readonly #probe: ((signal: AbortSignal) => Promise<HostDaemonHolder | undefined>) | undefined;
  readonly #spawn: UnixHostDaemonSpawnOptions | undefined;
  readonly #lifetime = new AbortController();
  readonly #unsubServing: () => void;
  readonly #unsubReconnect: () => void;
  #state: HostDaemonState = { state: "stopped" };
  #child: ChildProcess | undefined;
  #childPid: number | undefined;
  #supervising = false;

  constructor({ connection, onChange, probe, spawnDaemon }: UnixHostDaemonOptions) {
    this.#connection = connection;
    this.#onChange = onChange;
    this.#probe = probe;
    this.#spawn = spawnDaemon;
    this.#unsubServing = connection.onServingChange((serving) => {
      if (!serving) {
        this.#setState({ state: "restarting" });
        return;
      }
      if (this.#spawn) {
        void this.#syncServingState();
      } else {
        this.#setState({ state: "running" });
      }
    });
    this.#unsubReconnect = connection.onReconnect(() => {
      if (this.#spawn) {
        void this.#syncServingState();
      }
    });
  }

  get state(): HostDaemonState {
    return this.#state;
  }

  get serving(): boolean {
    return this.#connection.serving;
  }

  /** Whether Desktop itself spawned and owns the running Rust daemon child process. */
  get ownsChild(): boolean {
    return this.#child !== undefined;
  }

  whenServing(signal: AbortSignal): Promise<void> {
    return this.#connection.whenServing(signal);
  }

  launch(): void {
    if (this.#lifetime.signal.aborted) return;
    if (!this.#connection.serving) {
      this.#setState({ state: "restarting" });
    }
    this.#connection.start();
    if (this.#spawn && !this.#supervising) {
      this.#supervising = true;
      void this.#superviseLoop();
    }
  }

  /** Stop only a Desktop-spawned foreground Rust daemon child; never touch external/CLI/OS daemons. */
  async stop(): Promise<void> {
    this.#lifetime.abort();
    const child = this.#child;
    this.#child = undefined;
    this.#childPid = undefined;
    if (child && child.exitCode === null && child.signalCode === null) {
      const exited = new Promise<void>((resolve) => {
        child.once("exit", () => resolve());
      });
      child.kill("SIGTERM");
      await Promise.race([exited, delay(CHILD_STOP_TIMEOUT_MS)]);
      if (child.exitCode === null && child.signalCode === null) {
        child.kill("SIGKILL");
        await Promise.race([exited, delay(1_000)]);
      }
    }
    this.#unsubServing();
    this.#unsubReconnect();
    this.#connection.close();
    this.#setState({ state: "stopped" });
  }

  detach(): void {
    this.#lifetime.abort();
    this.#unsubServing();
    this.#unsubReconnect();
    this.#connection.close();
    this.#setState({ state: "stopped" });
  }

  async #syncServingState(): Promise<void> {
    if (this.#lifetime.signal.aborted || !this.#connection.serving) return;
    try {
      const holder = await this.#connection.holder(
        AbortSignal.any([this.#lifetime.signal, AbortSignal.timeout(2_000)]),
      );
      if (this.#lifetime.signal.aborted || !this.#connection.serving) return;
      if (holder && holder.host === "cli" && holder.pid !== this.#childPid) {
        this.#setState({ state: "external", holder });
      } else {
        this.#setState({ state: "running" });
      }
    } catch {
      if (!this.#lifetime.signal.aborted && this.#connection.serving) {
        this.#setState({ state: "running" });
      }
    }
  }

  async #superviseLoop(): Promise<void> {
    const config = this.#spawn;
    if (!config) return;
    const signal = this.#lifetime.signal;
    const baseDelay = config.restartDelayMs ?? DEFAULT_RESTART_DELAY_MS;
    let consecutiveExits = 0;

    while (!signal.aborted) {
      const existing = await this.#probeExisting(signal);
      if (signal.aborted) return;
      if (existing) {
        consecutiveExits = 0;
        if (existing.host === "cli" && existing.pid !== this.#childPid) {
          this.#setState({ state: "external", holder: existing });
        }
        await delay(1_000, undefined, { signal }).catch(() => undefined);
        continue;
      }

      if (this.#child && this.#child.exitCode === null && this.#child.signalCode === null) {
        await delay(500, undefined, { signal }).catch(() => undefined);
        continue;
      }

      this.#setState({ state: "restarting" });
      const env: NodeJS.ProcessEnv = {
        ...process.env,
        ...config.env,
        SIGO_STATE_DIR: config.stateDirectory,
        SIGO_DAEMON_HOST: "desktop",
        SIGO_PORT: process.env.SIGO_PORT || "0",
      };
      const child = spawn(config.executable, ["daemon", "run"], {
        env,
        stdio: "ignore",
      });
      this.#child = child;
      this.#childPid = child.pid;
      const startedAt = Date.now();

      await new Promise<void>((resolve) => {
        const onAbort = () => resolve();
        signal.addEventListener("abort", onAbort, { once: true });
        child.once("exit", () => {
          signal.removeEventListener("abort", onAbort);
          resolve();
        });
        child.once("error", () => {
          signal.removeEventListener("abort", onAbort);
          resolve();
        });
      });

      if (this.#child === child) {
        this.#child = undefined;
        this.#childPid = undefined;
      }
      if (signal.aborted) return;

      const ranLong = Date.now() - startedAt > 10_000;
      consecutiveExits = ranLong ? 1 : consecutiveExits + 1;
      this.#setState({ state: "restarting" });
      const waitMs = Math.min(baseDelay * 2 ** (consecutiveExits - 1), MAX_RESTART_DELAY_MS);
      await delay(waitMs, undefined, { signal }).catch(() => undefined);
    }
  }

  async #probeExisting(signal: AbortSignal): Promise<HostDaemonHolder | undefined> {
    const probeSignal = AbortSignal.any([signal, AbortSignal.timeout(1_500)]);
    try {
      if (this.#probe) return await this.#probe(probeSignal);
      return await this.#connection.holder(probeSignal);
    } catch {
      return undefined;
    }
  }

  #setState(next: HostDaemonState): void {
    if (statesEqual(this.#state, next)) return;
    this.#state = next;
    this.#onChange();
  }
}
