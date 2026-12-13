import {
  CoreRpcError,
  CoreSessionError,
  DEFAULT_RPC_TIMEOUT_MS,
  readSessionMachines,
  type CoreRpcSession,
} from "@sigo/hc-rpc";

import type { CoreMachine, MachineTargetStatus } from "../contract.ts";
import type { CoreLogRecordInput } from "./core-log.ts";
import type { EnvironmentProjection } from "./environment-projection.ts";
import type { LocalCoreSessionManager } from "./local-core-manager.ts";
import { reconcileMachines, type MachineReconcileHost } from "./machine-target-reconcile.ts";
import {
  DEFAULT_MACHINE_RECHECK_MS,
  isUnsupportedMachineListError,
  parseMachineListReply,
  readEnvNonNegativeInt,
  statusesForHost,
  toMachineStatus,
  toProjectedCoreMachine,
  type HostSchedule,
  type MachineIdentityMismatchEvent,
  type MachineSyncReason,
  type MachineTargetProjectionOptions,
} from "./machine-target-types.ts";

export {
  DEFAULT_MACHINE_RECHECK_MS,
  type MachineIdentityMismatchEvent,
  type MachineSyncReason,
  type MachineTargetProjectionOptions,
} from "./machine-target-types.ts";

/**
 * Machine target shared scheduler and permanent identity verification projection (SIGO-259):
 * - Schedules `machine.list` through the host local core's shared `CoreRpcSession` (coalescing initial, resync,
 *   `missed`, recovery, and low-frequency rechecks in flight).
 * - Maintains isolated connection state, freshness, and recovery generation per Machine target so single-target
 *   failures never pollute the host local core or other healthy targets.
 * - Verifies permanent `machine.id` per `(host core, machine.name)`: when the same address/name returns a different
 *   permanent ID, locks the old target as `identity_mismatch`, blocks its prefix events and Terminal routing, and never binds to the new core.
 */
export class MachineTargetProjection {
  readonly #manager: LocalCoreSessionManager;
  readonly #projection: EnvironmentProjection;
  readonly #recheckIntervalMs: number;
  readonly #rpcTimeoutMs: number;
  readonly #now: () => number;
  readonly #onDiagnostic: ((event: CoreLogRecordInput) => void) | undefined;
  readonly #onIdentityMismatch: ((event: MachineIdentityMismatchEvent) => void) | undefined;
  readonly #hosts = new Map<string, HostSchedule>();
  readonly #unwatchStatus: () => void;
  readonly #unwatchHostSync: () => void;

  #closed = false;

  constructor(options: MachineTargetProjectionOptions) {
    this.#manager = options.manager;
    this.#projection = options.projection;
    this.#recheckIntervalMs =
      options.recheckIntervalMs ??
      readEnvNonNegativeInt("SIGO_MACHINE_RECHECK_MS") ??
      DEFAULT_MACHINE_RECHECK_MS;
    this.#rpcTimeoutMs = options.rpcTimeoutMs ?? DEFAULT_RPC_TIMEOUT_MS;
    this.#now = options.now ?? Date.now;
    this.#onDiagnostic = options.onDiagnostic;
    this.#onIdentityMismatch = options.onIdentityMismatch;

    this.#unwatchStatus = this.#manager.onStatusChanged((event) => {
      if (this.#closed) return;
      const host = this.#hosts.get(event.path);
      if (!host) return;
      if (event.status.state !== "connected") {
        this.#stopRecheckTimer(host);
      } else {
        this.#ensureRecheckTimer(host);
      }
    });

