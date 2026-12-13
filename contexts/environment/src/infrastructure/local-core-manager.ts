import {
  computeReconnectDelay,
  CoreIdentityChangedError,
  CoreRpcError,
  CoreRpcSession,
  CoreSessionError,
  DEFAULT_IDLE_HEARTBEAT_MS,
  DEFAULT_PROBE_TIMEOUT_MS,
  DEFAULT_RECONNECT_BASE_DELAY_MS,
  DEFAULT_RECONNECT_JITTER_RATIO,
  DEFAULT_RECONNECT_MAX_DELAY_MS,
  DEFAULT_RPC_TIMEOUT_MS,
  isCoreRpcTimeout,
  readSessionDirectory,
  type CoreHeartbeatEvent,
  type CoreSessionErrorStage,
} from "@sigo/hc-rpc";

import type {
  CorePowerEventKind,
  DirectoryFreshness,
  LocalCoreConnectionState,
  LocalCoreStatus,
} from "../contract.ts";
import type { CoreLogRecordInput } from "./core-log.ts";

export interface CoreIdentityChangedEvent {
  readonly path: string;
  readonly expectedCoreId: string;
  readonly actualCoreId: string | undefined;
  readonly generation: number;
}

export interface LocalCoreSessionOpenedEvent {
  readonly path: string;
  readonly session: CoreRpcSession;
  readonly generation: number;
  readonly recovered: boolean;
  readonly status: LocalCoreStatus;
}

export interface LocalCoreStatusChangedEvent {
  readonly path: string;
  readonly coreId: string | undefined;
  readonly status: LocalCoreStatus;
}

export interface LocalCoreManagerOptions {
  /** Single RPC timeout for directory read (`terminal.list`), defaults to 3000ms. */
  directoryTimeoutMs?: number;
  /** Inactivity duration before triggering an independent active probe (ms), defaults to 15000ms. */
  idleHeartbeatMs?: number;
  /** Independent active probe timeout (ms), defaults to 2000ms. */
  probeTimeoutMs?: number;
  /** Exponential backoff base delay for reconnects (ms), defaults to 1000ms. */
  reconnectBaseDelayMs?: number;
  /** Exponential backoff cap for reconnects (ms), defaults to 30000ms. */
  reconnectMaxDelayMs?: number;
  /** Reconnect backoff jitter ratio (0 to 1), defaults to 0.25. */
  reconnectJitterRatio?: number;
  /** Injectable PRNG (for unit tests). */
  random?: () => number;
  /** Injectable clock (for unit tests). */
  now?: () => number;
  /** Structured connection diagnostic callback (wired by Host daemon to `CoreLog.record`). */
  onDiagnostic?: (event: CoreLogRecordInput) => void;
  /** Notification callback when reconnect or probe detects a permanent `core.id` change. */
  onIdentityChanged?: (event: CoreIdentityChangedEvent) => void;
}

export interface ManagedDirectorySnapshot {
  readonly path: string;
  readonly session: CoreRpcSession;
  readonly coreId: string;
  readonly coreName: string | null;
  readonly directory: unknown;
  readonly status: LocalCoreStatus;
}

interface CachedDirectory {
  readonly coreId: string;
  readonly coreName: string | null;
  readonly directory: unknown;
  readonly syncedAt: number;
}

interface ManagedCoreEntry {
  readonly path: string;
  session: CoreRpcSession | undefined;
  connecting: Promise<CoreRpcSession> | undefined;
  reconnectTimer: ReturnType<typeof setTimeout> | undefined;
  generation: number;
  expectedCoreId: string | undefined;
  identityLocked: boolean;
  hadConnected: boolean;
  state: LocalCoreConnectionState;
  freshness: DirectoryFreshness;
  attempt: number;
  nextRetryAt: number | null;
  lastRecoveredAt: number | null;
  lastDirectoryAll: CachedDirectory | undefined;
  lastDirectoryLive: CachedDirectory | undefined;
  lastProjectedAt: number | null;
  lastErrorStage: CoreSessionErrorStage | null;
  lastErrorCode: string | null;
}

