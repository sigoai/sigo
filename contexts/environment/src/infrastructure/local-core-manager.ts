import {
  computeReconnectDelay,
  CoreIdentityChangedError,
  CoreRpcSession,
  CoreSessionError,
  DEFAULT_IDLE_HEARTBEAT_MS,
  DEFAULT_PROBE_TIMEOUT_MS,
  DEFAULT_RECONNECT_BASE_DELAY_MS,
  DEFAULT_RECONNECT_JITTER_RATIO,
  DEFAULT_RECONNECT_MAX_DELAY_MS,
  DEFAULT_RPC_TIMEOUT_MS,
  type CoreSessionErrorStage,
} from "@sigo/hc-rpc";

import type { CorePowerEventKind, DirectoryFreshness, LocalCoreStatus } from "../contract.ts";
import type { CoreLogRecordInput } from "./core-log.ts";
import { readManagedDirectory, type DirectoryReadHost } from "./local-core-directory.ts";
import { LocalCoreEntryPool } from "./local-core-entry-pool.ts";
import {
  handleHeartbeat,
  handleIdentityChanged,
  handleSessionClose,
  type CoreEventHandlerHost,
} from "./local-core-events.ts";
import {
  readEnvPositiveInt,
  type CoreIdentityChangedEvent,
  type LocalCoreManagerOptions,
  type LocalCoreSessionOpenedEvent,
  type LocalCoreStatusChangedEvent,
  type ManagedCoreEntry,
  type ManagedDirectorySnapshot,
} from "./local-core-manager-types.ts";
import { notifyPower, type CorePowerHost } from "./local-core-power.ts";

export type {
  CoreIdentityChangedEvent,
  LocalCoreManagerOptions,
  LocalCoreSessionOpenedEvent,
  LocalCoreStatusChangedEvent,
  ManagedDirectorySnapshot,
} from "./local-core-manager-types.ts";
export type { CachedDirectory } from "./local-core-manager-types.ts";

/**
 * Long-lived local core control session and automatic recovery state machine (SIGO-256 / SIGO-257):
 * - Maintains one long-lived framed `CoreRpcSession` per local core socket.
 * - Unified heartbeat and active probe state machine (superseding SIGO-256's interim `probeCoreAlive`):
 *   a single business RPC timeout keeps the cached directory and marks `stale`; prolonged inactivity runs an
 *   independent active probe, confirming unreachable only if the probe fails.
 * - Connection close immediately enters capped exponential backoff reconnect with random jitter, tracking `attempt` and `nextRetryAt`.
 * - Pauses heartbeats and backoff timers during system suspend without counting consecutive failures; probes immediately on resume without penalty.
 * - Strictly verifies permanent `core.id` identity on reconnect and advances `generation`, rejecting replies and events from prior generations.
 */
export class LocalCoreSessionManager {
  readonly #pool: LocalCoreEntryPool;
  readonly #sessionOpenedListeners = new Set<(event: LocalCoreSessionOpenedEvent) => void>();
  readonly #directoryTimeoutMs: number;
  readonly #idleHeartbeatMs: number;
  readonly #probeTimeoutMs: number;
  readonly #reconnectBaseDelayMs: number;
  readonly #reconnectMaxDelayMs: number;
  readonly #reconnectJitterRatio: number;
  readonly #random: (() => number) | undefined;
  readonly #now: () => number;
  readonly #onDiagnostic: ((event: CoreLogRecordInput) => void) | undefined;
  readonly #onIdentityChanged: ((event: CoreIdentityChangedEvent) => void) | undefined;

  #suspended = false;
  #closed = false;

  constructor(options: LocalCoreManagerOptions = {}) {
    this.#pool = new LocalCoreEntryPool(() => this.#suspended);
    this.#directoryTimeoutMs = options.directoryTimeoutMs ?? DEFAULT_RPC_TIMEOUT_MS;
    this.#idleHeartbeatMs =
      options.idleHeartbeatMs ??
      readEnvPositiveInt("SIGO_CORE_IDLE_HEARTBEAT_MS") ??
      DEFAULT_IDLE_HEARTBEAT_MS;
    this.#probeTimeoutMs =
      options.probeTimeoutMs ??
      readEnvPositiveInt("SIGO_CORE_PROBE_TIMEOUT_MS") ??
      DEFAULT_PROBE_TIMEOUT_MS;
    this.#reconnectBaseDelayMs =
      options.reconnectBaseDelayMs ??
      readEnvPositiveInt("SIGO_CORE_RECONNECT_BASE_MS") ??
      DEFAULT_RECONNECT_BASE_DELAY_MS;
    this.#reconnectMaxDelayMs =
      options.reconnectMaxDelayMs ??
      readEnvPositiveInt("SIGO_CORE_RECONNECT_MAX_MS") ??
      DEFAULT_RECONNECT_MAX_DELAY_MS;
    this.#reconnectJitterRatio = options.reconnectJitterRatio ?? DEFAULT_RECONNECT_JITTER_RATIO;
    this.#random = options.random;
    this.#now = options.now ?? Date.now;
    this.#onDiagnostic = options.onDiagnostic;
    this.#onIdentityChanged = options.onIdentityChanged;
  }

