import { setTimeout as delay } from "node:timers/promises";

import type { HostDaemonHolder, HostDaemonState } from "@sigo/environment/contract";

import type { ComputerServiceAction, ComputerServiceIntent } from "./computer-service.ts";

const STARTING_GRACE_MS = 10_000;

interface ManagedHostOptions {
  probe(signal: AbortSignal): Promise<HostDaemonHolder | undefined>;
  readHolder(): Promise<HostDaemonHolder | undefined>;
  install(signal: AbortSignal): Promise<void>;
  onChange(): void;
  controls?: {
    readonly intent: ComputerServiceIntent;
    persist(intent: ComputerServiceIntent): void;
    command(action: Exclude<ComputerServiceAction, "start">, signal: AbortSignal): Promise<void>;
    start?(signal: AbortSignal): Promise<void>;
  };
}

/** Observe the Local owner endpoint and request native installation at most once per attachment. */
export class ManagedHostDaemon {
  readonly #options: ManagedHostOptions;
  readonly #lifetime = new AbortController();
  readonly #waiting = new Set<() => void>();
  #holder: HostDaemonHolder | undefined;
  #state: HostDaemonState = { state: "stopped" };
  #monitoring = false;
  #installed = false;
  #intent: ComputerServiceIntent;
  #action: ComputerServiceAction | undefined;
  #failed = false;
  #installing: Promise<void> | undefined;
  #missingSince: number | undefined;
  #wake = new AbortController();

  constructor(options: ManagedHostOptions) {
    this.#options = options;
    this.#intent = options.controls?.intent ?? "online";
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
    const previousIntent = this.#intent;
    this.#action = action;
    this.#failed = false;
    this.#wake.abort();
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
        this.#missingSince = undefined;
        this.#setState("restarting");
        if (controls.start) await controls.start(signal);
        else await this.#options.install(signal);
        controls.persist("online");
        this.#intent = "online";
        this.#installed = true;
      } else {
        await controls.command(action, signal);
        if (await this.#options.readHolder())
          throw new Error("An independent Host daemon remains active.");
        if (action === "uninstall") {
          controls.persist("removed");
          this.#intent = "removed";
        }
        this.#setState("stopped");
      }
      return true;
    } catch (error: unknown) {
      if (signal.aborted) return false;
      if (action === "start") this.#intent = previousIntent;
      this.#failed = true;
      console.error(`Could not ${action} the managed Host daemon.`, error);
      return false;
    } finally {
      this.#action = undefined;
      this.#wake.abort();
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
    if (this.#monitoring || this.#lifetime.signal.aborted) return;
    this.#monitoring = true;
    if (this.#intent === "online") this.#setState("restarting");
    void this.#monitor();
  }

  detach(): void {
    this.#lifetime.abort();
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

  async #monitor(): Promise<void> {
    const signal = this.#lifetime.signal;
    while (!signal.aborted) {
      const wake = new AbortController();
      this.#wake = wake;
      let pause = 1_000;
      try {
        if (!this.#action) {
          const holder = await this.#options.probe(
            AbortSignal.any([signal, wake.signal, AbortSignal.timeout(1_500)]),
          );
          if (signal.aborted) return;
          if (!wake.signal.aborted && !this.#action) {
            if (holder?.host === "cli") {
              this.#missingSince = undefined;
              this.#setState("running", holder);
              pause = 3_000;
            } else if (this.#intent === "online") {
              // Let the old Desktop release its lock before installing the managed service.
              this.#missingSince ??= Date.now();
              const needsAttention =
                this.#options.controls && Date.now() - this.#missingSince >= STARTING_GRACE_MS;
              this.#setState(needsAttention ? "stopped" : "restarting");
              if (!this.#installed && !(await this.#options.readHolder()) && !wake.signal.aborted) {
                signal.throwIfAborted();
                this.#installing = this.#options.install(signal);
                try {
                  await this.#installing;
                  this.#installed = true;
                } finally {
                  this.#installing = undefined;
                }
              }
            } else {
              this.#setState("stopped");
            }
          }
        }
      } catch (error: unknown) {
        if (signal.aborted) return;
        if (!wake.signal.aborted) {
          console.error("Could not connect to the managed Host daemon.", error);
          this.#setState("stopped");
          pause = 15_000;
        }
      }
      await delay(pause, undefined, {
        signal: AbortSignal.any([signal, wake.signal]),
      }).catch(() => undefined);
    }
  }
}
