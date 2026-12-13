import {
  AccessSessionView,
  DeviceTrustRevoked,
  type AccessSessionViewRow,
} from "@sigo/access/server";

interface SessionWatch {
  readonly session: string;
  readonly deviceId: string;
}

export class AccessSessionWatches {
  readonly #view: AccessSessionView;
  readonly #connections = new Map<AbortController, SessionWatch>();
  #unwatch: (() => void) | undefined;
  #retry: NodeJS.Timeout | undefined;

  constructor(directory: string) {
    this.#view = new AccessSessionView(directory);
  }

  #read(session: string): AccessSessionViewRow | undefined {
    try {
      return this.#view.session(session);
    } catch {
      // A blocked read cannot admit a device or authorize input.
      return undefined;
    }
  }

  hasSession(session: string): boolean {
    return this.#read(session) !== undefined;
  }

  deviceName(session: string): string | null | undefined {
    return this.#read(session)?.name;
  }

  trustedDeviceIds(): string[] {
    return this.#view.trustedDeviceIds();
  }

  onlineDevices(): ReadonlySet<string> {
    return new Set([...this.#connections.values()].map(({ deviceId }) => deviceId));
  }

  watch(session: string, controller: AbortController): () => void {
    const row = this.#read(session);
    if (!row) {
      controller.abort();
      return () => undefined;
    }
    this.#connections.set(controller, { session, deviceId: row.deviceId });
    this.#unwatch ??= this.#view.watch(() => this.#recheck());
    const expiry = setTimeout(() => controller.abort(), Math.max(0, row.expiresAt - Date.now()));
    return () => {
      clearTimeout(expiry);
      this.#connections.delete(controller);
      if (this.#connections.size === 0) this.#stopWatching();
    };
  }

  revoke(deviceId: string): void {
    for (const [connection, active] of this.#connections) {
      if (active.deviceId === deviceId) connection.abort(new DeviceTrustRevoked());
    }
  }

  disconnect(session: string): void {
    for (const [connection, active] of this.#connections) {
      if (active.session === session) connection.abort();
    }
  }

  #recheck(): void {
    try {
      for (const [connection, active] of this.#connections) {
        if (this.#view.session(active.session)?.deviceId === active.deviceId) continue;
        connection.abort(
          this.#view.revoked(active.deviceId) ? new DeviceTrustRevoked() : undefined,
        );
      }
    } catch {
      // A rollback-journal reader can contend during commit. Retry the durable-state check.
      this.#retry ??= setTimeout(() => {
        this.#retry = undefined;
        this.#recheck();
      }, 25).unref();
    }
  }

  #stopWatching(): void {
    this.#unwatch?.();
    this.#unwatch = undefined;
    clearTimeout(this.#retry);
    this.#retry = undefined;
  }

  close(): void {
    this.#stopWatching();
    this.#view.close();
  }
}
