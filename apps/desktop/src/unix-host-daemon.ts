import { spawn, type ChildProcess } from "node:child_process";
import { setTimeout as delay } from "node:timers/promises";

import type { HostDaemonState } from "@sigo/environment/contract";

import { holderFromHello, servingHello } from "./daemon-connection-state.ts";
import type { DesktopUnixDaemonConnection } from "./unix-daemon-connection.ts";

export interface UnixHostDaemonSpawnOptions {
  /** Path to the Rust `sigo` binary to run as a Desktop-owned foreground Host daemon if none is serving. */
  readonly executable: string;
  readonly stateDirectory: string;
  readonly env?: Readonly<Record<string, string | undefined>>;
  readonly restartDelayMs?: number;
  /** Optional process launcher override (defaults to `sigo daemon run` without stdio). */
  readonly spawnChild?: (executable: string, env: NodeJS.ProcessEnv) => ChildProcess;
}

export interface UnixHostDaemonOptions {
  readonly connection: DesktopUnixDaemonConnection;
  readonly onChange: () => void;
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
/** A child that ran longer than this starts the restart backoff over. */
const STABLE_RUN_MS = 10_000;
/** A Host daemon that ended cleanly may be handing over to its replacement; wait this long before spawning. */
const HANDOVER_MS = 2_000;

function statesEqual(a: HostDaemonState, b: HostDaemonState): boolean {
  if (a.state !== b.state) return false;
  if (a.state === "external" && b.state === "external") {
    return a.holder.pid === b.holder.pid && a.holder.startedAt === b.holder.startedAt;
  }
  return true;
}

function spawnForeground(executable: string, env: NodeJS.ProcessEnv): ChildProcess {
  return spawn(executable, ["daemon", "run"], { env, stdio: "ignore" });
}

function running(child: ChildProcess): boolean {
  return child.exitCode === null && child.signalCode === null;
}

/**
 * Desktop Host daemon lifecycle controller for builds without an OS-managed service (ADR-0072, ADR-0083).
 *
 * Follows the single Unix socket connection: every state comes from a connection event. When `spawnDaemon` is
 * configured and an attempt finds no Host daemon, it runs one Rust `sigo daemon run` child, and `stop` ends only
 * that child or the replacement it handed over to (never an externally started or OS-managed daemon).
 */
export class UnixHostDaemon {
  readonly #connection: DesktopUnixDaemonConnection;
  readonly #onChange: () => void;
  readonly #spawn: UnixHostDaemonSpawnOptions | undefined;
  readonly #stopListening: readonly (() => void)[];
  #state: HostDaemonState = { state: "stopped" };
  #launched = false;
  #child: ChildProcess | undefined;
  #childPid: number | undefined;
  /** The child ended cleanly, so the next Desktop-hosted daemon is the replacement it started. */
  #handingOver = false;
  /** Replacement process of a Desktop-owned child after a planned restart. */
  #replacementPid: number | undefined;
  /** The child crashed: show the restart at once instead of waiting for the grace period. */
  #crashed = false;
  #consecutiveExits = 0;
  #spawnAfter = 0;

