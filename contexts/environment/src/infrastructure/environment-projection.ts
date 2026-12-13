import { CoreIdentityChangedError, CoreSessionError, readSessionTerminal } from "@sigo/hc-rpc";

import type { CoreMachine, EnvironmentStreamEvent, MachineTargetStatus } from "../contract.ts";
import { EnvironmentProjectionContext } from "./environment-projection-context.ts";
import {
  ensureCoreReady,
  handleSessionOpened,
  handleStatusChanged,
} from "./environment-projection-subscriptions.ts";
import { supplementDirectory } from "./environment-projection-supplement.ts";
import type {
  CoreRawTerminal,
  DocInvalidatedEvent,
  EnvironmentProjectionOptions,
  EnvironmentProjectionSnapshot,
  EnvironmentTerminalDelta,
  HostSyncTriggerEvent,
  ProjectedLocalCore,
  ProjectedLocalCoreView,
  ProjectedTerminalCandidate,
  TerminalSizeChange,
  UpdateMachinesOptions,
} from "./environment-projection-types.ts";
export type * from "./environment-projection-types.ts";

/** Shared live environment projection for local cores (SIGO-258). */
export class EnvironmentProjection {
  readonly #context: EnvironmentProjectionContext;
  readonly #unwatchSessionOpened: () => void;
  readonly #unwatchStatusChanged: () => void;

