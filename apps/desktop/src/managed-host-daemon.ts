import { setTimeout as delay } from "node:timers/promises";

import type { HostDaemonHolder, HostDaemonState } from "@sigo/environment/contract";

interface ManagedHostOptions {
  probe(signal: AbortSignal): Promise<HostDaemonHolder | undefined>;
  readHolder(): Promise<HostDaemonHolder | undefined>;
  install(signal: AbortSignal): Promise<void>;
  onChange(): void;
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

  constructor(options: ManagedHostOptions) {
    this.#options = options;
  }

  get state(): HostDaemonState {
    return this.#state;
  }

  get serving(): boolean {
    return this.#holder !== undefined;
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
    this.#setState("restarting");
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
      let pause = 1_000;
      try {
        const holder = await this.#options.probe(
          AbortSignal.any([signal, AbortSignal.timeout(1_500)]),
        );
        if (signal.aborted) return;
        if (holder?.host === "cli") {
          this.#setState("running", holder);
          pause = 3_000;
        } else {
          // The old Electron utility process belongs to its Desktop. Let that Desktop stop it and
          // release the lock normally. Never signal an old process or install a competing service.
          this.#setState("restarting");
          if (!this.#installed && !(await this.#options.readHolder())) {
            signal.throwIfAborted();
            await this.#options.install(signal);
            this.#installed = true;
          }
        }
      } catch (error: unknown) {
        if (signal.aborted) return;
        console.error("Could not connect to the managed Host daemon.", error);
        this.#setState("stopped");
        pause = 15_000;
      }
      await delay(pause, undefined, { signal }).catch(() => undefined);
    }
  }
}
