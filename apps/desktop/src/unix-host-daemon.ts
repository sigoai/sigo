import type { HostDaemonState } from "@sigo/environment/contract";

import type { DesktopUnixDaemonConnection } from "./unix-daemon-connection.ts";

export interface UnixHostDaemonOptions {
  readonly connection: DesktopUnixDaemonConnection;
  readonly onChange: () => void;
}

/**
 * Desktop Host daemon lifecycle controller under `VITE_SIGO_DAEMON_PROTOCOL=proto` (SIGO-831).
 *
 * Connects directly to the Rust Host daemon over its local Unix domain socket instead of spawning
 * an in-process Electron utility Host daemon. Keeps `serving` true across fast daemon restarts via
 * `DesktopUnixDaemonConnection`'s silent reconnect grace window so the renderer sees no disconnect
 * notice.
 */
export class UnixHostDaemon {
  readonly #connection: DesktopUnixDaemonConnection;
  readonly #onChange: () => void;
  readonly #unsubServing: () => void;
  #state: HostDaemonState = { state: "stopped" };

  constructor({ connection, onChange }: UnixHostDaemonOptions) {
    this.#connection = connection;
    this.#onChange = onChange;
    this.#unsubServing = connection.onServingChange((serving) => {
      this.#setState(serving ? { state: "running" } : { state: "restarting" });
    });
  }

  get state(): HostDaemonState {
    return this.#state;
  }

  get serving(): boolean {
    return this.#connection.serving;
  }

  whenServing(signal: AbortSignal): Promise<void> {
    return this.#connection.whenServing(signal);
  }

  launch(): void {
    if (!this.#connection.serving) {
      this.#setState({ state: "restarting" });
    }
    this.#connection.start();
  }

  detach(): void {
    this.#unsubServing();
    this.#connection.close();
    this.#setState({ state: "stopped" });
  }

  #setState(next: HostDaemonState): void {
    if (this.#state.state === next.state) return;
    this.#state = next;
    this.#onChange();
  }
}
