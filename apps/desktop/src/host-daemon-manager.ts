import type { HostDaemonHolder, HostDaemonState } from "@sigo/environment/contract";
import { utilityProcess, type MessagePortMain, type UtilityProcess } from "electron";

import { watchHolderExit } from "./holder-exit.ts";
import {
  hostDaemonMessageSchema,
  ELECTRON_EXEC_ENV,
  type HostMessage,
} from "./host-daemon-messages.ts";
import type { HostDaemonDiagnosticEvent } from "./process-log.ts";

/** V8 young generation cap (MiB per semi-space) for Host daemon; trades more frequent scavenges for footprint (SIGO-524 follow-up M2). */
export const V8_YOUNG_GENERATION_FLAG = "--max-semi-space-size=2";

const STOP_TIMEOUT_MS = 5_000;
const MAX_RESTART_DELAY_MS = 30_000;
/**
 * Fallback retry interval while another Host daemon is serving. Normally we watch the holder process and take over as soon as it exits;
 * this fallback only guards against PID reuse hiding the exit.
 */
const EXTERNAL_RETRY_MS = 60_000;
/** Max wait before launch to confirm an existing Host daemon is serving; on timeout treat as none and host our own (if lock fails, child reports the holder). */
const PROBE_TIMEOUT_MS = 2_000;

/**
 * Hosts Host daemon inside a utility process. Restarts with backoff on unexpected exit; stop() requests graceful shutdown first
 * (closing listeners, disconnecting Relay, closing local storage), then force-kills on timeout.
 * When the state directory is already held by another Host daemon (typically CLI sigo), enters `external`: desktop connects as a client via local credentials
 * without owning its lifecycle, watches the holder process, transitions to `restarting` to take over once it exits, and returns to `running` after acquiring the lock.
 * {@link launch} probes first (local credential + loopback) and skips spawning if one is already serving; otherwise spawns a child,
 * and if the child fails to acquire the lock it reports the holder and likewise enters `external`.
 * The host manages lifecycle only (ADR-0014): workbench windows access Host daemon over loopback as Local owner without syncing state through host messages.
 */
export class HostDaemonManager {
  readonly #entry: string;
  readonly #initialRestartDelay: number;
  readonly #appVersion: string;
  #child: UtilityProcess | undefined;
  #stopping = false;
  #restartDelay: number;
  #restartAttempt = 0;
  #hadUnexpectedExit = false;
  #restartTimer: ReturnType<typeof setTimeout> | undefined;
  /** Holder reported on this launch attempt; on child exit, determines whether to wait for that holder or backoff-restart. */
  #heldBy: HostDaemonHolder | undefined;
  /** Stop watching the holder process. */
  #unwatchHolder: (() => void) | undefined;
  #state: HostDaemonState = { state: "stopped" };
  /** Requests waiting for Host daemon availability ({@link whenServing}); released together when serving becomes true. */
  readonly #waiting = new Set<() => void>();
  readonly #onStateChange: (state: HostDaemonState) => void;
  readonly #onDiagnostic: (event: HostDaemonDiagnosticEvent) => void;
  readonly #probe: (signal: AbortSignal) => Promise<HostDaemonHolder | undefined>;

  constructor(
    entry: string,
    options: {
      appVersion?: string;
      /** Called when host state changes (main process forwards to renderer and tray). */
      onStateChange?: (state: HostDaemonState) => void;
      /** Structured redacted diagnostic callback for process exit/restart/recovery. */
      onDiagnostic?: (event: HostDaemonDiagnosticEvent) => void;
      /** Holder of the Host daemon already serving the state directory, or undefined if none (see `findServingHostDaemon`). */
      probe?: (signal: AbortSignal) => Promise<HostDaemonHolder | undefined>;
      /** Initial restart backoff delay in ms after unexpected exit (for test observability, default 1000). */
      restartDelayMs?: number;
    },
  ) {
    this.#entry = entry;
    this.#appVersion = options.appVersion ?? "0.0.0";
    this.#initialRestartDelay = options.restartDelayMs ?? 1_000;
    this.#restartDelay = this.#initialRestartDelay;
    this.#onStateChange = options.onStateChange ?? (() => undefined);
    this.#onDiagnostic = options.onDiagnostic ?? (() => undefined);
    this.#probe = options.probe ?? (() => Promise.resolve(undefined));
  }

