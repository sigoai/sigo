import type { HostDaemonHolder, HostDaemonState } from "@sigo/environment/contract";

import type { ComputerServiceAction, ComputerServiceIntent } from "./computer-service.ts";
import { holderFromHello, servingHello } from "./daemon-connection-state.ts";
import type { DesktopProtoHelloResult } from "./daemon-protocol.ts";
import type { DesktopUnixDaemonConnection } from "./unix-daemon-connection.ts";
import { compareSemver, semverSchema } from "./update-manifest.ts";

const STARTING_GRACE_MS = 10_000;
const INSTALL_RETRY_MS = 15_000;
const STOP_CHECK_MS = 1_500;

interface ManagedHostOptions {
  readonly connection: DesktopUnixDaemonConnection;
  /**
   * Release of the runtime that `install` installs. A serving Host daemon on an older release is
   * upgraded to it, so a Desktop release is a floor for the Computer's runtime (ADR-0068).
   */
  readonly runtimeVersion?: string;
  install(signal: AbortSignal): Promise<void>;
  onChange(): void;
  controls?: {
    readonly intent: ComputerServiceIntent;
    persist(intent: ComputerServiceIntent): void;
    command(action: Exclude<ComputerServiceAction, "start">, signal: AbortSignal): Promise<void>;
    start?(signal: AbortSignal): Promise<void>;
  };
}

/**
 * Follow the system-managed Host daemon through Desktop's single connection, and request its native installation
 * (at most one success per attachment) when nothing answers while the computer should be online, or once per
 * attachment when the serving daemon runs an older release than Desktop bundles.
 */
export class ManagedHostDaemon {
  readonly #options: ManagedHostOptions;
  readonly #connection: DesktopUnixDaemonConnection;
  readonly #lifetime = new AbortController();
  readonly #stopListening: readonly (() => void)[];
  readonly #waiting = new Set<() => void>();
  #holder: HostDaemonHolder | undefined;
  #state: HostDaemonState = { state: "stopped" };
  #launched = false;
  #installed = false;
  /** An upgrade of an older serving daemon was requested; a failed one is not retried until relaunch. */
  #upgradeRequested = false;
  #intent: ComputerServiceIntent;
  #action: ComputerServiceAction | undefined;
  #failed = false;
  #installing: Promise<void> | undefined;
  /** Set while a failed install waits for its next try. */
  #installRetry: ReturnType<typeof setTimeout> | undefined;
  /** Runs while the service should be online but is not; afterwards Settings asks for attention. */
  #startingTimer: ReturnType<typeof setTimeout> | undefined;
  #overdue = false;
  /** The last attempt found no socket, or nothing accepting on it. */
  #absent = false;

