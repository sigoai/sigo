import {
  CoreRpcError,
  CoreSessionError,
  DEFAULT_RPC_TIMEOUT_MS,
  readSessionMachines,
  type CoreRpcSession,
} from "@sigo/hc-rpc";
import { z } from "zod";

import {
  coreMachineSchema,
  normalizeMachineTargetState,
  type CoreMachine,
  type DirectoryFreshness,
  type MachineTargetConnectionState,
  type MachineTargetStatus,
} from "../contract.ts";
import type { CoreLogRecordInput } from "./core-log.ts";
import type { EnvironmentProjection } from "./environment-projection.ts";
import type { LocalCoreSessionManager } from "./local-core-manager.ts";

/** Default low-frequency recheck interval (ms) for Machine target states; runs only while the host core session is open. */
export const DEFAULT_MACHINE_RECHECK_MS = 30_000;

export type MachineSyncReason =
  | "initial"
  | "reconnect"
  | "missed"
  | "resync"
  | "recheck"
  | "event"
  | "refresh";

export interface MachineIdentityMismatchEvent {
  readonly path: string;
  readonly sourceCoreId: string;
  readonly machineName: string;
  readonly expectedId: string;
  readonly actualId: string;
  readonly at: number;
}

export interface MachineTargetProjectionOptions {
  manager: LocalCoreSessionManager;
  projection: EnvironmentProjection;
  /** Low-frequency recheck interval (ms), default 30000; 0 disables scheduled rechecks. Overridable via `SIGO_MACHINE_RECHECK_MS`. */
  recheckIntervalMs?: number;
  /** Single `machine.list` RPC timeout (ms), default 3000. */
  rpcTimeoutMs?: number;
  now?: () => number;
  onDiagnostic?: (event: CoreLogRecordInput) => void;
  onIdentityMismatch?: (event: MachineIdentityMismatchEvent) => void;
}

const machineListObjectSchema = z.object({
  machines: z.array(z.unknown()),
});

interface TrackedMachine {
  readonly id: string;
  name: string;
  state: MachineTargetConnectionState;
  rawState: string;
  freshness: DirectoryFreshness;
  since: number | null;
  why: string | null;
  host: string | null;
  version: string | null;
  generation: number;
  lastSyncedAt: number | null;
  identityLocked: boolean;
  expectedId: string | undefined;
  actualId: string | undefined;
  lastMachine: CoreMachine;
  /** All valid entries sharing this permanent ID (in discovery order), for directory projection to pick by terminal count. */
  entries: CoreMachine[];
}

interface HostSchedule {
  readonly path: string;
  coreId: string;
  sessionGeneration: number;
  supportsMachineList: boolean;
  inflight: Promise<void> | undefined;
  queuedReason: MachineSyncReason | undefined;
  recheckTimer: ReturnType<typeof setInterval> | undefined;
  /** Confirmed `machine.name -> permanentId` permanent identity bindings on this host core. */
  nameBindings: Map<string, string>;
  /** Managed Machine target states indexed by permanent `machine.id`. */
  trackedById: Map<string, TrackedMachine>;
  /** Blocked `machine.name` set due to permanent identity mismatch (excluded from old target directory and events). */
  blockedNames: Set<string>;
}

function readEnvNonNegativeInt(name: string): number | undefined {
  const raw = process.env[name];
  if (!raw) return undefined;
  const parsed = Number(raw);
  if (!Number.isFinite(parsed) || parsed < 0) return undefined;
  return Math.floor(parsed);
}

function parseMachineListReply(reply: unknown): CoreMachine[] | undefined {
  const rawItems = Array.isArray(reply)
    ? reply
    : machineListObjectSchema.safeParse(reply).data?.machines;
  if (!rawItems) return undefined;
  const parsed: CoreMachine[] = [];
  for (const item of rawItems) {
    const result = coreMachineSchema.safeParse(item);
    if (result.success) parsed.push(result.data);
  }
  return parsed;
}

function isUnsupportedMachineListError(error: unknown): boolean {
  if (error instanceof CoreRpcError) {
    return (
      error.kind === "method_not_found" ||
      error.kind === "unknown_method" ||
      error.kind === "unsupported"
    );
  }
  return (
    error instanceof CoreSessionError && error.stage === "rpc" && error.code === "protocol_error"
  );
}

function toMachineStatus(sourceCoreId: string, record: TrackedMachine): MachineTargetStatus {
  return {
    id: record.id,
    name: record.name,
    sourceCoreId,
    state: record.state,
    rawState: record.rawState,
    freshness: record.freshness,
    since: record.since,
    why: record.why,
    host: record.host,
    version: record.version,
    generation: record.generation,
    lastSyncedAt: record.lastSyncedAt,
    ...(record.expectedId !== undefined && { expectedId: record.expectedId }),
    ...(record.actualId !== undefined && { actualId: record.actualId }),
  };
}