  /** Current host state. */
  get state(): HostDaemonState {
    return this.#state;
  }

  #setState(state: HostDaemonState) {
    const current = this.#state;
    if (
      current.state === state.state &&
      (current.state !== "external" ||
        (state.state === "external" &&
          current.holder.pid === state.holder.pid &&
          current.holder.startedAt === state.holder.startedAt))
    )
      return;
    this.#state = state;
    if (this.serving) for (const release of this.#waiting) release();
    this.#onStateChange(state);
  }

  /**
   * A Host daemon is serving the state directory: either hosted here and running, or another Host daemon (CLI) serving the same directory,
   * to which the workbench connects via local credentials.
   */
  get serving(): boolean {
    return this.#state.state === "running" || this.#state.state === "external";
  }

  /** Wait until a Host daemon is serving; rejects with `signal.reason` on abort. Requests arriving during restart queue here. */
  whenServing(signal: AbortSignal): Promise<void> {
    if (this.serving) return Promise.resolve();
    return new Promise((resolve, reject) => {
      const release = () => {
        this.#waiting.delete(release);
        signal.removeEventListener("abort", abort);
        resolve();
      };
      const abort = () => {
        this.#waiting.delete(release);
        reject(signal.reason);
      };
      if (signal.aborted) return abort();
      this.#waiting.add(release);
      signal.addEventListener("abort", abort, { once: true });
    });
  }

