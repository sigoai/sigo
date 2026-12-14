import type {
  EnvironmentDirectory,
  EnvironmentSnapshotReason,
  EnvironmentStreamEvent,
  LocalCoreStatus,
  MachineTargetStatus,
} from "../contract.ts";
import type { CoreLogRecordInput } from "./core-log.ts";
import { buildProjectionDirectory } from "./environment-projection-directory.ts";
import type {
  CoreRawTerminal,
  DocInvalidatedEvent,
  EnvironmentDeltaOrigin,
  EnvironmentProjectionOptions,
  EnvironmentProjectionSnapshot,
  EnvironmentTerminalDelta,
  HostSyncTriggerEvent,
  ProjectedLocalCore,
  TerminalSizeChange,
} from "./environment-projection-types.ts";
import { projectTerminal } from "./environment-projection-types.ts";

/** Mutable projection state shared by the event, subscription, and directory modules. */
export class EnvironmentProjectionContext {
  readonly environmentId: string;
  readonly environmentName: () => string;
  readonly paths: EnvironmentProjectionOptions["paths"];
  readonly manager: EnvironmentProjectionOptions["manager"];
  readonly resolveProgram: EnvironmentProjectionOptions["resolveProgram"];
  readonly titleThrottleMs: number;
  readonly supplementaryTimeoutMs: number;
  readonly eventIdleTimeoutMs: number;
  readonly resubscribeBaseDelayMs: number;
  readonly resubscribeMaxDelayMs: number;
  readonly random: (() => number) | undefined;
  readonly now: () => number;
  readonly onDiagnostic: ((event: CoreLogRecordInput) => void) | undefined;

  readonly cores: Map<string, ProjectedLocalCore> = new Map();
  readonly streamListeners: Set<(event: EnvironmentStreamEvent) => void> = new Set();
  readonly deltaListeners: Set<(event: EnvironmentTerminalDelta) => void> = new Set();
  readonly docListeners: Set<(event: DocInvalidatedEvent) => void> = new Set();
  readonly hostSyncListeners: Set<(event: HostSyncTriggerEvent) => void> = new Set();
  readonly sizeListeners: Set<(event: TerminalSizeChange) => void> = new Set();

  revision = 0;
  generation = 0;
  closed = false;
  suppressStatusEmit = false;

  constructor(options: EnvironmentProjectionOptions) {
    this.environmentId = options.environmentId;
    this.environmentName = options.environmentName;
    this.paths = options.paths;
    this.manager = options.manager;
    this.resolveProgram = options.resolveProgram;
    this.titleThrottleMs = Math.max(0, options.titleThrottleMs ?? 200);
    this.supplementaryTimeoutMs = options.supplementaryTimeoutMs ?? 3000;
    this.eventIdleTimeoutMs = options.eventIdleTimeoutMs ?? 45_000;
    this.resubscribeBaseDelayMs = options.resubscribeBaseDelayMs ?? 250;
    this.resubscribeMaxDelayMs = options.resubscribeMaxDelayMs ?? 5_000;
    this.random = options.random;
    this.now = options.now ?? Date.now;
    this.onDiagnostic = options.onDiagnostic;
  }

  hasSnapshot(): boolean {
    return [...this.cores.values()].some((core) => core.ready);
  }

  getSnapshot(): EnvironmentProjectionSnapshot | undefined {
    if (!this.hasSnapshot()) return undefined;
    const { directory, localCore, machines } = this.buildDirectory();
    return {
      revision: Math.max(1, this.revision),
      generation: this.generation,
      directory,
      localCore,
      machines,
    };
  }

  buildDirectory(): {
    directory: EnvironmentDirectory;
    localCore: LocalCoreStatus;
    machines: MachineTargetStatus[];
  } {
    return buildProjectionDirectory({
      cores: this.cores,
      environmentId: this.environmentId,
      generation: this.generation,
      resolveProgram: this.resolveProgram,
      environmentName: () => this.environmentName(),
      managerStatus: (path) => this.manager.status(path),
    });
  }

  clearTitleThrottle(
    core: ProjectedLocalCore,
    address: string,
  ): { title: string; seq: number } | undefined {
    const throttle = core.titleThrottles.get(address);
    if (!throttle) return undefined;
    if (throttle.timer !== undefined) {
      clearTimeout(throttle.timer);
      throttle.timer = undefined;
    }
    const pending = throttle.pending;
    core.titleThrottles.delete(address);
    return pending;
  }

  clearAllTitleThrottles(core: ProjectedLocalCore): void {
    for (const throttle of core.titleThrottles.values()) {
      if (throttle.timer !== undefined) {
        clearTimeout(throttle.timer);
      }
    }
    core.titleThrottles.clear();
  }