function toProjectedCoreMachine(record: TrackedMachine): CoreMachine {
  return {
    ...record.lastMachine,
    id: record.id,
    name: record.name,
    state: record.identityLocked ? "identity_mismatch" : record.rawState,
    since_ms: record.since,
    why: record.why,
    host: record.host,
    version: record.version,
  };
}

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
    if (!host) return [];
    return [...host.trackedById.values()].map((record) => toMachineStatus(host.coreId, record));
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
    const now = this.#now();
    const valid = incoming.filter(
      (machine) => machine.name.length > 0 && !machine.name.includes("/"),
    );

    // When the same permanent ID appears via multiple entries, pick a representative (connected preferred).
    const groupedById = new Map<string, CoreMachine[]>();
    const mismatchedNames = new Set<string>();
    const mismatchEvents: MachineIdentityMismatchEvent[] = [];

    for (const machine of valid) {
      const boundId = host.nameBindings.get(machine.name);
      if (boundId !== undefined && boundId !== machine.id) {
        // Permanent identity verification failed: same-address/name Machine target returned a different permanent ID; refuse to bind old target to new core.
        mismatchedNames.add(machine.name);
        host.blockedNames.add(machine.name);
        const existing = host.trackedById.get(boundId);
        if (existing) {
          const firstMismatch = !existing.identityLocked || existing.actualId !== machine.id;
          existing.identityLocked = true;
          existing.state = "identity_mismatch";
          existing.rawState = "identity_mismatch";
          existing.freshness = "stale";
          existing.since = existing.since ?? now;
          existing.why =
            "Remote machine permanent identity changed; refused to bind the new core at the same address.";
          existing.expectedId = boundId;
          existing.actualId = machine.id;
          if (firstMismatch) {
            this.#onDiagnostic?.({
              kind: "unreachable",
              scope: "machine_target",
              stage: "identity",
              code: "identity_changed",
              outcome: "identity_changed",
              sockets: [host.path],
              generation: host.sessionGeneration,
            });
            mismatchEvents.push({
              path: host.path,
              sourceCoreId: host.coreId,
              machineName: machine.name,
              expectedId: boundId,
              actualId: machine.id,
              at: now,
            });
          }
        }
        continue;
      }

      const list = groupedById.get(machine.id) ?? [];
      list.push(machine);
      groupedById.set(machine.id, list);
    }

    const recoveredIds: string[] = [];
    const seenIds = new Set<string>();

    for (const [id, entries] of groupedById) {
      seenIds.add(id);
      // Coalesce multiple entries sharing the same permanent ID: prefer a connected entry while preserving declaration order.
      const chosen = entries.find((item) => item.state === "connected") ?? entries[0]!;
      for (const entry of entries) {
        host.nameBindings.set(entry.name, id);
        if (!mismatchedNames.has(entry.name)) {
          host.blockedNames.delete(entry.name);
        }
      }

      const normalized = normalizeMachineTargetState(chosen.state);
      const existing = host.trackedById.get(id);

      if (!existing) {
        const record: TrackedMachine = {
          id,
          name: chosen.name,
          state: normalized,
          rawState: chosen.state,
          freshness: normalized === "connected" ? "fresh" : "stale",
          since: normalized === "connected" ? null : (chosen.since_ms ?? now),
          why: chosen.why,
          host: chosen.host,
          version: chosen.version,
          generation: normalized === "connected" ? 1 : 0,
          lastSyncedAt: normalized === "connected" ? now : null,
          identityLocked: false,
          expectedId: undefined,
          actualId: undefined,
          lastMachine: chosen,
          entries: [...entries],
        };
        host.trackedById.set(id, record);
        continue;
      }

      // Keep the old target locked if its same-address entry just hit identity mismatch and no healthy entry exists; never recover it.
      if (existing.identityLocked && mismatchedNames.has(existing.name)) {
        continue;
      }

      const previousState = existing.state;
      const recovered = previousState !== "connected" && normalized === "connected";
      const dropped = previousState === "connected" && normalized !== "connected";

      existing.name = chosen.name;
      existing.state = normalized;
      existing.rawState = chosen.state;
      existing.host = chosen.host;
      existing.version = chosen.version;
      existing.lastMachine = chosen;
      existing.entries = [...entries];
      existing.identityLocked = false;
      existing.expectedId = undefined;
      existing.actualId = undefined;

      if (normalized === "connected") {
        existing.freshness = "fresh";
        existing.since = null;
        existing.why = null;
        existing.lastSyncedAt = now;
        if (recovered) {
          existing.generation += 1;
          recoveredIds.push(id);
          this.#onDiagnostic?.({
            kind: "connected",
            scope: "machine_target",
            stage: "connect",
            code: "ok",
            outcome: "recovered",
            sockets: [host.path],
            generation: host.sessionGeneration,
          });
        }
      } else {
        existing.freshness = "stale";
        existing.since = chosen.since_ms ?? existing.since ?? now;
        existing.why = chosen.why;
        if (dropped) {
          this.#onDiagnostic?.({
            kind: normalized === "reconnecting" ? "reconnecting" : "unreachable",
            scope: "machine_target",
            stage: "close",
            code: chosen.state,
            outcome: normalized === "reconnecting" ? "reconnecting" : "failed",
            sockets: [host.path],
            generation: host.sessionGeneration,
          });
        }
      }
    }

    // Prune Machine targets fully removed by the host unless locked for identity mismatch; locked targets stay visible with mismatch reason.
    for (const [id, record] of host.trackedById) {
      if (seenIds.has(id) || record.identityLocked) continue;
      host.trackedById.delete(id);
      for (const [name, boundId] of host.nameBindings) {
        if (boundId === id) {
          host.nameBindings.delete(name);
          host.blockedNames.delete(name);
        }
      }
    }

    this.#pushToProjection(host, recoveredIds);

    for (const event of mismatchEvents) {
      this.#onIdentityMismatch?.(event);
    }

    // When a Machine target recovers and passes identity verification, ask EnvironmentProjection for a guarded
    // backfill to align latest Terminal snapshot unless triggered by `initial` or `missed` (which already include snapshots).
    if (recoveredIds.length > 0 && reason !== "initial" && reason !== "missed") {
      void this.#projection.syncHostTerminals(host.path).catch(() => undefined);
    }

    return this.statusesForHost(host.path);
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