  constructor({ connection, onChange, spawnDaemon }: UnixHostDaemonOptions) {
    this.#connection = connection;
    this.#onChange = onChange;
    this.#spawn = spawnDaemon;
    this.#stopListening = [
      connection.onStateChange(({ status }, previous) => {
        if (!this.#launched) return;
        if (status === "connected") this.#adopt();
        if (previous.status === "connected" && !this.#child && !this.#crashed)
          this.#spawnAfter = Math.max(this.#spawnAfter, Date.now() + HANDOVER_MS);
        this.#follow();
      }),
      connection.onUnreachable((reason) => {
        if (reason === "not_running" || reason === "refused") this.#spawnIfAbsent();
      }),
    ];
  }

  get state(): HostDaemonState {
    return this.#state;
  }

  get serving(): boolean {
    return this.#connection.serving;
  }

  /** Whether Desktop itself spawned and owns the running Rust daemon process. */
  get ownsChild(): boolean {
    return this.#child !== undefined || this.#replacementPid !== undefined;
  }

  whenServing(signal: AbortSignal): Promise<void> {
    return this.#connection.whenServing(signal);
  }

  /** Connect and, when configured, host a daemon. Also resumes after `stop`. */
  launch(): void {
    if (this.#launched) return;
    this.#launched = true;
    this.#spawnAfter = 0;
    this.#consecutiveExits = 0;
    this.#connection.start();
    this.#follow();
  }

  /** The person asked to go online: start over without the remaining backoff. */
  retry(): void {
    if (!this.#launched) return this.launch();
    this.#spawnAfter = 0;
    this.#consecutiveExits = 0;
    this.#connection.restart();
    this.#follow();
  }

  /** Stop only a Desktop-owned foreground Rust daemon; never touch external/CLI/OS daemons. */
  async stop(): Promise<void> {
    const child = this.#child;
    const replacement = this.#replacementPid;
    this.#launched = false;
    this.#child = undefined;
    this.#childPid = undefined;
    this.#replacementPid = undefined;
    this.#handingOver = false;
    this.#crashed = false;
    if (child && running(child)) {
      const exited = new Promise<void>((resolve) => {
        child.once("exit", () => resolve());
      });
      child.kill("SIGTERM");
      await Promise.race([exited, delay(CHILD_STOP_TIMEOUT_MS)]);
      if (running(child)) {
        child.kill("SIGKILL");
        await Promise.race([exited, delay(1_000)]);
      }
    } else if (replacement !== undefined && this.#connection.state.status === "connected") {
      await this.#stopReplacement(replacement);
    }
    this.#connection.pause();
    this.#setState({ state: "stopped" });
  }

  detach(): void {
    this.#launched = false;
    for (const stop of this.#stopListening) stop();
    this.#connection.close();
    this.#setState({ state: "stopped" });
  }

  /** The replacement is not a child process, so the end of its connection tells when it has stopped. */
  async #stopReplacement(pid: number): Promise<void> {
    let stopListening: (() => void) | undefined;
    const ended = new Promise<void>((resolve) => {
      stopListening = this.#connection.onStateChange(() => resolve());
    });
    try {
      process.kill(pid, "SIGTERM");
      await Promise.race([ended, delay(CHILD_STOP_TIMEOUT_MS)]);
    } catch (error: unknown) {
      console.error("Could not stop the replacement Host daemon.", error);
    } finally {
      stopListening?.();
    }
  }

  #holder() {
    return holderFromHello(servingHello(this.#connection.state));
  }

  #adopt(): void {
    const holder = this.#holder();
    this.#crashed = false;
    const replaced = this.#handingOver || this.#replacementPid !== undefined;
    this.#replacementPid = replaced && holder?.host === "desktop" ? holder.pid : undefined;
    this.#handingOver = false;
  }

  #follow(): void {
    if (!this.#launched) return;
    const { status } = this.#connection.state;
    if (status === "incompatible") return this.#setState({ state: "stopped" });
    if (!this.#connection.serving || this.#crashed) return this.#setState({ state: "restarting" });
    const holder = this.#holder();
    if (this.#spawn && holder?.host === "cli" && holder.pid !== this.#childPid)
      this.#setState({ state: "external", holder });
    else this.#setState({ state: "running" });
  }

  #spawnIfAbsent(): void {
    const config = this.#spawn;
    if (!config || !this.#launched || this.#child || Date.now() < this.#spawnAfter) return;
    this.#replacementPid = undefined;
    this.#handingOver = false;
    const child = (config.spawnChild ?? spawnForeground)(config.executable, {
      ...process.env,
      ...config.env,
      SIGO_STATE_DIR: config.stateDirectory,
      SIGO_DAEMON_HOST: "desktop",
      SIGO_PORT: process.env.SIGO_PORT || "0",
    });
    this.#child = child;
    this.#childPid = child.pid;
    const startedAt = Date.now();
    const onEnd = () => {
      if (this.#child === child) this.#childEnded(child, startedAt, config);
    };
    child.once("exit", onEnd);
    child.once("error", onEnd);
  }

  #childEnded(child: ChildProcess, startedAt: number, config: UnixHostDaemonSpawnOptions): void {
    const holder = this.#holder();
    // A child that lost the single-instance lock ends while another Host daemon stays in service.
    const served = !holder || holder.pid === this.#childPid;
    this.#child = undefined;
    this.#childPid = undefined;
    if (child.exitCode === 0) {
      this.#handingOver = true;
      this.#spawnAfter = Date.now() + HANDOVER_MS;
      // The replacement may have answered before this exit was reported.
      if (this.#connection.state.status === "connected") this.#adopt();
      return;
    }
    this.#crashed = served;
    this.#consecutiveExits =
      Date.now() - startedAt > STABLE_RUN_MS ? 1 : this.#consecutiveExits + 1;
    const base = config.restartDelayMs ?? DEFAULT_RESTART_DELAY_MS;
    const wait = Math.min(base * 2 ** (this.#consecutiveExits - 1), MAX_RESTART_DELAY_MS);
    this.#spawnAfter = Date.now() + wait;
    this.#follow();
  }

  #setState(next: HostDaemonState): void {
    if (statesEqual(this.#state, next)) return;
    this.#state = next;
    this.#onChange();
  }
}