  flushTitleThrottle(core: ProjectedLocalCore, address: string): void {
    const throttle = core.titleThrottles.get(address);
    if (!throttle) return;
    throttle.timer = undefined;
    const pending = throttle.pending;
    throttle.pending = undefined;
    if (this.closed || this.cores.get(core.path) !== core || !pending) {
      core.titleThrottles.delete(address);
      return;
    }
    const existing = core.terminals.get(address);
    if (
      !existing ||
      existing.raw.state === "finished" ||
      this.isBlockedAddress(core, address) ||
      pending.title === (existing.raw.title ?? "")
    ) {
      core.titleThrottles.delete(address);
      return;
    }
    const updated: CoreRawTerminal = { ...existing.raw, title: pending.title };
    core.terminals.set(address, { raw: updated, seq: Math.max(existing.seq, pending.seq) });
    this.emitTerminalUpsert(core, updated);
    this.emitDelta(core, "event", address, "title");
    if (this.titleThrottleMs > 0) {
      throttle.timer = setTimeout(() => {
        this.flushTitleThrottle(core, address);
      }, this.titleThrottleMs);
    } else {
      core.titleThrottles.delete(address);
    }
  }

  isBlockedAddress(core: ProjectedLocalCore, fullAddress: string): boolean {
    const slash = fullAddress.indexOf("/");
    if (slash <= 0) return false;
    return core.blockedMachineNames.has(fullAddress.slice(0, slash));
  }

  snapshotOnlineMachineTerminals(
    core: ProjectedLocalCore,
    blockedNames: ReadonlySet<string> = core.blockedMachineNames,
    statuses: ReadonlyMap<string, MachineTargetStatus> = core.machineStatuses,
  ): void {
    for (const machine of core.machines) {
      if (!machine.name || machine.name.includes("/")) continue;
      if (blockedNames.has(machine.name)) continue;
      const status = statuses.get(machine.id);
      if (status?.state === "identity_mismatch" || machine.state !== "connected") continue;
      const prefix = `${machine.name}/`;
      const current: CoreRawTerminal[] = [];
      for (const { raw } of core.terminals.values()) {
        if (!raw.address.startsWith(prefix)) continue;
        current.push(raw);
      }
      if (current.length > 0) {
        core.staleMachineTerminals.set(machine.id, current);
      }
    }
  }

  collectViewTerminals(core: ProjectedLocalCore): CoreRawTerminal[] {
    const result: CoreRawTerminal[] = [];
    const seen = new Set<string>();
    for (const { raw } of core.terminals.values()) {
      if (this.isBlockedAddress(core, raw.address)) continue;
      result.push(raw);
      seen.add(raw.address);
    }
    for (const machine of core.machines) {
      if (!machine.name || machine.name.includes("/")) continue;
      const status = core.machineStatuses.get(machine.id);
      const offline =
        core.blockedMachineNames.has(machine.name) ||
        status?.state === "identity_mismatch" ||
        machine.state !== "connected";
      if (!offline) continue;
      const prefix = `${machine.name}/`;
      const cached = core.staleMachineTerminals.get(machine.id);
      if (!cached) continue;
      for (const raw of cached) {
        const localAddr = raw.address.includes("/")
          ? raw.address.slice(raw.address.indexOf("/") + 1)
          : raw.address;
        const fullAddress = `${prefix}${localAddr}`;
        if (seen.has(fullAddress)) continue;
        seen.add(fullAddress);
        result.push({ ...raw, address: fullAddress });
      }
    }
    return result;
  }

  emitHostSync(event: HostSyncTriggerEvent): void {
    for (const listener of this.hostSyncListeners) {
      listener(event);
    }
  }

  resolveTarget(
    core: ProjectedLocalCore,
    fullAddress: string,
  ): { coreId: string; localAddress: string } | undefined {
    const slash = fullAddress.indexOf("/");
    if (slash < 0) return { coreId: core.coreId, localAddress: fullAddress };
    const machineName = fullAddress.slice(0, slash);
    if (core.blockedMachineNames.has(machineName)) return undefined;
    const localAddress = fullAddress.slice(slash + 1);
    const machine = core.machines.find((candidate) => candidate.name === machineName);
    if (!machine || !localAddress) return undefined;
    if (core.machineStatuses.get(machine.id)?.state === "identity_mismatch") return undefined;
    return { coreId: machine.id, localAddress };
  }

