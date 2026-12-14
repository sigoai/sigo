import {
  AccessSessionView,
  DeviceTrustRevoked,
  type AccessSessionBinding,
} from "@sigo/access/server";

export class AccessSessionWatches {
  readonly #view: AccessSessionView;
  readonly #connections = new Map<AbortController, string>();
  #unwatch: (() => void) | undefined;
  #retry: NodeJS.Timeout | undefined;

  constructor(directory: string) {
    this.#view = new AccessSessionView(directory);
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

  channelDeviceEnrollment(deviceId: string): number | null | undefined {
    try {
      return this.#view.deviceEnrollment(deviceId);
    } catch {
      return undefined;
    }
  }

  trustedDeviceIds(): string[] {
    return this.#view.trustedDeviceIds();
  }

  onlineDevices(): ReadonlySet<string> {
    return new Set(this.#connections.values());
  }

  watch({ deviceId }: AccessSessionBinding, controller: AbortController): () => void {
    if (this.channelDeviceName(deviceId) === undefined) {
      controller.abort();
      return () => undefined;
    }
    this.#connections.set(controller, deviceId);
    this.#unwatch ??= this.#view.watch(() => this.#recheck());
    return () => {
      this.#connections.delete(controller);
      if (this.#connections.size === 0) this.#stopWatching();
    };
  }

  revoke(deviceId: string): void {
    for (const [connection, active] of this.#connections) {
      if (active === deviceId) connection.abort(new DeviceTrustRevoked());
    }
  }

  #recheck(): void {
    try {
      for (const [connection, deviceId] of this.#connections) {
        if (this.#view.trustedDevice(deviceId)) continue;
        connection.abort(this.#view.revoked(deviceId) ? new DeviceTrustRevoked() : undefined);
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