  /**
   * Launch or re-check: if a Host daemon is already serving, connect to it (`external`) instead of racing for the lock; otherwise host it here.
   * Also used as the fallback re-check in `external` state (in case PID reuse prevents observing holder exit).
   */
  async launch(): Promise<void> {
    if (this.#stopping || this.#child) return;
    const holder = await this.#probe(AbortSignal.timeout(PROBE_TIMEOUT_MS));
    if (this.#stopping || this.#child) return;
    if (holder) this.#adopt(holder);
    else this.start();
  }

  /** Attach to an already-serving Host daemon: skip spawning and watch the holder to take over when it exits. */
  #adopt(holder: HostDaemonHolder) {
    clearTimeout(this.#restartTimer);
    this.#unwatchHolder?.();
    this.#setState({ state: "external", holder });
    this.#awaitHolderExit(holder);
  }

  start(): void {
    if (this.#stopping || this.#child) return;
    clearTimeout(this.#restartTimer);
    this.#unwatchHolder?.();
    this.#unwatchHolder = undefined;
    this.#heldBy = undefined;
    // Keep external during fallback retries until actually started or holder changes, avoiding state flicker.
    if (this.#state.state !== "external") this.#setState({ state: "restarting" });
    const child = utilityProcess.fork(this.#entry, [], {
      serviceName: "Sigo Host daemon",
      // `NODE_OPTIONS` does not reach a utility process; V8 flags must be passed here (SIGO-524 follow-up M2).
      execArgv: [V8_YOUNG_GENERATION_FLAG],
      stdio: "pipe",
      env: {
        ...process.env,
        [ELECTRON_EXEC_ENV]: process.execPath,
        SIGO_HOST_APP_VERSION: this.#appVersion,
      },
    });
    child.stdout?.pipe(process.stdout, { end: false });
    child.stderr?.pipe(process.stderr, { end: false });
    this.#child = child;
    child.on("message", (data: unknown) => {
      const message = hostDaemonMessageSchema.safeParse(data);
      if (!message.success) return;
      if (message.data === "ready") {
        const attempt = this.#restartAttempt;
        const recovered = this.#hadUnexpectedExit;
        this.#restartDelay = this.#initialRestartDelay;
        this.#restartAttempt = 0;
        this.#hadUnexpectedExit = false;
        this.#setState({ state: "running" });
        this.#onDiagnostic({ kind: "running", attempt, recovered });
      } else {
        this.#heldBy = message.data.holder;
        this.#setState({ state: "external", holder: message.data.holder });
        // oxlint-disable-next-line unicorn/require-post-message-target-origin -- UtilityProcess.postMessage is not window.postMessage and has no targetOrigin parameter.
        child.postMessage("stop");
      }
    });
    child.once("exit", (code) => {
      this.#child = undefined;
      if (this.#stopping) return;
      if (this.#heldBy) {
        this.#awaitHolderExit(this.#heldBy);
        return;
      }
      this.#restartAttempt += 1;
      this.#hadUnexpectedExit = true;
      this.#setState({ state: "restarting" });
      this.#onDiagnostic({ kind: "exited", exitCode: code, attempt: this.#restartAttempt });
      console.error(`Host daemon exited (${code}); restarting in ${this.#restartDelay} ms.`);
      this.#restartTimer = setTimeout(() => this.start(), this.#restartDelay);
      this.#restartDelay = Math.min(this.#restartDelay * 2, MAX_RESTART_DELAY_MS);
    });
  }

  // Lock is released when holder exits: switch to restarting first (so workbench reconnects terminal streams after takeover), then start immediately.
  #awaitHolderExit(holder: HostDaemonHolder) {
    this.#unwatchHolder = watchHolderExit(holder.pid, () => {
      this.#unwatchHolder = undefined;
      if (this.#stopping) return;
      this.#hadUnexpectedExit = true;
      this.#setState({ state: "restarting" });
      this.#onDiagnostic({ kind: "holder_exited" });
      this.start();
    });
    this.#restartTimer = setTimeout(() => void this.launch(), EXTERNAL_RETRY_MS);
  }

  /**
   * Hand a data channel port to the running Host daemon hosted by this host (SIGO-289); `cookie` is the window's Local owner session cookie.
   * Returns false when not hosted here (CLI Host daemon serving, restarting, or dev mode), leaving the port untouched so the caller falls back to loopback WebSocket.
   */
  openRecords(port: MessagePortMain, cookie: string): boolean {
    return this.#handPort("records", port, cookie);
  }

  /**
   * Hand a Files channel port to the running Host daemon hosted by this host (ADR-0038, SIGO-420).
   * Returns false when not hosted here so the caller falls back to loopback WebSocket.
   */
  openFiles(port: MessagePortMain, cookie: string): boolean {
    return this.#handPort("files", port, cookie);
  }

  /** Hand a Chat channel port to the running Host daemon hosted by this host (ADR-0012, SIGO-490); same fallback as Files. */
  openConversations(port: MessagePortMain, cookie: string): boolean {
    return this.#handPort("conversations", port, cookie);
  }

  openSecureChannel(port: MessagePortMain, cookie: string): boolean {
    return this.#handPort("secure-channel", port, cookie);
  }

  #handPort(
    kind: "secure-channel" | "records" | "files" | "conversations",
    port: MessagePortMain,
    cookie: string,
  ): boolean {
    const child = this.#child;
    if (!child || this.#state.state !== "running") return false;
    child.postMessage({ kind, cookie } satisfies HostMessage, [port]);
    return true;
  }

  async stop(): Promise<void> {
    this.#stopping = true;
    clearTimeout(this.#restartTimer);
    this.#unwatchHolder?.();
    await this.#halt();
    this.#setState({ state: "stopped" });
  }

  /** Resume hosting after the app stays open following a failed update handoff. */
  async resume(): Promise<void> {
    this.#stopping = false;
    await this.launch();
  }

  // Request graceful stop first, then force-kill on timeout.
  async #halt(): Promise<void> {
    const child = this.#child;
    if (!child) return;
    const exited = new Promise<void>((resolve) => child.once("exit", () => resolve()));
    // oxlint-disable-next-line unicorn/require-post-message-target-origin -- UtilityProcess.postMessage is not window.postMessage and has no targetOrigin parameter.
    child.postMessage("stop");
    const timer = setTimeout(() => child.kill(), STOP_TIMEOUT_MS);
    await exited;
    clearTimeout(timer);
  }
}