  emitTerminalUpsert(core: ProjectedLocalCore, raw: CoreRawTerminal): void {
    const resolved = this.resolveTarget(core, raw.address);
    if (!resolved) return;
    this.revision += 1;
    const event: EnvironmentStreamEvent = {
      kind: "delta",
      revision: this.revision,
      generation: this.generation,
      coreId: resolved.coreId,
      upserts: [projectTerminal(raw, resolved.localAddress, this.resolveProgram)],
    };
    this.broadcastStream(event);
  }

  emitTerminalRemove(core: ProjectedLocalCore, fullAddress: string): void {
    const resolved = this.resolveTarget(core, fullAddress);
    if (!resolved) return;
    this.revision += 1;
    const event: EnvironmentStreamEvent = {
      kind: "delta",
      revision: this.revision,
      generation: this.generation,
      coreId: resolved.coreId,
      removes: [resolved.localAddress],
    };
    this.broadcastStream(event);
  }

  emitSnapshot(reason: EnvironmentSnapshotReason): void {
    this.revision += 1;
    const { directory, localCore, machines } = this.buildDirectory();
    const event: EnvironmentStreamEvent = {
      kind: "snapshot",
      revision: this.revision,
      generation: this.generation,
      reason,
      directory,
      localCore,
      machines,
    };
    this.broadcastStream(event);
  }

  emitStatus(): void {
    const readyCores = [...this.cores.values()].filter((core) => core.ready);
    if (readyCores.length === 0) return;
    this.revision += 1;
    const { localCore, machines } = this.buildDirectory();
    const event: EnvironmentStreamEvent = {
      kind: "status",
      revision: this.revision,
      generation: this.generation,
      localCore,
      freshness: localCore.freshness,
      machines,
    };
    this.broadcastStream(event);
  }

  broadcastStream(event: EnvironmentStreamEvent): void {
    for (const listener of this.streamListeners) {
      listener(event);
    }
  }

  emitDelta(
    core: ProjectedLocalCore,
    origin: EnvironmentDeltaOrigin,
    changedAddress?: string,
    eventType?: string,
  ): void {
    if (this.deltaListeners.size === 0) return;
    const terminals = new Map<string, CoreRawTerminal>();
    for (const [address, entry] of core.terminals) {
      if (this.isBlockedAddress(core, address)) continue;
      terminals.set(address, entry.raw);
    }
    const delta: EnvironmentTerminalDelta = {
      coreId: core.coreId,
      coreName: core.coreName,
      origin,
      generation: core.sessionGeneration,
      seq: core.seq,
      terminals,
      machines: [...core.machines],
      ...(changedAddress !== undefined && { changedAddress }),
      ...(eventType !== undefined && { eventType }),
    };
    for (const listener of this.deltaListeners) {
      listener(delta);
    }
  }

  emitCoreRemoved(core: ProjectedLocalCore): void {
    if (this.deltaListeners.size === 0) return;
    const delta: EnvironmentTerminalDelta = {
      coreId: core.coreId,
      coreName: core.coreName,
      origin: "snapshot",
      generation: core.sessionGeneration,
      seq: core.seq,
      terminals: new Map(),
      machines: [],
      removed: true,
    };
    for (const listener of this.deltaListeners) {
      listener(delta);
    }
  }

  emitCoreAndMachineDocsInvalidated(
    core: ProjectedLocalCore,
    reason: DocInvalidatedEvent["reason"],
  ): void {
    this.emitDocInvalidated({
      coreId: core.coreId,
      docName: "herdr-app",
      reason,
    });
    this.emitMachineDocsInvalidated(core, reason);
  }

  emitMachineDocsInvalidated(
    core: ProjectedLocalCore,
    reason: DocInvalidatedEvent["reason"],
  ): void {
    // While verifying permanent identity after `missed`, defer emitting machine layout invalidations until updateMachines confirms identity.
    if (core.pendingMachineVerify) return;
    const notified = new Set<string>([core.coreId]);
    for (const machine of core.machines) {
      if (machine.state !== "connected" || !machine.name || machine.name.includes("/")) continue;
      if (
        core.blockedMachineNames.has(machine.name) ||
        core.machineStatuses.get(machine.id)?.state === "identity_mismatch"
      ) {
        continue;
      }
      if (notified.has(machine.id)) continue;
      notified.add(machine.id);
      this.emitDocInvalidated({
        coreId: machine.id,
        docName: "herdr-app",
        reason,
      });
    }
  }

  emitDocInvalidated(event: DocInvalidatedEvent): void {
    for (const listener of this.docListeners) {
      listener(event);
    }
  }

  emitDiagnostic(event: CoreLogRecordInput): void {
    this.onDiagnostic?.(event);
  }
}