    this.#unwatchHostSync = this.#projection.onHostSync((event) => {
      if (this.#closed) return;
      if (event.fallbackMachines) {
        this.reconcileFallback(event.path, event.coreId, event.fallbackMachines);
        return;
      }
      void this.syncHost(event.path, event.reason).catch(() => {
        // Scheduler already handles single-target / machine-list non-fatal degradation internally.
      });
    });
  }

  /** Schedule one `machine.list` on the specified host local core (coalesced in flight per host to avoid bursts). */
  async syncHost(
    path: string,
    reason: MachineSyncReason,
    signal?: AbortSignal,
  ): Promise<readonly MachineTargetStatus[]> {
    if (this.#closed) return [];
    const session = this.#manager.getOpenSession(path);
    if (!session) return [];

    const host = this.#ensureHost(path, session);
    if (!host.supportsMachineList && reason !== "refresh") {
      return this.statusesForHost(path);
    }

    if (host.inflight) {
      // In-flight coalescing: remember one queued reason to realign state once the current request finishes.
      host.queuedReason = reason;
      await host.inflight;
      return this.statusesForHost(path);
    }

    const run = this.#executeSync(host, session, reason, signal);
    host.inflight = run;
    try {
      await run;
    } finally {
      if (host.inflight === run) host.inflight = undefined;
    }

    if (!this.#closed && host.queuedReason && this.#hosts.get(path) === host) {
      const nextReason = host.queuedReason;
      host.queuedReason = undefined;
      if (this.#manager.getOpenSession(path) === session && session.state === "open") {
        await this.syncHost(path, nextReason, signal);
      }
    }
    return this.statusesForHost(path);
  }

  /**
   * Compatibility path for older cores lacking `machine.list` or `terminal.list` backfill results:
   * merges into the shared projection through the same permanent identity check and per-target state machine.
   */
  reconcileFallback(
    path: string,
    localCoreId: string,
    machines: readonly CoreMachine[],
  ): readonly MachineTargetStatus[] {
    if (this.#closed) return [];
    const session = this.#manager.getOpenSession(path);
    const host = this.#ensureHostById(path, localCoreId, session?.generation ?? 0);
    return this.#reconcile(host, machines, "resync");
  }

  /** Read all currently projected Machine target statuses for a host core. */
  statusesForHost(path: string): MachineTargetStatus[] {
    const host = this.#hosts.get(path);
    return host ? statusesForHost(host) : [];
  }

  /** Read all currently projected Machine target statuses across all host cores. */
  allStatuses(): MachineTargetStatus[] {
    const result: MachineTargetStatus[] = [];
    for (const host of this.#hosts.values()) {
      for (const record of host.trackedById.values()) {
        result.push(toMachineStatus(host.coreId, record));
      }
    }
    return result;
  }

  /** Clear all host schedules, timers, and identity bindings (called when switching core selection). */
  reset(): void {
    for (const host of this.#hosts.values()) {
      this.#stopRecheckTimer(host);
    }
    this.#hosts.clear();
  }

  /** Stop scheduler and release all listeners and timers. */
  close(): void {
    this.#closed = true;
    this.#unwatchStatus();
    this.#unwatchHostSync();
    this.reset();
  }

  #ensureHost(path: string, session: CoreRpcSession): HostSchedule {
    const existing = this.#hosts.get(path);
    if (existing) {
      if (existing.coreId !== session.coreId) {
        // Host local core changed permanent identity (after explicit reset): rebuild table.
        this.#stopRecheckTimer(existing);
        this.#hosts.delete(path);
      } else {
        if (existing.sessionGeneration !== session.generation) {
          existing.sessionGeneration = session.generation;
          existing.supportsMachineList = true;
        }
        this.#ensureRecheckTimer(existing);
        return existing;
      }
    }
    const created: HostSchedule = {
      path,
      coreId: session.coreId,
      sessionGeneration: session.generation,
      supportsMachineList: true,
      inflight: undefined,
      queuedReason: undefined,
      recheckTimer: undefined,
      nameBindings: new Map(),
      trackedById: new Map(),
      blockedNames: new Set(),
    };
    this.#hosts.set(path, created);
    this.#ensureRecheckTimer(created);
    return created;
  }

  #ensureHostById(path: string, coreId: string, sessionGeneration: number): HostSchedule {
    const existing = this.#hosts.get(path);
    if (existing && existing.coreId === coreId) {
      return existing;
    }
    if (existing) {
      this.#stopRecheckTimer(existing);
    }
    const created: HostSchedule = {
      path,
      coreId,
      sessionGeneration,
      supportsMachineList: true,
      inflight: undefined,
      queuedReason: undefined,
      recheckTimer: undefined,
      nameBindings: new Map(),
      trackedById: new Map(),
      blockedNames: new Set(),
    };
    this.#hosts.set(path, created);
    return created;
  }

  #ensureRecheckTimer(host: HostSchedule): void {
    if (this.#closed || this.#recheckIntervalMs <= 0 || host.recheckTimer) return;
    host.recheckTimer = setInterval(() => {
      if (this.#closed || this.#hosts.get(host.path) !== host) return;
      const open = this.#manager.getOpenSession(host.path);
      if (!open || open.state !== "open" || !host.supportsMachineList) return;
      void this.syncHost(host.path, "recheck").catch(() => undefined);
    }, this.#recheckIntervalMs);
  }

  #stopRecheckTimer(host: HostSchedule): void {
    if (host.recheckTimer) {
      clearInterval(host.recheckTimer);
      host.recheckTimer = undefined;
    }
  }

  async #executeSync(
    host: HostSchedule,
    session: CoreRpcSession,
    reason: MachineSyncReason,
    signal?: AbortSignal,
  ): Promise<void> {
    const startedAt = this.#now();
    try {
      const reply = await readSessionMachines(session, {
        timeoutMs: this.#rpcTimeoutMs,
        ...(signal && { signal }),
      });
      if (
        this.#closed ||
        this.#hosts.get(host.path) !== host ||
        this.#manager.getOpenSession(host.path) !== session ||
        session.state !== "open"
      ) {
        return;
      }
      const machines = parseMachineListReply(reply);
      if (!machines) return;
      this.#reconcile(host, machines, reason);
    } catch (error) {
      if (signal?.aborted || this.#closed || this.#hosts.get(host.path) !== host) return;
      if (isUnsupportedMachineListError(error)) {
        host.supportsMachineList = false;
        return;
      }
      // A single `machine.list` failure never marks the host local core unreachable; only mark managed Machine targets stale.
      if (session.state === "open") {
        const durationMs =
          error instanceof CoreSessionError && error.durationMs !== undefined
            ? error.durationMs
            : this.#now() - startedAt;
        const code =
          error instanceof CoreSessionError
            ? error.code
            : error instanceof CoreRpcError && typeof error.kind === "string"
              ? error.kind
              : "machine_list_failed";
        this.#onDiagnostic?.({
          kind: "degraded",
          scope: "machine_target",
          stage: "rpc",
          code,
          outcome: "stale",
          sockets: [host.path],
          durationMs,
          generation: session.generation,
        });
        this.#markAllMachinesStale(host);
      }
    }
  }

  #markAllMachinesStale(host: HostSchedule): void {
    if (host.trackedById.size === 0) return;
    let changed = false;
    for (const record of host.trackedById.values()) {
      if (record.freshness !== "stale") {
        record.freshness = "stale";
        changed = true;
      }
    }
    if (changed) {
      this.#pushToProjection(host, []);
    }
  }

  #reconcile(
    host: HostSchedule,
    incoming: readonly CoreMachine[],
    reason: MachineSyncReason,
  ): MachineTargetStatus[] {
    return reconcileMachines(this.#reconcileHost(), host, incoming, reason);
  }

  #reconcileHost(): MachineReconcileHost {
    return {
      now: () => this.#now(),
      emitDiagnostic: (event) => this.#onDiagnostic?.(event),
      identityMismatch: (event) => this.#onIdentityMismatch?.(event),
      pushToProjection: (host, recoveredIds) => this.#pushToProjection(host, recoveredIds),
      syncHostTerminals: (path) => this.#projection.syncHostTerminals(path),
    };
  }

  #pushToProjection(host: HostSchedule, recoveredIds: readonly string[]): void {
    const machines: CoreMachine[] = [];
    const statuses = new Map<string, MachineTargetStatus>();
    for (const record of host.trackedById.values()) {
      if (record.identityLocked) {
        machines.push(toProjectedCoreMachine(record));
      } else {
        for (const entry of record.entries) {
          machines.push(entry);
        }
      }
      statuses.set(record.id, toMachineStatus(host.coreId, record));
    }
    this.#projection.updateMachines(host.coreId, machines, statuses, {
      blockedNames: host.blockedNames,
      recoveredIds,
    });
  }
}