function readEnvPositiveInt(name: string): number | undefined {
  const raw = process.env[name];
  if (!raw) return undefined;
  const parsed = Number(raw);
  if (!Number.isFinite(parsed) || parsed <= 0) return undefined;
  return Math.floor(parsed);
}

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
  readonly #entries = new Map<string, ManagedCoreEntry>();
  readonly #sessionOpenedListeners = new Set<(event: LocalCoreSessionOpenedEvent) => void>();
  readonly #statusChangedListeners = new Set<(event: LocalCoreStatusChangedEvent) => void>();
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
    this.#statusChangedListeners.add(listener);
    return () => {
      this.#statusChangedListeners.delete(listener);
    };
  }

  /** Ensure a long-lived `CoreRpcSession` is established for a local core socket (without calling `terminal.list`). */
  async ensureConnected(
    path: string,
    signal?: AbortSignal,
  ): Promise<{ session: CoreRpcSession; status: LocalCoreStatus }> {
    const entry = this.#ensureEntry(path);
    const session = await this.#ensureSession(entry, signal);
    return { session, status: this.#toStatus(entry) };
  }

  /** Get the currently open long-lived session for a socket without triggering a connection. */
  getOpenSession(path: string): CoreRpcSession | undefined {
    const entry = this.#entries.get(path);
    return entry?.session && entry.session.state === "open" ? entry.session : undefined;
  }

  /** Find an open long-lived session by permanent `coreId` (for shared projection addressing without relying on `terminal.list` cache). */
  getOpenSessionByCoreId(
    activePaths: readonly string[],
    coreId: string,
  ): { path: string; session: CoreRpcSession; status: LocalCoreStatus } | undefined {
    const allowed = new Set(activePaths);
    for (const [path, entry] of this.#entries) {
      if (!allowed.has(path)) continue;
      const session = entry.session;
      if (!session || session.state !== "open" || session.coreId !== coreId) continue;
      return { path, session, status: this.#toStatus(entry) };
    }
    return undefined;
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
    const entry = this.#entries.get(path);
    if (!entry) return undefined;
    entry.freshness = freshness;
    if (options.syncedAt !== undefined) {
      entry.lastProjectedAt = options.syncedAt;
    }
    if (options.errorStage !== undefined) {
      entry.lastErrorStage = options.errorStage;
    }
    if (options.errorCode !== undefined) {
      entry.lastErrorCode = options.errorCode;
    }
    const status = this.#toStatus(entry);
    this.#emitStatusChanged(entry, status);
    return status;
  }

  /** Read the current managed session status summary for a socket. */
  status(path: string): LocalCoreStatus | undefined {
    const entry = this.#entries.get(path);
    return entry ? this.#toStatus(entry) : undefined;
  }

  /** List status summaries for all managed sockets. */
  statuses(): ReadonlyMap<string, LocalCoreStatus> {
    const result = new Map<string, LocalCoreStatus>();
    for (const [path, entry] of this.#entries) {
      result.set(path, this.#toStatus(entry));
    }
    return result;
  }

  /** Remove old socket sessions no longer present in the active source list. */
  prune(activePaths: readonly string[]): void {
    const keep = new Set(activePaths);
    for (const [path, entry] of this.#entries) {
      if (keep.has(path)) continue;
      this.#clearReconnectTimer(entry);
      const session = entry.session;
      entry.session = undefined;
      this.#entries.delete(path);
      session?.close("Core socket removed from active sources.");
    }
  }

  /**
   * Handle system suspend/resume power events reported by the desktop main process:
   * - `suspend`: pause all heartbeats and backoff timers without counting consecutive failures.
   * - `resume`: clear sleep backoff penalties and immediately probe all managed local core sessions.
   */
  async notifyPower(
    event: CorePowerEventKind,
    _at: number = this.#now(),
  ): Promise<"suspended" | "probing" | "idle"> {
    if (this.#closed) return "idle";
    const activeSockets = [...this.#entries.keys()];
    if (event === "suspend") {
      this.#suspended = true;
      for (const entry of this.#entries.values()) {
        this.#clearReconnectTimer(entry);
        entry.nextRetryAt = null;
        entry.session?.pauseHeartbeat();
      }
      if (activeSockets.length > 0) {
        this.#emitDiagnostic({
          kind: "degraded",
          scope: "local_core",
          stage: "heartbeat",
          code: "power_suspend",
          outcome: "suspended",
          sockets: activeSockets,
        });
      }
      return "suspended";
    }

    this.#suspended = false;
    if (activeSockets.length === 0) return "idle";

    this.#emitDiagnostic({
      kind: "degraded",
      scope: "local_core",
      stage: "heartbeat",
      code: "power_resume",
      outcome: "probing",
      sockets: activeSockets,
    });

    await Promise.allSettled(
      [...this.#entries.values()].map(async (entry) => {
        if (entry.identityLocked) return;
        const session = entry.session;
        if (session && session.state === "open") {
          const alive = await session.resumeHeartbeat({ probe: true });
          if (alive || entry.identityLocked || this.#suspended || this.#closed) return;
        }
        // Session already disconnected or probe failed on wake: clear pre-sleep failure penalty and immediately recheck/reconnect.
        this.#clearReconnectTimer(entry);
        entry.attempt = 0;
        entry.nextRetryAt = null;
        await this.#attemptReconnect(entry, false);
      }),
    );

    return "probing";
  }

  /** Get an open, live long-lived session and latest cached snapshot for a socket without issuing `terminal.list`. */
  getOpenByCoreId(
    activePaths: readonly string[],
    coreId: string,
  ): ManagedDirectorySnapshot | undefined {
    const allowed = new Set(activePaths);
    for (const [path, entry] of this.#entries) {
      if (!allowed.has(path)) continue;
      const session = entry.session;
      if (!session || session.state !== "open" || session.coreId !== coreId) continue;
      const cached = this.#cachedFor(entry, session.coreId, true);
      if (!cached) continue;
      return {
        path,
        session,
        coreId: session.coreId,
        coreName: session.coreName,
        directory: cached.directory,
        status: this.#toStatus(entry),
      };
    }
    return undefined;
  }

  /** List open local sessions with cached snapshots across active sockets (used to find remote Machine targets without blocking on slow directories). */
  listOpenSnapshots(activePaths: readonly string[]): ManagedDirectorySnapshot[] {
    const allowed = new Set(activePaths);
    const snapshots: ManagedDirectorySnapshot[] = [];
    for (const [path, entry] of this.#entries) {
      if (!allowed.has(path)) continue;
      const session = entry.session;
      if (!session || session.state !== "open") continue;
      const cached = this.#cachedFor(entry, session.coreId, true);
      if (!cached) continue;
      snapshots.push({
        path,
        session,
        coreId: session.coreId,
        coreName: session.coreName,
        directory: cached.directory,
        status: this.#toStatus(entry),
      });
    }
    return snapshots;
  }

  /**
   * Read a single local core's directory via its long-lived session.
   * On a single `terminal.list` timeout or transient RPC failure when heartbeat/active probe confirms the core is still
   * alive, returns the cached snapshot with `freshness: "stale"`.
   */
  async readDirectory(
    path: string,
    options: { signal?: AbortSignal; finished?: boolean } = {},
  ): Promise<ManagedDirectorySnapshot> {
    const entry = this.#ensureEntry(path);
    const session = await this.#ensureSession(entry, options.signal);
    const sessionGeneration = session.generation;
    const callStartedAt = this.#now();
    const finished = options.finished ?? false;
    try {
      const directory = await readSessionDirectory(session, {
        finished,
        timeoutMs: this.#directoryTimeoutMs,
        ...(options.signal && { signal: options.signal }),
      });
      // Reject replies from superseded generations so a newer session cannot be overwritten.
      if (entry.session !== session || entry.generation !== sessionGeneration) {
        throw new CoreSessionError("stream", "closed", {
          method: "terminal.list",
          message: "Stale directory reply from superseded core session generation.",
        });
      }
      const syncedAt = this.#now();
      const snapshot: CachedDirectory = {
        coreId: session.coreId,
        coreName: session.coreName,
        directory,
        syncedAt,
      };
      if (finished) entry.lastDirectoryAll = snapshot;
      else entry.lastDirectoryLive = snapshot;
      entry.state = "connected";
      entry.freshness = "fresh";
      entry.lastErrorStage = null;
      entry.lastErrorCode = null;
      const status = this.#toStatus(entry);
      this.#emitStatusChanged(entry, status);
      return {
        path,
        session,
        coreId: session.coreId,
        coreName: session.coreName,
        directory,
        status,
      };
    } catch (error) {
      if (options.signal?.aborted) throw error;
      if (entry.session !== session && entry.generation !== sessionGeneration) {
        throw error;
      }

      const cached = this.#cachedFor(entry, session.coreId, finished);
      const transientRpcFailure = isCoreRpcTimeout(error) || error instanceof CoreRpcError;

      if (transientRpcFailure && session.state === "open" && cached) {
        const durationMs =
          error instanceof CoreSessionError && error.durationMs !== undefined
            ? error.durationMs
            : this.#now() - callStartedAt;
        const code =
          error instanceof CoreSessionError
            ? error.code
            : typeof error.kind === "string"
              ? error.kind
              : "rpc_error";
        this.#emitDiagnostic({
          kind: "degraded",
          scope: "local_core",
          stage: "rpc",
          code,
          outcome: "stale",
          sockets: [path],
          durationMs,
          generation: sessionGeneration,
        });

        const alive = await this.#verifySessionAlive(session, callStartedAt, options.signal);
        if (alive && entry.session === session && session.state === "open") {
          entry.state = "connected";
          entry.freshness = "stale";
          entry.lastErrorStage = error instanceof CoreSessionError ? error.stage : "rpc";
          entry.lastErrorCode = code;
          const status = this.#toStatus(entry);
          this.#emitStatusChanged(entry, status);
          return {
            path,
            session,
            coreId: session.coreId,
            coreName: session.coreName,
            directory: cached.directory,
            status,
          };
        }
      }

      // Non-transient RPC failure or active probe confirmed unreachable: reclaim broken session and enter reconnect state machine.
      if (session.state === "open" && !transientRpcFailure) {
        session.close("Directory read failed on core session.");
      }
      if (entry.session === session && session.state === "closed") {
        entry.session = undefined;
      }
      if (session.state === "closed" && !entry.identityLocked) {
        if (error instanceof CoreSessionError) {
          entry.lastErrorStage = error.stage;
          entry.lastErrorCode = error.code;
        }
        if (entry.hadConnected && !this.#closed) {
          this.#scheduleReconnect(entry);
        } else {
          entry.state = "unreachable";
          this.#emitStatusChanged(entry);
        }
      }
      throw error;
    }
  }

  /** Actively close all managed sessions (called when Host daemon stops). */
  close(): void {
    this.#closed = true;
    this.reset();
  }

  /** Clear existing sessions and identity locks so future connections can re-establish from new sources (called on core selection switch). */
  reset(): void {
    const closing: CoreRpcSession[] = [];
    for (const entry of this.#entries.values()) {
      this.#clearReconnectTimer(entry);
      if (entry.session) closing.push(entry.session);
      entry.session = undefined;
      entry.connecting = undefined;
    }
    this.#entries.clear();
    for (const session of closing) {
      session.close("Core sessions reset.");
    }
  }

  #ensureEntry(path: string): ManagedCoreEntry {
    let entry = this.#entries.get(path);
    if (!entry) {
      entry = {
        path,
        session: undefined,
        connecting: undefined,
        reconnectTimer: undefined,
        generation: 0,
        expectedCoreId: undefined,
        identityLocked: false,
        hadConnected: false,
        state: "connecting",
        freshness: "syncing",
        attempt: 0,
        nextRetryAt: null,
        lastRecoveredAt: null,
        lastDirectoryAll: undefined,
        lastDirectoryLive: undefined,
        lastProjectedAt: null,
        lastErrorStage: null,
        lastErrorCode: null,
      };
      this.#entries.set(path, entry);
    }
    return entry;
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
        onHeartbeat: (event) => this.#handleHeartbeat(entry, event),
      })
        .then((session) => {
          if (entry.connecting === connecting) entry.connecting = undefined;
          if (this.#closed || this.#entries.get(entry.path) !== entry) {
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
            this.#handleSessionClose(entry, session, closeError);
          });
          const status = this.#toStatus(entry);
          this.#emitStatusChanged(entry, status);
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
          if (this.#closed || this.#entries.get(entry.path) !== entry) {
            throw error;
          }
          if (error instanceof CoreIdentityChangedError) {
            this.#handleIdentityChanged(entry, error);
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
                this.#emitStatusChanged(entry);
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

  async #verifySessionAlive(
    session: CoreRpcSession,
    sinceAt: number,
    signal?: AbortSignal,
  ): Promise<boolean> {
    // Other replies or notifications on the same session during a slow RPC prove the core process is still alive.
    if (session.lastActivityAt > sinceAt && session.state === "open") {
      return true;
    }
    try {
      await session.probeNow("manual", signal);
      return session.state === "open";
    } catch (error) {
      if (signal?.aborted) throw error;
      return false;
    }
  }

  #handleHeartbeat(entry: ManagedCoreEntry, event: CoreHeartbeatEvent): void {
    if (this.#closed || this.#entries.get(entry.path) !== entry) return;
    // Reject heartbeat events from prior generations.
    if (event.generation !== entry.generation) return;

    if (event.outcome === "ok") {
      if (event.trigger === "wake") {
        this.#emitDiagnostic({
          kind: "connected",
          scope: "local_core",
          stage: "heartbeat",
          code: "ok",
          outcome: "ok",
          sockets: [entry.path],
          durationMs: event.durationMs,
          generation: event.generation,
        });
      }
      return;
    }

    if (event.outcome === "identity_changed") {
      this.#handleIdentityChanged(
        entry,
        new CoreIdentityChangedError({
          ...(entry.expectedCoreId && { expectedCoreId: entry.expectedCoreId }),
        }),
      );
      return;
    }

    if (!this.#suspended) {
      this.#emitDiagnostic({
        kind: "unreachable",
        scope: "local_core",
        stage: "heartbeat",
        code: event.code ?? "timeout",
        outcome: "failed",
        sockets: [entry.path],
        durationMs: event.durationMs,
        generation: event.generation,
      });
    }
  }

  #handleSessionClose(
    entry: ManagedCoreEntry,
    session: CoreRpcSession,
    closeError: CoreSessionError,
  ): void {
    // Reject close callbacks from prior session generations.
    if (entry.session !== session) return;
    entry.session = undefined;
    if (this.#closed || this.#entries.get(entry.path) !== entry) return;

    if (closeError.stage === "identity" && closeError.code === "identity_changed") {
      const cause = closeError.cause;
      this.#handleIdentityChanged(
        entry,
        cause instanceof CoreIdentityChangedError
          ? cause
          : new CoreIdentityChangedError({
              ...(entry.expectedCoreId && { expectedCoreId: entry.expectedCoreId }),
            }),
      );
      return;
    }

    entry.lastErrorStage = closeError.stage;
    entry.lastErrorCode = closeError.code;

    if (closeError.stage === "stream") {
      this.#emitDiagnostic({
        kind: "unreachable",
        scope: "local_core",
        stage: "close",
        code: closeError.code,
        outcome: this.#suspended ? "suspended" : "reconnecting",
        sockets: [entry.path],
        generation: session.generation,
      });
    }

    if (this.#suspended) {
      // Disconnects during suspend do not count as consecutive failures or schedule backoff; recheck immediately on wake.
      entry.state = "reconnecting";
      entry.nextRetryAt = null;
      this.#emitStatusChanged(entry);
      return;
    }

    this.#scheduleReconnect(entry);
  }

  #handleIdentityChanged(entry: ManagedCoreEntry, error: CoreIdentityChangedError): void {
    const alreadyLocked = entry.identityLocked;
    this.#clearReconnectTimer(entry);
    entry.identityLocked = true;
    entry.session = undefined;
    entry.state = "unreachable";
    entry.nextRetryAt = null;
    entry.lastErrorStage = "identity";
    entry.lastErrorCode = "identity_changed";
    entry.lastDirectoryAll = undefined;
    entry.lastDirectoryLive = undefined;
    entry.lastProjectedAt = null;
    this.#emitStatusChanged(entry);
    if (alreadyLocked) return;

    this.#emitDiagnostic({
      kind: "unreachable",
      scope: "local_core",
      stage: "identity",
      code: "identity_changed",
      outcome: "identity_changed",
      sockets: [entry.path],
      generation: entry.generation,
    });
    if (entry.expectedCoreId) {
      this.#onIdentityChanged?.({
        path: entry.path,
        expectedCoreId: error.expectedCoreId ?? entry.expectedCoreId,
        actualCoreId: error.actualCoreId,
        generation: entry.generation,
      });
    }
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
    this.#emitStatusChanged(entry);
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
      this.#emitStatusChanged(entry);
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

  #toStatus(entry: ManagedCoreEntry): LocalCoreStatus {
    const latestSyncedAt = Math.max(
      entry.lastDirectoryAll?.syncedAt ?? -1,
      entry.lastDirectoryLive?.syncedAt ?? -1,
      entry.lastProjectedAt ?? -1,
    );
    return {
      state: entry.state,
      generation: entry.generation,
      freshness: entry.freshness,
      lastSyncedAt: latestSyncedAt >= 0 ? latestSyncedAt : null,
      lastErrorStage: entry.lastErrorStage,
      lastErrorCode: entry.lastErrorCode,
      attempt: entry.attempt,
      nextRetryAt: entry.nextRetryAt,
      suspended: this.#suspended,
      lastRecoveredAt: entry.lastRecoveredAt,
    };
  }

  #emitStatusChanged(entry: ManagedCoreEntry, precomputed?: LocalCoreStatus): void {
    if (this.#statusChangedListeners.size === 0) return;
    const status = precomputed ?? this.#toStatus(entry);
    const event: LocalCoreStatusChangedEvent = {
      path: entry.path,
      coreId: entry.session?.coreId ?? entry.expectedCoreId,
      status,
    };
    for (const listener of this.#statusChangedListeners) {
      listener(event);
    }
  }

  #emitDiagnostic(event: CoreLogRecordInput): void {
    this.#onDiagnostic?.(event);
  }

  #cachedFor(
    entry: ManagedCoreEntry,
    coreId: string,
    finished: boolean,
  ): CachedDirectory | undefined {
    const primary = finished ? entry.lastDirectoryAll : entry.lastDirectoryLive;
    if (primary && primary.coreId === coreId) return primary;
    const fallback = finished ? entry.lastDirectoryLive : entry.lastDirectoryAll;
    if (fallback && fallback.coreId === coreId) return fallback;
    return undefined;
  }
}