  get suspended(): boolean {
    return this.#suspended;
  }

  /** Subscribe to local core control session open/reconnect recovery events (used by shared `EnvironmentProjection` to attach a single logical event subscription). */
  onSessionOpened(listener: (event: LocalCoreSessionOpenedEvent) => void): () => void {
    this.#sessionOpenedListeners.add(listener);
    return () => {
      this.#sessionOpenedListeners.delete(listener);
    };
  }

  /** Subscribe to local core session state and directory freshness changes (used by shared `EnvironmentProjection` to push status events). */
  onStatusChanged(listener: (event: LocalCoreStatusChangedEvent) => void): () => void {
    return this.#pool.onStatusChanged(listener);
  }

  /** Ensure a long-lived `CoreRpcSession` is established for a local core socket (without calling `terminal.list`). */
  async ensureConnected(
    path: string,
    signal?: AbortSignal,
  ): Promise<{ session: CoreRpcSession; status: LocalCoreStatus }> {
    const entry = this.#pool.ensureEntry(path);
    const session = await this.#ensureSession(entry, signal);
    return { session, status: this.#pool.toStatus(entry) };
  }

  /** Get the currently open long-lived session for a socket without triggering a connection. */
  getOpenSession(path: string): CoreRpcSession | undefined {
    return this.#pool.getOpenSession(path);
  }

  /** Find an open long-lived session by permanent `coreId` (for shared projection addressing without relying on `terminal.list` cache). */
  getOpenSessionByCoreId(
    activePaths: readonly string[],
    coreId: string,
  ): { path: string; session: CoreRpcSession; status: LocalCoreStatus } | undefined {
    return this.#pool.getOpenSessionByCoreId(activePaths, coreId);
  }

  /** Sync directory freshness, last sync time, and non-fatal stream/backfill degradation state from shared event projection. */
  updateProjectionFreshness(
    path: string,
    freshness: DirectoryFreshness,
    options: {
      syncedAt?: number;
      errorStage?: CoreSessionErrorStage | null;
      errorCode?: string | null;
    } = {},
  ): LocalCoreStatus | undefined {
    return this.#pool.updateProjectionFreshness(path, freshness, options);
  }

  /** Read the current managed session status summary for a socket. */
  status(path: string): LocalCoreStatus | undefined {
    return this.#pool.status(path);
  }

  /** List status summaries for all managed sockets. */
  statuses(): ReadonlyMap<string, LocalCoreStatus> {
    return this.#pool.statuses();
  }

  /** Remove old socket sessions no longer present in the active source list. */
  prune(activePaths: readonly string[]): void {
    for (const session of this.#pool.prune(activePaths)) {
      session.close("Core socket removed from active sources.");
    }
  }

  /** Handle system suspend/resume power events reported by the desktop main process. */
  notifyPower(
    event: CorePowerEventKind,
    at: number = this.#now(),
  ): Promise<"suspended" | "probing" | "idle"> {
    return notifyPower(this.#powerHost(), event, at);
  }

  /** Get an open, live long-lived session and latest cached snapshot for a socket without issuing `terminal.list`. */
  getOpenByCoreId(
    activePaths: readonly string[],
    coreId: string,
  ): ManagedDirectorySnapshot | undefined {
    return this.#pool.getOpenByCoreId(activePaths, coreId);
  }

  /** List open local sessions with cached snapshots across active sockets (used to find remote Machine targets without blocking on slow directories). */
  listOpenSnapshots(activePaths: readonly string[]): ManagedDirectorySnapshot[] {
    return this.#pool.listOpenSnapshots(activePaths);
  }

  /** Read a single local core's directory via its long-lived session. */
  readDirectory(
    path: string,
    options: { signal?: AbortSignal; finished?: boolean } = {},
  ): Promise<ManagedDirectorySnapshot> {
    return readManagedDirectory(this.#directoryHost(), path, options);
  }

  /** Actively close all managed sessions (called when Host daemon stops). */
  close(): void {
    this.#closed = true;
    this.reset();
  }

  /** Clear existing sessions and identity locks so future connections can re-establish from new sources (called on core selection switch). */
  reset(): void {
    const closing: CoreRpcSession[] = [];
    for (const entry of this.#pool.entries.values()) {
      this.#clearReconnectTimer(entry);
      if (entry.session) closing.push(entry.session);
      entry.session = undefined;
      entry.connecting = undefined;
    }
    this.#pool.entries.clear();
    for (const session of closing) {
      session.close("Core sessions reset.");
    }
  }

  #powerHost(): CorePowerHost {
    return {
      isClosed: () => this.#closed,
      suspended: () => this.#suspended,
      setSuspended: (value) => {
        this.#suspended = value;
      },
      entries: () => this.#pool.entries.values(),
      clearReconnectTimer: (entry) => this.#clearReconnectTimer(entry),
      emitDiagnostic: (event) => this.#emitDiagnostic(event),
      attemptReconnect: (entry, countAttempt) => this.#attemptReconnect(entry, countAttempt),
    };
  }

  #directoryHost(): DirectoryReadHost {
    return {
      directoryTimeoutMs: this.#directoryTimeoutMs,
      ensureEntry: (path) => this.#pool.ensureEntry(path),
      ensureSession: (entry, signal) => this.#ensureSession(entry, signal),
      now: () => this.#now(),
      cachedFor: (entry, coreId, finished) => this.#pool.cachedFor(entry, coreId, finished),
      emitDiagnostic: (event) => this.#emitDiagnostic(event),
      emitStatusChanged: (entry, precomputed) => this.#pool.emitStatusChanged(entry, precomputed),
      toStatus: (entry) => this.#pool.toStatus(entry),
      scheduleReconnect: (entry) => this.#scheduleReconnect(entry),
      isClosed: () => this.#closed,
    };
  }

  #eventHost(): CoreEventHandlerHost {
    return {
      isClosed: () => this.#closed,
      isCurrent: (entry) => this.#pool.entries.get(entry.path) === entry,
      suspended: () => this.#suspended,
      emitDiagnostic: (event) => this.#emitDiagnostic(event),
      emitStatusChanged: (entry) => this.#pool.emitStatusChanged(entry),
      clearReconnectTimer: (entry) => this.#clearReconnectTimer(entry),
      scheduleReconnect: (entry) => this.#scheduleReconnect(entry),
      handleIdentityChanged: (entry, error) => this.#handleIdentityChanged(entry, error),
      onIdentityChanged: (event) => this.#onIdentityChanged?.(event),
    };
  }