  constructor(options: ManagedHostOptions) {
    this.#options = options;
    this.#connection = options.connection;
    this.#intent = options.controls?.intent ?? "online";
    this.#stopListening = [
      this.#connection.onStateChange(({ status }) => {
        if (status === "connected" || status === "incompatible") this.#absent = false;
        this.#follow();
      }),
      this.#connection.onUnreachable((reason) => {
        this.#absent = reason === "not_running" || reason === "refused";
        this.#follow();
      }),
    ];
  }

  get state(): HostDaemonState {
    return this.#state;
  }

  get serving(): boolean {
    return this.#holder !== undefined;
  }

  get intentionallyOffline(): boolean {
    return this.#intent !== "online" && !this.serving;
  }

  get computerService() {
    if (!this.#options.controls) return undefined;
    const status = this.#failed
      ? "attention"
      : this.#state.state === "restarting"
        ? "starting"
        : this.serving
          ? "running"
          : this.#intent === "online"
            ? "attention"
            : this.#intent;
    return { status, serving: this.serving, busy: this.#action !== undefined } as const;
  }

  async change(action: ComputerServiceAction): Promise<boolean> {
    const { controls } = this.#options;
    const signal = this.#lifetime.signal;
    if (!controls || this.#action || signal.aborted) return false;
    this.#action = action;
    this.#failed = false;
    this.#options.onChange();
    try {
      // Suppress automatic install before the native operation, including across an app restart.
      if (action !== "start") {
        controls.persist("offline");
        this.#intent = "offline";
      }
      await this.#installing?.catch(() => undefined);
      signal.throwIfAborted();
      if (action === "start") {
        this.#clearStarting();
        this.#setState("restarting");
        if (controls.start) await controls.start(signal);
        else await this.#options.install(signal);
        controls.persist("online");
        this.#intent = "online";
        this.#installed = true;
        this.#connection.restart();
      } else {
        await controls.command(action, signal);
        if (await this.#connection.answers(AbortSignal.any([signal, stopCheck()])))
          throw new Error("An independent Host daemon remains active.");
        if (action === "uninstall") {
          controls.persist("removed");
          this.#intent = "removed";
        }
      }
      return true;
    } catch (error: unknown) {
      if (signal.aborted) return false;
      this.#failed = true;
      console.error(`Could not ${action} the managed Host daemon.`, error);
      return false;
    } finally {
      this.#action = undefined;
      if (!signal.aborted) this.#follow();
      this.#options.onChange();
    }
  }

  whenServing(signal: AbortSignal): Promise<void> {
    if (this.serving) return Promise.resolve();
    const lifetime = AbortSignal.any([signal, this.#lifetime.signal]);
    lifetime.throwIfAborted();
    return new Promise((resolve, reject) => {
      const release = () => {
        this.#waiting.delete(release);
        lifetime.removeEventListener("abort", abort);
        resolve();
      };
      const abort = () => {
        this.#waiting.delete(release);
        reject(lifetime.reason);
      };
      this.#waiting.add(release);
      lifetime.addEventListener("abort", abort, { once: true });
    });
  }

  launch(): void {
    if (this.#launched || this.#lifetime.signal.aborted) return;
    this.#launched = true;
    if (this.#intent === "online") this.#connection.start();
    this.#follow();
  }

  detach(): void {
    if (this.#lifetime.signal.aborted) return;
    this.#lifetime.abort();
    for (const stop of this.#stopListening) stop();
    this.#clearStarting();
    clearTimeout(this.#installRetry);
    this.#connection.close();
  }

  /** Derive the service state from the connection, and react to an absent service. */
  #follow(): void {
    if (!this.#launched || this.#lifetime.signal.aborted) return;
    const holder = holderFromHello(servingHello(this.#connection.state));
    if (holder?.host === "cli") {
      // An explicit offline or removed intent stops reconnecting once the connected service is gone.
      if (this.#intent !== "online" && !this.#action) {
        if (this.#connection.state.status !== "connected") return this.#rest();
      }
      this.#clearStarting();
      this.#setState("running", holder);
      if (this.#needsUpgrade()) {
        this.#upgradeRequested = true;
        void this.#install();
      }
      return;
    }
    if (this.#action) return;
    if (this.#intent !== "online") return this.#rest();
    if (this.#needsInstall()) void this.#install();
    if (this.#installing) return this.#setState("restarting");
    if (this.#installRetry) return this.#setState("stopped");
    this.#startingTimer ??= setTimeout(() => {
      this.#overdue = true;
      this.#follow();
    }, STARTING_GRACE_MS);
    const { status } = this.#connection.state;
    const attention = this.#overdue || status === "unavailable" || status === "incompatible";
    this.#setState(attention && this.#options.controls ? "stopped" : "restarting");
  }

  #rest(): void {
    this.#clearStarting();
    this.#setState("stopped");
    if (this.#connection.state.status !== "paused") this.#connection.pause();
  }

  #needsInstall(): boolean {
    if (this.#installed || this.#installing || this.#installRetry) return false;
    const { state } = this.#connection;
    if (state.status === "incompatible") return state.updateTarget === "daemon";
    // A managed service that just went away is restarting. A legacy Desktop holder never comes back.
    if (state.status === "reconnecting" && holderFromHello(state.lastHello)?.host === "cli")
      return false;
    return this.#absent;
  }

  /** Whether the serving daemon runs an older release than the bundled runtime. */
  #needsUpgrade(): boolean {
    if (this.#upgradeRequested || this.#installing || this.#action) return false;
    const { runtimeVersion } = this.#options;
    const serving = servingVersion(servingHello(this.#connection.state));
    if (runtimeVersion === undefined || serving === undefined) return false;
    if (!semverSchema.safeParse(runtimeVersion).success) return false;
    // A daemon that reports no strict release predates release versioning.
    return !semverSchema.safeParse(serving).success || compareSemver(serving, runtimeVersion) < 0;
  }

  async #install(): Promise<void> {
    const { signal } = this.#lifetime;
    const installing = this.#options.install(signal);
    this.#installing = installing;
    try {
      await installing;
      this.#installed = true;
      this.#installing = undefined;
      this.#clearStarting();
      // An action that began meanwhile decides what the connection does next.
      if (!signal.aborted && !this.#action) this.#connection.restart();
    } catch (error: unknown) {
      this.#installing = undefined;
      if (signal.aborted) return;
      console.error("Could not install the managed Host daemon.", error);
      this.#installRetry = setTimeout(() => {
        this.#installRetry = undefined;
        this.#follow();
      }, INSTALL_RETRY_MS);
    }
    this.#follow();
  }

  #clearStarting(): void {
    clearTimeout(this.#startingTimer);
    this.#startingTimer = undefined;
    this.#overdue = false;
  }

  #setState(state: "running" | "restarting" | "stopped", holder?: HostDaemonHolder): void {
    if (
      this.#state.state === state &&
      this.#holder?.pid === holder?.pid &&
      this.#holder?.startedAt === holder?.startedAt
    )
      return;
    this.#state = { state };
    this.#holder = holder;
    if (holder) for (const release of this.#waiting) release();
    this.#options.onChange();
  }
}

function servingVersion(hello: DesktopProtoHelloResult | undefined): string | undefined {
  if (!hello) return undefined;
  return hello.raw.daemon?.appVersion || hello.raw.appVersion;
}

function stopCheck(): AbortSignal {
  return AbortSignal.timeout(STOP_CHECK_MS);
}
