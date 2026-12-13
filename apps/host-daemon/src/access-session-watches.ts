import {
  AccessSessionView,
  DeviceTrustRevoked,
  type AccessSessionViewRow,
  type AccessSessionBinding,
} from "@sigo/access/server";

interface SessionWatch {
  readonly session: AccessSessionBinding;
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

  channelDeviceTrust(deviceId: string): "trusted" | "untrusted" | "reject" {
    if (this.#view.revoked(deviceId)) return "reject";
    return this.#view.trustedDevice(deviceId) ? "trusted" : "untrusted";
  }

  channelDeviceName(deviceId: string): string | null | undefined {
    try {
      return this.#view.trustedDevice(deviceId)?.name;
    } catch {
      return undefined;
    }
  }

  trustedDeviceIds(): string[] {
    return this.#view.trustedDeviceIds();
  }

  onlineDevices(): ReadonlySet<string> {
    return new Set([...this.#connections.values()].map(({ deviceId }) => deviceId));
  }

  watch(session: AccessSessionBinding, controller: AbortController): () => void {
    const row = typeof session === "string" ? this.#read(session) : undefined;
    const deviceId =
      typeof session === "string"
        ? row?.deviceId
        : this.channelDeviceName(session.deviceId) !== undefined
          ? session.deviceId
          : undefined;
    if (!deviceId) {
      controller.abort();
      return () => undefined;
    }
    this.#connections.set(controller, { session, deviceId });
    this.#unwatch ??= this.#view.watch(() => this.#recheck());
    const expiry =
      row && setTimeout(() => controller.abort(), Math.max(0, row.expiresAt - Date.now()));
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
        if (
          typeof active.session === "string"
            ? this.#view.session(active.session)?.deviceId === active.deviceId
            : this.#view.trustedDevice(active.deviceId)
        )
          continue;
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
