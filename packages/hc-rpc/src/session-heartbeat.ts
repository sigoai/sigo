// Idle heartbeat scheduling and independent active probes for a core RPC session (session.ts).
import { CoreIdentityChangedError, CoreSessionError, type CoreSessionErrorCode } from "./errors.ts";
import { probeCoreAlive } from "./session-handshake.ts";
import type { CoreHeartbeatEvent, CoreHeartbeatTrigger } from "./session-types.ts";

export interface HeartbeatIo {
  readonly path: string;
  readonly coreId: string;
  readonly generation: number;
  readonly probeTimeoutMs: number;
  isOpen(): boolean;
  emitHeartbeat(event: CoreHeartbeatEvent): void;
  terminate(
    stage: "heartbeat" | "identity",
    code: CoreSessionErrorCode,
    message: string,
    cause?: unknown,
  ): void;
}

/** Tracks inactivity, pauses during system sleep, and runs deduplicated liveness probes. */
export class HeartbeatMonitor {
  readonly #io: HeartbeatIo;
  readonly #idleHeartbeatMs: number | undefined;
  #paused = false;
  #lastActivityAt = Date.now();
  #idleTimer: ReturnType<typeof setTimeout> | undefined;
  #probing:
    | {
        controller: AbortController;
        result: Promise<{ coreId: string; coreName: string | null }>;
      }
    | undefined;

  constructor(io: HeartbeatIo, idleHeartbeatMs: number | undefined) {
    this.#io = io;
    this.#idleHeartbeatMs = idleHeartbeatMs;
  }

  get paused(): boolean {
    return this.#paused;
  }

  get lastActivityAt(): number {
    return this.#lastActivityAt;
  }

  /** Record session activity and re-arm the idle probe. */
  touch(): void {
    this.#lastActivityAt = Date.now();
    this.#scheduleIdleProbe();
  }

  pause(): void {
    if (!this.#io.isOpen()) return;
    this.#paused = true;
    this.#clearIdleTimer();
    this.#cancelProbe();
  }

  async resume(options: { probe?: boolean; signal?: AbortSignal } = {}): Promise<boolean> {
    if (!this.#io.isOpen()) return false;
    this.#paused = false;
    this.#lastActivityAt = Date.now();
    if (options.probe === false) {
      this.#scheduleIdleProbe();
      return true;
    }
    try {
      await this.probe("wake", options.signal);
      return this.#io.isOpen();
    } catch {
      // Probe failure has already terminated the session at the corresponding stage inside probe; return false consistently here.
      return false;
    }
  }

  /**
   * Runs an independent active probe: opens a short-lived connection for a `hello` handshake and verifies permanent identity.
   * Concurrent calls share the same probe round to avoid opening multiple probe connections at once.
   */
  probe(
    trigger: CoreHeartbeatTrigger = "manual",
    signal?: AbortSignal,
  ): Promise<{ coreId: string; coreName: string | null }> {
    if (!this.#io.isOpen()) {
      return Promise.reject(
        new CoreSessionError("heartbeat", "closed", {
          message: "Core session is closed before probing.",
        }),
      );
    }
    if (this.#paused) {
      return Promise.reject(
        new CoreSessionError("heartbeat", "aborted", {
          message: "Core heartbeat is paused.",
        }),
      );
    }
    if (this.#probing) return this.#probing.result;

    const controller = new AbortController();
    const probeSignal = signal ? AbortSignal.any([controller.signal, signal]) : controller.signal;
    const startedAt = Date.now();
    const result = probeCoreAlive(this.#io.path, {
      expectedCoreId: this.#io.coreId,
      timeoutMs: this.#io.probeTimeoutMs,
      signal: probeSignal,
    })
      .then((result) => {
        const durationMs = Date.now() - startedAt;
        if (this.#io.isOpen() && !probeSignal.aborted) {
          this.#lastActivityAt = Date.now();
          this.#io.emitHeartbeat({
            trigger,
            generation: this.#io.generation,
            outcome: "ok",
            durationMs,
          });
          this.#scheduleIdleProbe();
        }
        return result;
      })
      .catch((error: unknown) => {
        const durationMs = Date.now() - startedAt;
        if (probeSignal.aborted) throw error;
        if (error instanceof CoreIdentityChangedError) {
          this.#io.emitHeartbeat({
            trigger,
            generation: this.#io.generation,
            outcome: "identity_changed",
            durationMs,
            code: "identity_changed",
          });
          this.#io.terminate("identity", "identity_changed", error.message, error);
          throw error;
        }
        const code: CoreSessionErrorCode =
          error instanceof CoreSessionError ? error.code : "timeout";
        this.#io.emitHeartbeat({
          trigger,
          generation: this.#io.generation,
          outcome: "failed",
          durationMs,
          code,
        });
        this.#io.terminate(
          "heartbeat",
          code,
          error instanceof Error ? error.message : "Core active liveness probe failed.",
          error,
        );
        throw error;
      })
      .finally(() => {
        if (this.#probing?.controller === controller) this.#probing = undefined;
      });

    this.#probing = { controller, result };
    return result;
  }

  /** Stop timers and abort any in-flight probe when the session terminates. */
  close(): void {
    this.#clearIdleTimer();
    this.#cancelProbe();
  }

  #cancelProbe(): void {
    const probe = this.#probing;
    // Detach before aborting so wake starts a fresh probe even if the old promise has not settled.
    this.#probing = undefined;
    probe?.controller.abort();
  }

  #clearIdleTimer(): void {
    if (this.#idleTimer) {
      clearTimeout(this.#idleTimer);
      this.#idleTimer = undefined;
    }
  }

  #scheduleIdleProbe(): void {
    this.#clearIdleTimer();
    if (
      !this.#io.isOpen() ||
      this.#paused ||
      this.#idleHeartbeatMs === undefined ||
      this.#idleHeartbeatMs <= 0
    ) {
      return;
    }
    this.#idleTimer = setTimeout(() => {
      this.#idleTimer = undefined;
      if (!this.#io.isOpen() || this.#paused) return;
      void this.probe("idle").catch(() => {
        // On probe failure, probe already closed the session at the corresponding stage and notified listeners; avoid unhandled rejection.
      });
    }, this.#idleHeartbeatMs);
  }
}