  async #ensureSession(entry: ManagedCoreEntry, signal?: AbortSignal): Promise<CoreRpcSession> {
    if (this.#closed) {
      throw new CoreSessionError("stream", "closed", {
        message: "Local core session manager is closed.",
      });
    }
    if (entry.identityLocked) {
      throw new CoreIdentityChangedError({
        ...(entry.expectedCoreId && { expectedCoreId: entry.expectedCoreId }),
      });
    }
    if (entry.session && entry.session.state === "open") {
      return entry.session;
    }
    if (!entry.connecting) {
      this.#clearReconnectTimer(entry);
      entry.nextRetryAt = null;
      const wasLost = entry.hadConnected;
      const attempt = entry.attempt;
      const nextGeneration = entry.generation + 1;
      const startedAt = this.#now();
      entry.state = wasLost ? "reconnecting" : "connecting";

      const connecting = CoreRpcSession.connect(entry.path, {
        ...(signal && { signal }),
        ...(entry.expectedCoreId && { expectedCoreId: entry.expectedCoreId }),
        generation: nextGeneration,
        idleHeartbeatMs: this.#idleHeartbeatMs,
        probeTimeoutMs: this.#probeTimeoutMs,
        onHeartbeat: (event) => handleHeartbeat(this.#eventHost(), entry, event),
      })
        .then((session) => {
          if (entry.connecting === connecting) entry.connecting = undefined;
          if (this.#closed || this.#pool.entries.get(entry.path) !== entry) {
            session.close("Manager closed or replaced during connect.");
            throw new CoreSessionError("stream", "closed");
          }
          const durationMs = this.#now() - startedAt;
          entry.expectedCoreId = session.coreId;
          entry.identityLocked = false;
          entry.session = session;
          entry.generation = nextGeneration;
          entry.hadConnected = true;
          entry.state = "connected";
          entry.attempt = 0;
          entry.nextRetryAt = null;
          entry.lastErrorStage = null;
          entry.lastErrorCode = null;
          if (wasLost) {
            entry.lastRecoveredAt = this.#now();
          }
          if (this.#suspended) {
            session.pauseHeartbeat();
          }
          this.#emitDiagnostic({
            kind: "connected",
            scope: "local_core",
            stage: wasLost ? "connect" : "handshake",
            code: "ok",
            outcome: wasLost ? "recovered" : "ok",
            sockets: [entry.path],
            durationMs,
            ...(wasLost && attempt > 0 && { attempt }),
            generation: nextGeneration,
          });
          session.addCloseListener((closeError) => {
            handleSessionClose(this.#eventHost(), entry, session, closeError);
          });
          const status = this.#pool.toStatus(entry);
          this.#pool.emitStatusChanged(entry, status);
          for (const listener of this.#sessionOpenedListeners) {
            listener({
              path: entry.path,
              session,
              generation: nextGeneration,
              recovered: wasLost,
              status,
            });
          }
          return session;
        })
        .catch((error: unknown) => {
          if (entry.connecting === connecting) entry.connecting = undefined;
          const durationMs = this.#now() - startedAt;
          if (this.#closed || this.#pool.entries.get(entry.path) !== entry) {
            throw error;
          }
          if (error instanceof CoreIdentityChangedError) {
            handleIdentityChanged(this.#eventHost(), entry, error);
            throw error;
          }
          if (entry.session === undefined) {
            const stage = error instanceof CoreSessionError ? error.stage : ("connect" as const);
            const code = error instanceof CoreSessionError ? error.code : "connect_failed";
            entry.lastErrorStage = stage;
            entry.lastErrorCode = code;
            if (!this.#suspended) {
              this.#emitDiagnostic({
                kind: "unreachable",
                scope: "local_core",
                stage: stage === "stream" ? "close" : stage,
                code,
                outcome: "failed",
                sockets: [entry.path],
                durationMs:
                  error instanceof CoreSessionError && error.durationMs !== undefined
                    ? error.durationMs
                    : durationMs,
                ...(attempt > 0 && { attempt }),
                generation: entry.generation,
              });
              if (entry.hadConnected) {
                this.#scheduleReconnect(entry);
              } else {
                entry.state = "unreachable";
                this.#pool.emitStatusChanged(entry);
              }
            }
          }
          throw error;
        })
        .finally(() => {
          if (entry.connecting === connecting) entry.connecting = undefined;
        });
      entry.connecting = connecting;
    }
    return entry.connecting;
  }

  #handleIdentityChanged(entry: ManagedCoreEntry, error: CoreIdentityChangedError): void {
    handleIdentityChanged(this.#eventHost(), entry, error);
  }

  #scheduleReconnect(entry: ManagedCoreEntry): void {
    if (this.#closed || this.#suspended || entry.identityLocked || entry.session) return;
    entry.state = "reconnecting";
    if (entry.reconnectTimer || entry.connecting) return;

    const delay = computeReconnectDelay(entry.attempt, {
      baseDelayMs: this.#reconnectBaseDelayMs,
      maxDelayMs: this.#reconnectMaxDelayMs,
      jitterRatio: this.#reconnectJitterRatio,
      ...(this.#random && { random: this.#random }),
    });
    entry.nextRetryAt = this.#now() + delay;
    this.#pool.emitStatusChanged(entry);
    entry.reconnectTimer = setTimeout(() => {
      entry.reconnectTimer = undefined;
      if (this.#closed || this.#suspended || entry.identityLocked || entry.session) return;
      void this.#attemptReconnect(entry, true);
    }, delay);
  }

  async #attemptReconnect(entry: ManagedCoreEntry, countAttempt: boolean): Promise<void> {
    if (this.#closed || this.#suspended || entry.identityLocked || entry.session) return;
    if (countAttempt) {
      entry.attempt += 1;
      entry.nextRetryAt = null;
      this.#pool.emitStatusChanged(entry);
    }
    try {
      await this.#ensureSession(entry);
    } catch {
      // Failure state, diagnostics, and next backoff are handled uniformly in #ensureSession.
    }
  }

  #clearReconnectTimer(entry: ManagedCoreEntry): void {
    if (entry.reconnectTimer) {
      clearTimeout(entry.reconnectTimer);
      entry.reconnectTimer = undefined;
    }
  }

  #emitDiagnostic(event: CoreLogRecordInput): void {
    this.#onDiagnostic?.(event);
  }
}