  constructor(options: EnvironmentProjectionOptions) {
    this.#context = new EnvironmentProjectionContext(options);
    this.#unwatchSessionOpened = this.#context.manager.onSessionOpened((event) => {
      handleSessionOpened(this.#context, event);
    });
    this.#unwatchStatusChanged = this.#context.manager.onStatusChanged((event) => {
      handleStatusChanged(this.#context, event);
    });
  }

  /** Subscribe to unified environment projection stream events (for `/api/environment/stream`). */
  subscribeStream(listener: (event: EnvironmentStreamEvent) => void): () => void {
    this.#context.streamListeners.add(listener);
    return () => {
      this.#context.streamListeners.delete(listener);
    };
  }

  /** Subscribe to origin-tagged (`snapshot` / `event` / `missed`) raw terminal deltas (for SIGO-261 Inbox & notifications). */
  subscribeDeltas(listener: (delta: EnvironmentTerminalDelta) => void): () => void {
    this.#context.deltaListeners.add(listener);
    return () => {
      this.#context.deltaListeners.delete(listener);
    };
  }

  /** Subscribe to shared document invalidation signals (mounted by SIGO-261 LayoutWatchHub, reusing the same event stream). */
  onDocInvalidated(listener: (event: DocInvalidatedEvent) => void): () => void {
    this.#context.docListeners.add(listener);
    return () => {
      this.#context.docListeners.delete(listener);
    };
  }

  /**
   * Subscribe to core `size` events: a terminal's PTY grid changed, whoever caused it (ADR-0049 decision 8: an active
   * channel carries no RESIZE frames, so the single-stream multiplexer learns other viewers' sizes here).
   */
  onTerminalSize(listener: (event: TerminalSizeChange) => void): () => void {
    this.#context.sizeListeners.add(listener);
    return () => {
      this.#context.sizeListeners.delete(listener);
    };
  }

  /** Subscribe to host core signals requesting machine target status sync (for unified `machine.list` scheduling in `MachineTargetProjection`). */
  onHostSync(listener: (event: HostSyncTriggerEvent) => void): () => void {
    this.#context.hostSyncListeners.add(listener);
    return () => {
      this.#context.hostSyncListeners.delete(listener);
    };
  }
  /** Trigger a guarded terminal supplementary read on a host core (used to align new terminal snapshots after machine target recovery). */
  async syncHostTerminals(path: string, signal?: AbortSignal): Promise<void> {
    if (this.#context.closed) return;
    const core = this.#context.cores.get(path);
    const session = this.#context.manager.getOpenSession(path);
    if (!core || !core.ready || !session || session.state !== "open") return;
    await supplementDirectory(
      this.#context,
      core,
      session,
      core.snapshotGeneration,
      core.seq,
      signal,
      false,
    );
  }

  /** Merge extension point for machine target state (called by SIGO-259 `machine.list` scheduler to write per-target state, freshness, and identity blocklist). */
  updateMachines(
    localCoreId: string,
    machines: readonly CoreMachine[],
    statuses?: ReadonlyMap<string, MachineTargetStatus>,
    options: UpdateMachinesOptions = {},
  ): void {
    let matched: ProjectedLocalCore | undefined;
    for (const core of this.#context.cores.values()) {
      if (core.coreId === localCoreId) {
        matched = core;
        break;
      }
    }
    if (!matched) return;

    const nextBlocked = options.blockedNames
      ? new Set(options.blockedNames)
      : matched.blockedMachineNames;
    const nextStatuses = statuses ? new Map(statuses) : matched.machineStatuses;
    const nextMachines = [...machines];

    // Back up online machine terminals not under identity block first; if `missed` just arrived and identity verification
    // is pending, keep the pre-missed valid snapshot so terminals from a same-named new core cannot overwrite the old target's backup.
    if (!matched.pendingMachineVerify) {
      this.#context.snapshotOnlineMachineTerminals(matched, nextBlocked, nextStatuses);
    }

    const wasPendingVerify = matched.pendingMachineVerify;
    matched.pendingMachineVerify = false;

    const unchanged =
      !wasPendingVerify &&
      JSON.stringify(matched.machines) === JSON.stringify(nextMachines) &&
      JSON.stringify([...matched.machineStatuses.entries()]) ===
        JSON.stringify([...nextStatuses.entries()]) &&
      matched.blockedMachineNames.size === nextBlocked.size &&
      [...matched.blockedMachineNames].every((name) => nextBlocked.has(name));

    matched.machines = nextMachines;
    matched.machineStatuses = nextStatuses;
    matched.blockedMachineNames = nextBlocked;

    // Clear offline backups for machine targets whose identity was verified on recovery, and for targets that were removed without being locked.
    const recoveredSet = new Set(options.recoveredIds ?? []);
    const activeIds = new Set(nextMachines.map((machine) => machine.id));
    for (const id of matched.staleMachineTerminals.keys()) {
      if (recoveredSet.has(id) || !activeIds.has(id)) {
        matched.staleMachineTerminals.delete(id);
      }
    }

    // Remove live terminals with blocked `machine.name/` prefixes so a new core at the same address never leaks terminals to the old target.
    if (nextBlocked.size > 0) {
      for (const address of matched.terminals.keys()) {
        const slash = address.indexOf("/");
        if (slash > 0 && nextBlocked.has(address.slice(0, slash))) {
          this.#context.clearTitleThrottle(matched, address);
          matched.terminals.delete(address);
        }
      }
    }

    if (!unchanged && matched.ready) {
      this.#context.emitSnapshot("resync");
      this.#context.emitDelta(matched, "snapshot");
      this.#context.emitMachineDocsInvalidated(matched, wasPendingVerify ? "missed" : "resync");
    }
  }

  /** Read raw terminal snapshots and machine lists for all currently ready local cores (for late `subscribeDeltas` consumers to sync baseline). */
  currentDeltas(): EnvironmentTerminalDelta[] {
    const result: EnvironmentTerminalDelta[] = [];
    for (const core of this.#context.cores.values()) {
      if (!core.ready) continue;
      const terminals = new Map<string, CoreRawTerminal>();
      for (const [address, entry] of core.terminals) {
        if (this.#context.isBlockedAddress(core, address)) continue;
        terminals.set(address, entry.raw);
      }
      result.push({
        coreId: core.coreId,
        coreName: core.coreName,
        origin: "snapshot",
        generation: core.sessionGeneration,
        seq: core.seq,
        terminals,
        machines: [...core.machines],
      });
    }
    return result;
  }

  /** Reuse the open shared local core control session to read a single terminal on demand (`terminal.get`) without opening a short-lived connection. */
  readTerminal(coreId: string, address: string, signal?: AbortSignal): Promise<unknown> {
    for (const core of this.#context.cores.values()) {
      if (core.coreId !== coreId) continue;
      if (this.#context.isBlockedAddress(core, address)) {
        return Promise.reject(
          new CoreSessionError("rpc", "protocol_error", {
            method: "terminal.get",
            message: "Machine target identity mismatch.",
          }),
        );
      }
      const session = this.#context.manager.getOpenSession(core.path);
      if (session && session.coreId === coreId) {
        return readSessionTerminal(session, address, signal);
      }
    }
    return Promise.reject(
      new CoreSessionError("stream", "closed", {
        method: "terminal.get",
        message: "Local core session is not open.",
      }),
    );
  }

  /** Read the latest projection snapshot; returns undefined if no core has synced yet. */
  getSnapshot(): EnvironmentProjectionSnapshot | undefined {
    return this.#context.getSnapshot();
  }

  /** Return views only for local cores with an open session (used by `CoreSessions` for zero-polling directory and addressing). */
  listLocalViews(activePaths: readonly string[]): ProjectedLocalCoreView[] {
    const allowed = new Set(activePaths);
    const views: ProjectedLocalCoreView[] = [];
    for (const [path, core] of this.#context.cores) {
      if (!allowed.has(path) || !core.ready) continue;
      const session = this.#context.manager.getOpenSession(path);
      if (!session || session.coreId !== core.coreId) continue;
      views.push({
        path,
        coreId: core.coreId,
        coreName: core.coreName,
        session,
        status: this.#context.manager.status(path) ?? core.status,
        machineStatuses: new Map(core.machineStatuses),
        blockedMachineNames: new Set(core.blockedMachineNames),
        directory: {
          terminals: this.#context.collectViewTerminals(core),
          machines: [...core.machines],
        },
      });
    }
    return views;
  }

  /** Quickly locate a candidate terminal from the shared projection (without triggering `terminal.list`). */
  findCandidate(coreId: string, address: string): ProjectedTerminalCandidate | undefined {
    for (const core of this.#context.cores.values()) {
      if (!core.ready) continue;
      if (core.coreId === coreId) {
        const entry = core.terminals.get(address);
        if (!entry) return undefined;
        return {
          localCorePath: core.path,
          localCoreId: core.coreId,
          coreId: core.coreId,
          address,
          state: entry.raw.state,
        };
      }
      for (const machine of core.machines) {
        if (machine.id !== coreId) continue;
        if (
          core.blockedMachineNames.has(machine.name) ||
          core.machineStatuses.get(machine.id)?.state === "identity_mismatch"
        ) {
          return undefined;
        }
        const fullAddress = `${machine.name}/${address}`;
        const entry = core.terminals.get(fullAddress);
        if (!entry) return undefined;
        return {
          localCorePath: core.path,
          localCoreId: core.coreId,
          coreId: machine.id,
          address,
          state: entry.raw.state,
          machineName: machine.name,
        };
      }
    }
    return undefined;
  }

  /** Ensure all active local cores have established a shared session and single event subscription, returning an available projection snapshot. */
  async ensureReady(signal?: AbortSignal): Promise<EnvironmentProjectionSnapshot> {
    const activePaths = [...new Set(await this.#context.paths())];
    if (activePaths.length === 0) {
      // When local scan is temporarily empty (e.g. `hc server stop` deletes the socket file), keep existing reconnecting core entries
      // so the session state machine retains automatic backoff reconnect and `reconnecting` status push; source changes go through `reset()`.
      throw new CoreSessionError("connect", "connect_failed", {
        message: "No local core socket is available.",
      });
    }
    this.#pruneCores(activePaths);

    const results = await Promise.allSettled(
      activePaths.map((path) => ensureCoreReady(this.#context, path, signal)),
    );
    signal?.throwIfAborted();

    const anyOpen = activePaths.some((path) => {
      const core = this.#context.cores.get(path);
      return Boolean(core?.ready && this.#context.manager.getOpenSession(path));
    });
    if (!anyOpen) {
      const firstRejected = results.find((result) => result.status === "rejected")?.reason;
      if (
        firstRejected instanceof CoreSessionError ||
        firstRejected instanceof CoreIdentityChangedError
      ) {
        throw firstRejected;
      }
      if (firstRejected instanceof Error) throw firstRejected;
      throw new CoreSessionError("connect", "connect_failed", {
        message: "No local core session is open.",
      });
    }
    const snapshot = this.#context.getSnapshot();
    if (!snapshot) {
      throw new CoreSessionError("stream", "closed", {
        message: "Environment projection snapshot is not ready.",
      });
    }
    return snapshot;
  }

  /** Explicitly force-refresh the directory (used by on-demand `/api/terminals { refresh: true }`): run a guarded supplementary read and return the projection. */
  async refresh(signal?: AbortSignal): Promise<EnvironmentProjectionSnapshot> {
    const activePaths = [...new Set(await this.#context.paths())];
    if (activePaths.length === 0) {
      throw new CoreSessionError("connect", "connect_failed", {
        message: "No local core socket is available.",
      });
    }
    this.#pruneCores(activePaths);

    const results = await Promise.allSettled(
      activePaths.map(async (path) => {
        await ensureCoreReady(this.#context, path, signal);
        const core = this.#context.cores.get(path);
        const session = this.#context.manager.getOpenSession(path);
        if (!core || !session) {
          throw new CoreSessionError("stream", "closed", {
            method: "terminal.list",
            message: "Local core session is not open.",
          });
        }
        await supplementDirectory(
          this.#context,
          core,
          session,
          core.snapshotGeneration,
          core.seq,
          signal,
          true,
        );
        this.#context.emitHostSync({ path, coreId: core.coreId, reason: "refresh" });
      }),
    );
    signal?.throwIfAborted();

    const anyFulfilled = results.some((result) => result.status === "fulfilled");
    if (!anyFulfilled) {
      const firstRejected = results.find((result) => result.status === "rejected")?.reason;
      if (
        firstRejected instanceof CoreSessionError ||
        firstRejected instanceof CoreIdentityChangedError
      ) {
        throw firstRejected;
      }
      if (firstRejected instanceof Error) throw firstRejected;
      throw new CoreSessionError("connect", "connect_failed", {
        message: "No local core session is open.",
      });
    }
    const snapshot = this.#context.getSnapshot();
    if (!snapshot) {
      throw new CoreSessionError("stream", "closed", {
        message: "Environment projection snapshot is not ready.",
      });
    }
    return snapshot;
  }

  /** Reset all subscriptions and projections (called when switching core selection). */
  reset(): void {
    const removed: ProjectedLocalCore[] = [];
    for (const core of this.#context.cores.values()) {
      if (core.ready) removed.push(core);
      this.#disposeCore(core);
    }
    this.#context.cores.clear();
    for (const core of removed) {
      this.#context.emitCoreRemoved(core);
    }
  }

  /** Stop projection and release all listeners and timers. */
  close(): void {
    this.#context.closed = true;
    this.#unwatchSessionOpened();
    this.#unwatchStatusChanged();
    this.reset();
    this.#context.streamListeners.clear();
    this.#context.deltaListeners.clear();
    this.#context.docListeners.clear();
    this.#context.hostSyncListeners.clear();
  }

  #pruneCores(activePaths: readonly string[]): void {
    this.#context.manager.prune(activePaths);
    const keep = new Set(activePaths);
    const removed: ProjectedLocalCore[] = [];
    for (const [path, core] of this.#context.cores) {
      if (keep.has(path)) continue;
      if (core.ready) removed.push(core);
      this.#disposeCore(core);
      this.#context.cores.delete(path);
    }
    for (const core of removed) {
      this.#context.emitCoreRemoved(core);
    }
    if (removed.length > 0 && this.#context.getSnapshot()) {
      this.#context.emitSnapshot("resync");
    }
  }

  #disposeCore(core: ProjectedLocalCore): void {
    this.#context.clearAllTitleThrottles(core);
    if (core.resubscribeTimer) {
      clearTimeout(core.resubscribeTimer);
      core.resubscribeTimer = undefined;
    }
    const sub = core.subscription;
    core.subscription = undefined;
    sub?.close("Environment projection disposed.");
  }
}
