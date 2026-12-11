import {
  computeReconnectDelay,
  CoreIdentityChangedError,
  CoreRpcError,
  CoreSessionError,
  DEFAULT_RPC_TIMEOUT_MS,
  isCoreRpcTimeout,
  readSessionDirectory,
  readSessionTerminal,
  type CoreEventNotification,
  type CoreEventSubscription,
  type CoreRpcSession,
} from "@sigo/hc-rpc";
import { z } from "zod";

import {
  launchedWithChat,
  coreDisplayName,
  coreMachineSchema,
  normalizeMachineTargetState,
  scratchMetadataFromLabels,
  shownTitle,
  type CoreMachine,
  type DirectoryFreshness,
  type EnvironmentDirectory,
  type EnvironmentSnapshotReason,
  type EnvironmentStreamEvent,
  type LocalCoreStatus,
  type MachineTargetStatus,
  type ProjectedCoreDirectory,
  type ProjectedTerminal,
  type ProjectedTerminalProgram,
} from "../contract.ts";
import type { CoreLogRecordInput } from "./core-log.ts";
import type {
  LocalCoreSessionManager,
  LocalCoreSessionOpenedEvent,
  LocalCoreStatusChangedEvent,
} from "./local-core-manager.ts";

const DEFAULT_EVENT_IDLE_TIMEOUT_MS = 45_000;
const DEFAULT_RESUBSCRIBE_BASE_MS = 250;
const DEFAULT_RESUBSCRIBE_MAX_MS = 5_000;
const DEFAULT_TITLE_THROTTLE_MS = 200;

/** Raw terminal facts from core: preserves all unknown fields so directory and Stage 4 AgentProjection share the same source of truth. */
const coreRawTerminalSchema: z.ZodObject<
  {
    address: z.ZodString;
    name: z.ZodOptional<z.ZodNullable<z.ZodString>>;
    title: z.ZodOptional<z.ZodString>;
    state: z.ZodEnum<{ live: "live"; finished: "finished" }>;
    pid: z.ZodOptional<z.ZodNullable<z.ZodNumber>>;
    cwd: z.ZodOptional<z.ZodString>;
    argv: z.ZodOptional<z.ZodArray<z.ZodString>>;
    foreground: z.ZodOptional<
      z.ZodNullable<
        z.ZodObject<
          {
            pid: z.ZodOptional<z.ZodNullable<z.ZodNumber>>;
            cwd: z.ZodOptional<z.ZodString>;
            argv: z.ZodOptional<z.ZodArray<z.ZodString>>;
          },
          z.core.$loose
        >
      >
    >;
    status: z.ZodOptional<
      z.ZodNullable<
        z.ZodObject<
          {
            app: z.ZodOptional<z.ZodString>;
          },
          z.core.$loose
        >
      >
    >;
    labels: z.ZodOptional<z.ZodRecord<z.ZodString, z.ZodString>>;
    exit_code: z.ZodOptional<z.ZodNullable<z.ZodNumber>>;
    finished_ms: z.ZodOptional<z.ZodNullable<z.ZodNumber>>;
  },
  z.core.$loose
> = z.looseObject({
  address: z.string().min(1),
  name: z.string().nullable().optional(),
  title: z.string().optional(),
  state: z.enum(["live", "finished"]),
  pid: z.number().int().positive().nullish(),
  cwd: z.string().max(4096).optional(),
  argv: z.array(z.string()).optional(),
  foreground: z
    .looseObject({
      pid: z.number().int().positive().nullish(),
      cwd: z.string().max(4096).optional(),
      argv: z.array(z.string()).optional(),
    })
    .nullish(),
  status: z
    .looseObject({
      app: z.string().optional(),
    })
    .nullish(),
  labels: z.record(z.string(), z.string()).optional(),
  exit_code: z.number().int().nullish(),
  finished_ms: z.number().int().nonnegative().nullish(),
});

export type CoreRawTerminal = z.infer<typeof coreRawTerminalSchema>;

const coreDirectoryReplySchema = z.object({
  terminals: z.array(z.unknown()).optional(),
  machines: z.array(z.unknown()).optional(),
});

/** `size` event payload: the PTY grid core now runs the terminal at. */
const terminalSizeSchema = z.object({
  cols: z.number().int().min(1).max(0xffff),
  rows: z.number().int().min(1).max(0xffff),
});

/** A terminal's PTY grid changed (core `size` event), addressed like the projection (machine prefix resolved). */
export interface TerminalSizeChange {
  coreId: string;
  address: string;
  cols: number;
  rows: number;
}

const docEventDataSchema = z.object({
  name: z.string().min(1),
  version: z.number().int().nonnegative().optional(),
});

const finishedEventDataSchema = z.object({
  exit_code: z.number().int().nullish(),
  finished_ms: z.number().int().nonnegative().nullish(),
  reason: z.string().nullish(),
  signal: z.string().nullish(),
});

const labelsEventDataSchema = z.object({
  labels: z.record(z.string(), z.string()),
});

const titleEventDataSchema = z.union([z.string(), z.object({ title: z.string() })]);

const foregroundEventDataSchema = z
  .looseObject({
    pid: z.number().int().positive().nullish(),
    cwd: z.string().max(4096).optional(),
    argv: z.array(z.string()).optional(),
  })
  .nullish();

const statusEventDataSchema = z.looseObject({
  status: z
    .looseObject({
      app: z.string().optional(),
    })
    .nullish(),
});

export type EnvironmentDeltaOrigin = "snapshot" | "event" | "missed";

/** Terminal delta callback payload for Stage 4 (SIGO-261 Inbox & notifications) to distinguish snapshot recovery from new changes. */
export interface EnvironmentTerminalDelta {
  readonly coreId: string;
  readonly coreName: string | null;
  readonly origin: EnvironmentDeltaOrigin;
  readonly generation: number;
  readonly seq: number;
  readonly terminals: ReadonlyMap<string, CoreRawTerminal>;
  /** Machine targets currently known to this local core (used by AgentProjection to project remote terminals and parent-child links). */
  readonly machines?: readonly CoreMachine[];
  readonly changedAddress?: string;
  readonly eventType?: string;
  /** True when the local core is removed on switch/cleanup, telling downstream consumers to drop projections for it and its routed machines. */
  readonly removed?: boolean;
}

/** Shared document invalidation signal mounted by Stage 4 (SIGO-261 LayoutWatchHub). */
export interface DocInvalidatedEvent {
  readonly coreId: string;
  readonly docName: string;
  readonly version?: number;
  readonly reason: "snapshot" | "event" | "missed" | "resync";
}

export interface EnvironmentProjectionSnapshot {
  readonly revision: number;
  readonly generation: number;
  readonly directory: EnvironmentDirectory;
  readonly localCore: LocalCoreStatus;
  readonly machines: readonly MachineTargetStatus[];
}

export interface HostSyncTriggerEvent {
  readonly path: string;
  readonly coreId: string;
  readonly reason: "initial" | "reconnect" | "missed" | "resync" | "event" | "refresh";
  readonly fallbackMachines?: readonly CoreMachine[];
}

export interface UpdateMachinesOptions {
  readonly blockedNames?: ReadonlySet<string>;
  readonly recoveredIds?: readonly string[];
}

export interface ProjectedLocalCoreView {
  readonly path: string;
  readonly coreId: string;
  readonly coreName: string | null;
  readonly session: CoreRpcSession;
  readonly status: LocalCoreStatus;
  readonly machineStatuses: ReadonlyMap<string, MachineTargetStatus>;
  readonly blockedMachineNames: ReadonlySet<string>;
  readonly directory: {
    readonly terminals: readonly CoreRawTerminal[];
    readonly machines: readonly CoreMachine[];
  };
}

export interface ProjectedTerminalCandidate {
  readonly localCorePath: string;
  readonly localCoreId: string;
  readonly coreId: string;
  readonly address: string;
  readonly state: "live" | "finished";
  readonly machineName?: string;
}

export interface EnvironmentProjectionOptions {
  environmentId: string;
  environmentName: () => string;
  paths: () => readonly string[] | Promise<readonly string[]>;
  manager: LocalCoreSessionManager;
  /** Event channel idle timeout in ms, default 45000; overridable via `SIGO_CORE_EVENT_IDLE_MS`. */
  eventIdleTimeoutMs?: number;
  /** Base backoff delay in ms for resubscribing after an isolated event stream drop, default 250. */
  resubscribeBaseDelayMs?: number;
  /** Maximum backoff delay in ms for event stream resubscription, default 5000. */
  resubscribeMaxDelayMs?: number;
  /** Timeout in ms for on-demand supplementary reads (`terminal.list` / `terminal.get`), default 3000. */
  supplementaryTimeoutMs?: number;
  /** Per-terminal Leading (0 ms) + Trailing throttle window in ms for real normalized title changes, default 200. */
  titleThrottleMs?: number;
  /** Optional program resolver (injected by caller to identify running programs for Tab labels). */
  resolveProgram?: (
    app: string | null | undefined,
    argv: readonly string[],
  ) => ProjectedTerminalProgram | undefined;
  now?: () => number;
  random?: () => number;
  onDiagnostic?: (event: CoreLogRecordInput) => void;
}

interface ProjectedTerminalEntry {
  raw: CoreRawTerminal;
  seq: number;
}

interface TitleThrottleEntry {
  timer: ReturnType<typeof setTimeout> | undefined;
  pending: { title: string; seq: number } | undefined;
}

interface ProjectedLocalCore {
  readonly path: string;
  coreId: string;
  coreName: string | null;
  sessionGeneration: number;
  snapshotGeneration: number;
  seq: number;
  ready: boolean;
  subscription: CoreEventSubscription | undefined;
  subscribing: Promise<void> | undefined;
  resubscribeTimer: ReturnType<typeof setTimeout> | undefined;
  resubscribeAttempt: number;
  status: LocalCoreStatus;
  terminals: Map<string, ProjectedTerminalEntry>;
  titleThrottles: Map<string, TitleThrottleEntry>;
  deletedSeq: Map<string, number>;
  machines: CoreMachine[];
  machineStatuses: Map<string, MachineTargetStatus>;
  blockedMachineNames: Set<string>;
  /** True after receiving `missed` while awaiting `machine.list` identity verification, preventing unverified same-named terminals from overwriting valid snapshots. */
  pendingMachineVerify: boolean;
  /** Last online terminal snapshot per machine target before disconnect or identity mismatch (keyed by permanent machine.id), cleared once recovered and aligned. */
  staleMachineTerminals: Map<string, CoreRawTerminal[]>;
}

function readEnvPositiveInt(name: string): number | undefined {
  const raw = process.env[name];
  if (!raw) return undefined;
  const parsed = Number(raw);
  if (!Number.isFinite(parsed) || parsed <= 0) return undefined;
  return Math.floor(parsed);
}

function normalizeRawTerminal(raw: CoreRawTerminal): CoreRawTerminal {
  return raw.title !== undefined ? { ...raw, title: shownTitle(raw.title) } : raw;
}

function parseRawTerminals(items: readonly unknown[]): CoreRawTerminal[] {
  const result: CoreRawTerminal[] = [];
  for (const item of items) {
    const parsed = coreRawTerminalSchema.safeParse(item);
    if (parsed.success) result.push(normalizeRawTerminal(parsed.data));
  }
  return result;
}

function parseMachines(items: readonly unknown[] | undefined): CoreMachine[] {
  if (!items) return [];
  const result: CoreMachine[] = [];
  for (const item of items) {
    const parsed = coreMachineSchema.safeParse(item);
    if (parsed.success) result.push(parsed.data);
  }
  return result;
}

function projectTerminal(
  raw: CoreRawTerminal,
  address = raw.address,
  resolveProgram?: EnvironmentProjectionOptions["resolveProgram"],
): ProjectedTerminal {
  const cwd = raw.foreground?.cwd ?? raw.cwd;
  const running = raw.foreground?.argv?.length ? raw.foreground.argv : (raw.argv ?? []);
  const program = resolveProgram?.(raw.status?.app, running);
  const scratch = scratchMetadataFromLabels(raw.labels, {
    state: raw.state,
    pid: raw.pid,
    argv: raw.argv,
    foreground: raw.foreground,
    program,
  });
  return {
    address,
    name: raw.name ?? null,
    title: shownTitle(raw.title ?? ""),
    state: raw.state,
    ...(cwd !== undefined && { cwd }),
    ...(program !== undefined && { program }),
    ...(launchedWithChat(raw.labels) && { chatHook: true as const }),
    ...(scratch !== undefined && { scratch }),
    ...(raw.state === "finished" && { exitCode: raw.exit_code ?? null }),
    ...(raw.state === "finished" &&
      raw.finished_ms !== null &&
      raw.finished_ms !== undefined && { finishedAt: raw.finished_ms }),
  };
}

function mergeRawTerminal(
  existing: CoreRawTerminal | undefined,
  incoming: CoreRawTerminal,
): CoreRawTerminal {
  if (!existing) return incoming;
  return {
    ...existing,
    ...incoming,
    ...(incoming.pid === undefined && existing.pid !== undefined ? { pid: existing.pid } : {}),
    ...(incoming.argv === undefined && existing.argv !== undefined ? { argv: existing.argv } : {}),
    ...(incoming.foreground === undefined && existing.foreground !== undefined
      ? { foreground: existing.foreground }
      : {}),
    ...(incoming.status === undefined && existing.status !== undefined
      ? { status: existing.status }
      : {}),
    ...(incoming.labels === undefined && existing.labels !== undefined
      ? { labels: existing.labels }
      : {}),
    ...(incoming.exit_code === undefined && existing.exit_code !== undefined
      ? { exit_code: existing.exit_code }
      : {}),
    ...(incoming.finished_ms === undefined && existing.finished_ms !== undefined
      ? { finished_ms: existing.finished_ms }
      : {}),
  };
}

function sameProjectedTerminal(a: ProjectedTerminal | undefined, b: ProjectedTerminal): boolean {
  if (!a) return false;
  return (
    a.address === b.address &&
    a.name === b.name &&
    a.title === b.title &&
    a.state === b.state &&
    a.cwd === b.cwd &&
    a.exitCode === b.exitCode &&
    a.finishedAt === b.finishedAt &&
    a.program?.key === b.program?.key &&
    a.program?.name === b.program?.name &&
    a.program?.agent === b.program?.agent &&
    a.chatHook === b.chatHook &&
    a.scratch?.root === b.scratch?.root &&
    a.scratch?.foregroundBusy === b.scratch?.foregroundBusy
  );
}

/**
 * Shared live environment projection for local cores (SIGO-258):
 * - Maintains exactly **one** logical `events.subscribe` subscription per local core's shared `CoreRpcSession` (receiving both terminal and shared document events).
 * - Builds the directory index from the initial snapshot and consumes deltas in order; when the event stream drops while the control session stays alive,
 *   retains the last directory, marks freshness as syncing, and auto-resubscribes with backoff.
 * - `missed` snapshots and on-demand supplementary reads use `(snapshotGeneration, seq)` and deletion tombstones so concurrent updates cannot be
 *   overwritten and deletions cannot be resurrected by stale responses.
 * - Exposes clean extension points for Stage 4: `subscribeDeltas(origin)`, `onDocInvalidated`, and `updateMachines`.
 */
export class EnvironmentProjection {
  readonly #environmentId: string;
  readonly #environmentName: () => string;
  readonly #paths: () => readonly string[] | Promise<readonly string[]>;
  readonly #manager: LocalCoreSessionManager;
  readonly #eventIdleTimeoutMs: number;
  readonly #resubscribeBaseDelayMs: number;
  readonly #resubscribeMaxDelayMs: number;
  readonly #supplementaryTimeoutMs: number;
  readonly #titleThrottleMs: number;
  readonly #resolveProgram: EnvironmentProjectionOptions["resolveProgram"];
  readonly #now: () => number;
  readonly #random: (() => number) | undefined;
  readonly #onDiagnostic: ((event: CoreLogRecordInput) => void) | undefined;

  readonly #cores = new Map<string, ProjectedLocalCore>();
  readonly #streamListeners = new Set<(event: EnvironmentStreamEvent) => void>();
  readonly #deltaListeners = new Set<(delta: EnvironmentTerminalDelta) => void>();
  readonly #docListeners = new Set<(event: DocInvalidatedEvent) => void>();
  readonly #hostSyncListeners = new Set<(event: HostSyncTriggerEvent) => void>();
  readonly #sizeListeners = new Set<(event: TerminalSizeChange) => void>();
  readonly #unwatchSessionOpened: () => void;
  readonly #unwatchStatusChanged: () => void;

  #revision = 0;
  #generation = 0;
  #closed = false;

  constructor(options: EnvironmentProjectionOptions) {
    this.#environmentId = options.environmentId;
    this.#environmentName = options.environmentName;
    this.#paths = options.paths;
    this.#manager = options.manager;
    this.#eventIdleTimeoutMs =
      options.eventIdleTimeoutMs ??
      readEnvPositiveInt("SIGO_CORE_EVENT_IDLE_MS") ??
      DEFAULT_EVENT_IDLE_TIMEOUT_MS;
    this.#resubscribeBaseDelayMs = options.resubscribeBaseDelayMs ?? DEFAULT_RESUBSCRIBE_BASE_MS;
    this.#resubscribeMaxDelayMs = options.resubscribeMaxDelayMs ?? DEFAULT_RESUBSCRIBE_MAX_MS;
    this.#supplementaryTimeoutMs = options.supplementaryTimeoutMs ?? DEFAULT_RPC_TIMEOUT_MS;
    this.#titleThrottleMs = Math.max(0, options.titleThrottleMs ?? DEFAULT_TITLE_THROTTLE_MS);
    this.#resolveProgram = options.resolveProgram;
    this.#now = options.now ?? Date.now;
    this.#random = options.random;
    this.#onDiagnostic = options.onDiagnostic;

    this.#unwatchSessionOpened = this.#manager.onSessionOpened((event) => {
      this.#handleSessionOpened(event);
    });
    this.#unwatchStatusChanged = this.#manager.onStatusChanged((event) => {
      this.#handleStatusChanged(event);
    });
  }

  /** Subscribe to unified environment projection stream events (for `/api/environment/stream`). */
  subscribeStream(listener: (event: EnvironmentStreamEvent) => void): () => void {
    this.#streamListeners.add(listener);
    return () => {
      this.#streamListeners.delete(listener);
    };
  }

  /** Subscribe to origin-tagged (`snapshot` / `event` / `missed`) raw terminal deltas (for SIGO-261 Inbox & notifications). */
  subscribeDeltas(listener: (delta: EnvironmentTerminalDelta) => void): () => void {
    this.#deltaListeners.add(listener);
    return () => {
      this.#deltaListeners.delete(listener);
    };
  }

  /** Subscribe to shared document invalidation signals (mounted by SIGO-261 LayoutWatchHub, reusing the same event stream). */
  onDocInvalidated(listener: (event: DocInvalidatedEvent) => void): () => void {
    this.#docListeners.add(listener);
    return () => {
      this.#docListeners.delete(listener);
    };
  }

  /**
   * Subscribe to core `size` events: a terminal's PTY grid changed, whoever caused it (ADR-0049 decision 8: an active
   * channel carries no RESIZE frames, so the single-stream multiplexer learns other viewers' sizes here).
   */
  onTerminalSize(listener: (event: TerminalSizeChange) => void): () => void {
    this.#sizeListeners.add(listener);
    return () => {
      this.#sizeListeners.delete(listener);
    };
  }

  /** Subscribe to host core signals requesting machine target status sync (for unified `machine.list` scheduling in `MachineTargetProjection`). */
  onHostSync(listener: (event: HostSyncTriggerEvent) => void): () => void {
    this.#hostSyncListeners.add(listener);
    return () => {
      this.#hostSyncListeners.delete(listener);
    };
  }

  /** Trigger a guarded terminal supplementary read on a host core (used to align new terminal snapshots after machine target recovery). */
  async syncHostTerminals(path: string, signal?: AbortSignal): Promise<void> {
    if (this.#closed) return;
    const core = this.#cores.get(path);
    const session = this.#manager.getOpenSession(path);
    if (!core || !core.ready || !session || session.state !== "open") return;
    await this.#supplementDirectory(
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
    for (const core of this.#cores.values()) {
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
      this.#snapshotOnlineMachineTerminals(matched, nextBlocked, nextStatuses);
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
          this.#clearTitleThrottle(matched, address);
          matched.terminals.delete(address);
        }
      }
    }

    if (!unchanged && matched.ready) {
      this.#emitSnapshot("resync");
      this.#emitDelta(matched, "snapshot");
      this.#emitMachineDocsInvalidated(matched, wasPendingVerify ? "missed" : "resync");
    }
  }

  /** Read raw terminal snapshots and machine lists for all currently ready local cores (for late `subscribeDeltas` consumers to sync baseline). */
  currentDeltas(): EnvironmentTerminalDelta[] {
    const result: EnvironmentTerminalDelta[] = [];
    for (const core of this.#cores.values()) {
      if (!core.ready) continue;
      const terminals = new Map<string, CoreRawTerminal>();
      for (const [address, entry] of core.terminals) {
        if (this.#isBlockedAddress(core, address)) continue;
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
    for (const core of this.#cores.values()) {
      if (core.coreId !== coreId) continue;
      if (this.#isBlockedAddress(core, address)) {
        return Promise.reject(
          new CoreSessionError("rpc", "protocol_error", {
            method: "terminal.get",
            message: "Machine target identity mismatch.",
          }),
        );
      }
      const session = this.#manager.getOpenSession(core.path);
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
    const readyCores = [...this.#cores.values()].filter((core) => core.ready);
    if (readyCores.length === 0) return undefined;
    const { directory, localCore, machines } = this.#buildDirectory();
    return {
      revision: Math.max(1, this.#revision),
      generation: this.#generation,
      directory,
      localCore,
      machines,
    };
  }

  /** Return views only for local cores with an open session (used by `CoreSessions` for zero-polling directory and addressing). */
  listLocalViews(activePaths: readonly string[]): ProjectedLocalCoreView[] {
    const allowed = new Set(activePaths);
    const views: ProjectedLocalCoreView[] = [];
    for (const [path, core] of this.#cores) {
      if (!allowed.has(path) || !core.ready) continue;
      const session = this.#manager.getOpenSession(path);
      if (!session || session.coreId !== core.coreId) continue;
      views.push({
        path,
        coreId: core.coreId,
        coreName: core.coreName,
        session,
        status: this.#manager.status(path) ?? core.status,
        machineStatuses: new Map(core.machineStatuses),
        blockedMachineNames: new Set(core.blockedMachineNames),
        directory: {
          terminals: this.#collectViewTerminals(core),
          machines: [...core.machines],
        },
      });
    }
    return views;
  }

  /** Quickly locate a candidate terminal from the shared projection (without triggering `terminal.list`). */
  findCandidate(coreId: string, address: string): ProjectedTerminalCandidate | undefined {
    for (const core of this.#cores.values()) {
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
    const activePaths = [...new Set(await this.#paths())];
    if (activePaths.length === 0) {
      // When local scan is temporarily empty (e.g. `hc server stop` deletes the socket file), keep existing reconnecting core entries
      // so the session state machine retains automatic backoff reconnect and `reconnecting` status push; source changes go through `reset()`.
      throw new CoreSessionError("connect", "connect_failed", {
        message: "No local core socket is available.",
      });
    }
    this.#prune(activePaths);

    const results = await Promise.allSettled(
      activePaths.map((path) => this.#ensureCoreReady(path, signal)),
    );
    signal?.throwIfAborted();

    const anyOpen = activePaths.some((path) => {
      const core = this.#cores.get(path);
      return Boolean(core?.ready && this.#manager.getOpenSession(path));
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
    const snapshot = this.getSnapshot();
    if (!snapshot) {
      throw new CoreSessionError("stream", "closed", {
        message: "Environment projection snapshot is not ready.",
      });
    }
    return snapshot;
  }

  /** Explicitly force-refresh the directory (used by on-demand `/api/terminals { refresh: true }`): run a guarded supplementary read and return the projection. */
  async refresh(signal?: AbortSignal): Promise<EnvironmentProjectionSnapshot> {
    const activePaths = [...new Set(await this.#paths())];
    if (activePaths.length === 0) {
      throw new CoreSessionError("connect", "connect_failed", {
        message: "No local core socket is available.",
      });
    }
    this.#prune(activePaths);

    const results = await Promise.allSettled(
      activePaths.map(async (path) => {
        await this.#ensureCoreReady(path, signal);
        const core = this.#cores.get(path);
        const session = this.#manager.getOpenSession(path);
        if (!core || !session) {
          throw new CoreSessionError("stream", "closed", {
            method: "terminal.list",
            message: "Local core session is not open.",
          });
        }
        await this.#supplementDirectory(
          core,
          session,
          core.snapshotGeneration,
          core.seq,
          signal,
          true,
        );
        this.#emitHostSync({ path, coreId: core.coreId, reason: "refresh" });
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
    const snapshot = this.getSnapshot();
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
    for (const core of this.#cores.values()) {
      if (core.ready) removed.push(core);
      this.#disposeCore(core);
    }
    this.#cores.clear();
    for (const core of removed) {
      this.#emitCoreRemoved(core);
    }
  }

  /** Stop projection and release all listeners and timers. */
  close(): void {
    this.#closed = true;
    this.#unwatchSessionOpened();
    this.#unwatchStatusChanged();
    this.reset();
    this.#streamListeners.clear();
    this.#deltaListeners.clear();
    this.#docListeners.clear();
    this.#hostSyncListeners.clear();
  }

  #prune(activePaths: readonly string[]): void {
    this.#manager.prune(activePaths);
    const keep = new Set(activePaths);
    const removed: ProjectedLocalCore[] = [];
    for (const [path, core] of this.#cores) {
      if (keep.has(path)) continue;
      if (core.ready) removed.push(core);
      this.#disposeCore(core);
      this.#cores.delete(path);
    }
    for (const core of removed) {
      this.#emitCoreRemoved(core);
    }
    if (removed.length > 0 && this.getSnapshot()) {
      this.#emitSnapshot("resync");
    }
  }

  #disposeCore(core: ProjectedLocalCore): void {
    this.#clearAllTitleThrottles(core);
    if (core.resubscribeTimer) {
      clearTimeout(core.resubscribeTimer);
      core.resubscribeTimer = undefined;
    }
    const sub = core.subscription;
    core.subscription = undefined;
    sub?.close("Environment projection disposed.");
  }

  async #ensureCoreReady(path: string, signal?: AbortSignal): Promise<void> {
    if (this.#closed) {
      throw new CoreSessionError("stream", "closed", {
        message: "Environment projection is closed.",
      });
    }
    const existing = this.#cores.get(path);
    const open = this.#manager.getOpenSession(path);
    if (
      existing?.ready &&
      open &&
      existing.sessionGeneration === open.generation &&
      (existing.subscription?.state === "open" || existing.resubscribeTimer !== undefined)
    ) {
      return;
    }

    const { session, status } = await this.#manager.ensureConnected(path, signal);
    const core = this.#ensureCoreEntry(path, session, status);
    if (
      core.ready &&
      core.sessionGeneration === session.generation &&
      core.subscription?.state === "open"
    ) {
      return;
    }
    await this.#startSubscription(core, session, "initial", signal);
  }

  #ensureCoreEntry(
    path: string,
    session: CoreRpcSession,
    status: LocalCoreStatus,
  ): ProjectedLocalCore {
    let core = this.#cores.get(path);
    if (!core) {
      core = {
        path,
        coreId: session.coreId,
        coreName: session.coreName,
        sessionGeneration: session.generation,
        snapshotGeneration: 0,
        seq: 0,
        ready: false,
        subscription: undefined,
        subscribing: undefined,
        resubscribeTimer: undefined,
        resubscribeAttempt: 0,
        status,
        terminals: new Map(),
        titleThrottles: new Map(),
        deletedSeq: new Map(),
        machines: [],
        machineStatuses: new Map(),
        blockedMachineNames: new Set(),
        pendingMachineVerify: false,
        staleMachineTerminals: new Map(),
      };
      this.#cores.set(path, core);
    }
    return core;
  }

  #handleSessionOpened(event: LocalCoreSessionOpenedEvent): void {
    if (this.#closed) return;
    const core = this.#cores.get(event.path);
    if (!core) return;
    if (
      core.sessionGeneration === event.session.generation &&
      core.subscription?.state === "open"
    ) {
      return;
    }
    // Reconnected to a new-generation session: immediately establish the single logical event subscription on it and resync snapshot.
    void this.#startSubscription(
      core,
      event.session,
      event.recovered ? "reconnect" : "initial",
    ).catch(() => {
      // Failures schedule backoff resubscribe inside #startSubscription or defer to the session state machine.
    });
  }

  #suppressStatusEmit = false;

  #handleStatusChanged(event: LocalCoreStatusChangedEvent): void {
    if (this.#closed) return;
    const core = this.#cores.get(event.path);
    if (!core) return;
    const previous = core.status;
    core.status = event.status;
    if (!core.ready || this.#suppressStatusEmit) return;
    if (
      previous.state === event.status.state &&
      previous.freshness === event.status.freshness &&
      previous.attempt === event.status.attempt &&
      previous.nextRetryAt === event.status.nextRetryAt &&
      previous.lastErrorCode === event.status.lastErrorCode &&
      previous.suspended === event.status.suspended
    ) {
      return;
    }
    this.#emitStatus();
  }

  async #startSubscription(
    core: ProjectedLocalCore,
    session: CoreRpcSession,
    reason: EnvironmentSnapshotReason,
    signal?: AbortSignal,
  ): Promise<void> {
    if (this.#closed || session.state !== "open") return;
    if (core.subscribing && core.sessionGeneration === session.generation) {
      return core.subscribing;
    }

    if (core.resubscribeTimer) {
      clearTimeout(core.resubscribeTimer);
      core.resubscribeTimer = undefined;
    }

    const oldSub = core.subscription;
    core.subscription = undefined;
    oldSub?.close("Replacing core event subscription.");

    core.coreId = session.coreId;
    core.coreName = session.coreName;
    core.sessionGeneration = session.generation;

    const run = (async () => {
      let sub: CoreEventSubscription;
      try {
        // Defer registering synchronous onEvent/onClose until initial snapshot populates terminals, then flush buffered events and close in order;
        // prevents same-chunk deltas from being wiped by terminals.clear() below or same-chunk CLOSE from hitting a TDZ error.
        sub = await session.subscribeEvents({
          timeoutMs: this.#supplementaryTimeoutMs,
          idleTimeoutMs: this.#eventIdleTimeoutMs,
          ...(signal && { signal }),
        });
      } catch (subscribeError) {
        const unsupportedEvents =
          (subscribeError instanceof CoreSessionError &&
            subscribeError.stage === "rpc" &&
            subscribeError.code === "protocol_error") ||
          subscribeError instanceof CoreRpcError ||
          (subscribeError instanceof Error &&
            subscribeError.message.includes("Missing core event"));
        if (!unsupportedEvents || session.state !== "open" || signal?.aborted) {
          throw subscribeError;
        }
        // Fallback for minimal/legacy cores without events.subscribe: build initial snapshot via a single terminal.list.
        const reply = await readSessionDirectory(session, {
          finished: true,
          timeoutMs: this.#supplementaryTimeoutMs,
          ...(signal && { signal }),
        });
        if (this.#closed || this.#cores.get(core.path) !== core || session.state !== "open") {
          return;
        }
        const parsed = coreDirectoryReplySchema.safeParse(reply);
        this.#snapshotOnlineMachineTerminals(core);
        core.snapshotGeneration += 1;
        core.seq = 0;
        this.#clearAllTitleThrottles(core);
        core.deletedSeq.clear();
        core.terminals.clear();
        if (parsed.success) {
          const fallbackMachines = parseMachines(parsed.data.machines);
          if (this.#hostSyncListeners.size > 0) {
            this.#emitHostSync({
              path: core.path,
              coreId: core.coreId,
              reason: reason === "reconnect" ? "reconnect" : "initial",
              fallbackMachines,
            });
          } else {
            core.machines = fallbackMachines;
          }
          for (const raw of parseRawTerminals(parsed.data.terminals ?? [])) {
            if (this.#isBlockedAddress(core, raw.address)) continue;
            core.terminals.set(raw.address, { raw, seq: 0 });
          }
        }
        this.#generation = Math.max(
          this.#generation + (reason === "reconnect" ? 1 : 0),
          session.generation,
        );
        const syncedAt = this.#now();
        this.#suppressStatusEmit = true;
        try {
          const updatedStatus = this.#manager.updateProjectionFreshness(core.path, "fresh", {
            syncedAt,
            errorStage: null,
            errorCode: null,
          });
          if (updatedStatus) core.status = updatedStatus;
        } finally {
          this.#suppressStatusEmit = false;
        }
        core.ready = true;
        this.#emitSnapshot(reason);
        this.#emitDelta(core, "snapshot");
        this.#emitCoreAndMachineDocsInvalidated(core, reason === "resync" ? "resync" : "snapshot");
        return;
      }

      if (this.#closed || this.#cores.get(core.path) !== core || session.state !== "open") {
        sub.close("Superseded during subscribe.");
        return;
      }

      core.subscription = sub;
      core.resubscribeAttempt = 0;
      this.#snapshotOnlineMachineTerminals(core);
      core.snapshotGeneration += 1;
      core.seq = sub.initial.seq;
      this.#clearAllTitleThrottles(core);
      core.deletedSeq.clear();
      core.terminals.clear();

      for (const raw of parseRawTerminals(sub.initial.terminals)) {
        if (this.#isBlockedAddress(core, raw.address)) continue;
        core.terminals.set(raw.address, { raw, seq: sub.initial.seq });
      }
      this.#generation = Math.max(
        this.#generation + (reason === "reconnect" ? 1 : 0),
        session.generation,
      );

      // Sync manager freshness first (suppressing the leading status event) so #emitSnapshot below emits everything uniformly.
      const syncedAt = this.#now();
      this.#suppressStatusEmit = true;
      try {
        const updatedStatus = this.#manager.updateProjectionFreshness(core.path, "fresh", {
          syncedAt,
          errorStage: null,
          errorCode: null,
        });
        if (updatedStatus) core.status = updatedStatus;
      } finally {
        this.#suppressStatusEmit = false;
      }
      core.ready = true;

      this.#emitSnapshot(reason);
      this.#emitDelta(core, "snapshot");
      this.#emitCoreAndMachineDocsInvalidated(core, reason === "resync" ? "resync" : "snapshot");
      this.#emitHostSync({
        path: core.path,
        coreId: core.coreId,
        reason: reason === "reconnect" ? "reconnect" : reason === "resync" ? "resync" : "initial",
      });

      // Register listeners after initial snapshot lands: flushes same-chunk buffered events in order, then handles same-chunk or later CLOSE (no TDZ).
      sub.onEvent((notification) => this.#handleEventNotification(core, session, notification));
      sub.onClose((error) => this.#handleSubscriptionClosed(core, session, sub, error));

      // After initial snapshot, run one guarded terminal.list { all: true } to fill in finished terminals and machines omitted from initial snapshot;
      // guarded by (snapshotGeneration, startSeq) and deletion tombstones so concurrent deltas are never overwritten or deleted terminals resurrected.
      if (sub.state === "open") {
        const snapGen = core.snapshotGeneration;
        const startSeq = core.seq;
        void this.#supplementDirectory(core, session, snapGen, startSeq, undefined, false).catch(
          () => {
            // Supplementary read timeouts/failures are handled as non-fatal degradation inside #supplementDirectory.
          },
        );
      }
    })();

    core.subscribing = run;
    try {
      await run;
    } catch (error) {
      if (
        !this.#closed &&
        this.#cores.get(core.path) === core &&
        session.state === "open" &&
        this.#manager.getOpenSession(core.path) === session &&
        core.ready
      ) {
        const code =
          error instanceof CoreSessionError
            ? error.code
            : error instanceof CoreRpcError && typeof error.kind === "string"
              ? error.kind
              : "subscribe_failed";
        this.#manager.updateProjectionFreshness(core.path, "stale", {
          errorStage: error instanceof CoreSessionError ? error.stage : "rpc",
          errorCode: code,
        });
        this.#scheduleResubscribe(core, session);
      }
      throw error;
    } finally {
      if (core.subscribing === run) core.subscribing = undefined;
    }
  }

  #handleSubscriptionClosed(
    core: ProjectedLocalCore,
    session: CoreRpcSession,
    subscription: CoreEventSubscription,
    error: CoreSessionError,
  ): void {
    if (this.#closed || this.#cores.get(core.path) !== core) return;
    if (core.subscription !== subscription) return;
    core.subscription = undefined;

    // Underlying control session already closed (true disconnect): let LocalCoreSessionManager handle reconnect instead of resubscribing here.
    if (session.state !== "open" || this.#manager.getOpenSession(core.path) !== session) {
      return;
    }

    // Event stream dropped alone while control session remains open: retain last directory snapshot and mark syncing without declaring core unreachable.
    this.#emitDiagnostic({
      kind: "degraded",
      scope: "local_core",
      stage: error.code === "timeout" ? "heartbeat" : "close",
      code: error.code,
      outcome: "stale",
      sockets: [core.path],
      generation: session.generation,
    });
    const status = this.#manager.updateProjectionFreshness(core.path, "syncing", {
      errorStage: "stream",
      errorCode: error.code,
    });
    if (status) core.status = status;

    if (error.code === "timeout") {
      // Event channel idle for too long: verify core is still alive via unified active probe; if probing fails, probeNow terminates the session into true disconnect handling.
      void session
        .probeNow("manual")
        .finally(() => {
          if (
            !this.#closed &&
            this.#cores.get(core.path) === core &&
            session.state === "open" &&
            this.#manager.getOpenSession(core.path) === session
          ) {
            this.#scheduleResubscribe(core, session);
          }
        })
        .catch(() => {
          // A failed probe closes the session. A probe canceled by suspend leaves it open for resubscribe.
        });
      return;
    }

    this.#scheduleResubscribe(core, session);
  }

  #scheduleResubscribe(core: ProjectedLocalCore, session: CoreRpcSession): void {
    if (
      this.#closed ||
      core.resubscribeTimer ||
      core.subscription?.state === "open" ||
      session.state !== "open" ||
      this.#manager.getOpenSession(core.path) !== session
    ) {
      return;
    }

    const delay = computeReconnectDelay(core.resubscribeAttempt, {
      baseDelayMs: this.#resubscribeBaseDelayMs,
      maxDelayMs: this.#resubscribeMaxDelayMs,
      ...(this.#random && { random: this.#random }),
    });
    core.resubscribeAttempt += 1;
    core.resubscribeTimer = setTimeout(() => {
      core.resubscribeTimer = undefined;
      if (
        this.#closed ||
        this.#cores.get(core.path) !== core ||
        session.state !== "open" ||
        this.#manager.getOpenSession(core.path) !== session
      ) {
        return;
      }
      void this.#startSubscription(core, session, "resync").catch(() => {
        // Failures schedule the next backoff resubscribe inside #startSubscription.
      });
    }, delay);
  }

  #handleEventNotification(
    core: ProjectedLocalCore,
    session: CoreRpcSession,
    notification: CoreEventNotification,
  ): void {
    if (this.#closed || this.#cores.get(core.path) !== core) return;
    if (notification.generation !== core.sessionGeneration) return;
    if (notification.kind === "heartbeat") return;

    if (notification.kind === "missed") {
      this.#snapshotOnlineMachineTerminals(core);
      if (this.#hostSyncListeners.size > 0 && core.machines.length > 0) {
        core.pendingMachineVerify = true;
      }
      core.snapshotGeneration += 1;
      core.seq = notification.seq;
      this.#clearAllTitleThrottles(core);
      core.deletedSeq.clear();
      core.terminals.clear();
      for (const raw of parseRawTerminals(notification.terminals)) {
        if (this.#isBlockedAddress(core, raw.address)) continue;
        core.terminals.set(raw.address, { raw, seq: notification.seq });
      }
      const syncedAt = this.#now();
      this.#suppressStatusEmit = true;
      try {
        const updatedStatus = this.#manager.updateProjectionFreshness(core.path, "fresh", {
          syncedAt,
          errorStage: null,
          errorCode: null,
        });
        if (updatedStatus) core.status = updatedStatus;
      } finally {
        this.#suppressStatusEmit = false;
      }

      this.#emitSnapshot("missed");
      this.#emitDelta(core, "missed");
      this.#emitCoreAndMachineDocsInvalidated(core, "missed");
      this.#emitHostSync({
        path: core.path,
        coreId: core.coreId,
        reason: "missed",
      });

      const snapGen = core.snapshotGeneration;
      const startSeq = core.seq;
      void this.#supplementDirectory(core, session, snapGen, startSeq, undefined, false).catch(
        () => undefined,
      );
      return;
    }

    // Strict monotonic sequence filter: ignore duplicate or late events with seq <= current seq.
    if (notification.seq <= core.seq) return;
    core.seq = notification.seq;

    if (notification.type === "doc") {
      const parsed = docEventDataSchema.safeParse(notification.data);
      if (parsed.success) {
        this.#emitDocInvalidated({
          coreId: core.coreId,
          docName: parsed.data.name,
          ...(parsed.data.version !== undefined && { version: parsed.data.version }),
          reason: "event",
        });
      }
      return;
    }

    const address = notification.terminal;
    if (!address) return;
    if (this.#isBlockedAddress(core, address)) return;
    const slash = address.indexOf("/");
    if (slash > 0) {
      const machineName = address.slice(0, slash);
      if (!core.machines.some((machine) => machine.name === machineName)) {
        this.#emitHostSync({ path: core.path, coreId: core.coreId, reason: "event" });
      }
    }

    if (notification.type === "size") {
      const grid = terminalSizeSchema.safeParse(notification.data);
      const resolved = this.#resolveTarget(core, address);
      if (!grid.success || !resolved) return;
      for (const listener of this.#sizeListeners)
        listener({ coreId: resolved.coreId, address: resolved.localAddress, ...grid.data });
      return;
    }

    if (notification.type === "created") {
      const parsed = coreRawTerminalSchema.safeParse(notification.data);
      if (!parsed.success) {
        void this.#supplementTerminal(
          core,
          session,
          address,
          core.snapshotGeneration,
          notification.seq,
        );
        return;
      }
      const raw = normalizeRawTerminal(parsed.data);
      const tombstone = core.deletedSeq.get(raw.address);
      if (tombstone !== undefined && tombstone >= notification.seq) return;
      this.#clearTitleThrottle(core, raw.address);
      core.terminals.set(raw.address, { raw, seq: notification.seq });
      this.#emitTerminalUpsert(core, raw);
      this.#emitDelta(core, "event", raw.address, "created");
      return;
    }

    if (notification.type === "removed") {
      this.#clearTitleThrottle(core, address);
      core.deletedSeq.set(address, notification.seq);
      const existed = core.terminals.delete(address);
      if (existed) {
        this.#emitTerminalRemove(core, address);
        this.#emitDelta(core, "event", address, "removed");
      }
      return;
    }

    if (notification.type === "finished" || notification.type === "exited") {
      const pendingTitle = this.#clearTitleThrottle(core, address);
      const details = finishedEventDataSchema.safeParse(notification.data);
      const existing = core.terminals.get(address);
      if (existing) {
        const updated: CoreRawTerminal = {
          ...existing.raw,
          ...(pendingTitle !== undefined ? { title: pendingTitle.title } : {}),
          state: "finished",
          ...(details.success && details.data.exit_code !== undefined
            ? { exit_code: details.data.exit_code }
            : {}),
          ...(details.success && details.data.finished_ms !== undefined
            ? { finished_ms: details.data.finished_ms }
            : {}),
        };
        core.terminals.set(address, { raw: updated, seq: notification.seq });
        this.#emitTerminalUpsert(core, updated);
        this.#emitDelta(core, "event", address, notification.type);
        const missingExitDetails =
          !details.success ||
          (details.data.exit_code === undefined && details.data.finished_ms === undefined);
        if (missingExitDetails) {
          void this.#supplementTerminal(
            core,
            session,
            address,
            core.snapshotGeneration,
            notification.seq,
          );
        }
      } else {
        // Event refers to a finished terminal missing from the current index: fetch on demand via terminal.get.
        void this.#supplementTerminal(
          core,
          session,
          address,
          core.snapshotGeneration,
          notification.seq,
        );
      }
      return;
    }

    if (notification.type === "title") {
      const parsed = titleEventDataSchema.safeParse(notification.data);
      const existing = core.terminals.get(address);
      if (parsed.success && existing) {
        const rawTitle = typeof parsed.data === "string" ? parsed.data : parsed.data.title;
        const nextTitle = shownTitle(rawTitle);
        const throttle = core.titleThrottles.get(address);
        if (throttle?.timer !== undefined) {
          throttle.pending = { title: nextTitle, seq: notification.seq };
          return;
        }
        const currentTitle = existing.raw.title ?? "";
        if (nextTitle === currentTitle) {
          existing.seq = Math.max(existing.seq, notification.seq);
          return;
        }
        const updated: CoreRawTerminal = { ...existing.raw, title: nextTitle };
        core.terminals.set(address, { raw: updated, seq: notification.seq });
        this.#emitTerminalUpsert(core, updated);
        this.#emitDelta(core, "event", address, "title");
        if (this.#titleThrottleMs > 0) {
          const entry: TitleThrottleEntry = throttle ?? { timer: undefined, pending: undefined };
          entry.pending = undefined;
          entry.timer = setTimeout(() => {
            this.#flushTitleThrottle(core, address);
          }, this.#titleThrottleMs);
          core.titleThrottles.set(address, entry);
        }
      }
      return;
    }

    if (notification.type === "labels") {
      const parsed = labelsEventDataSchema.safeParse(notification.data);
      const existing = core.terminals.get(address);
      if (parsed.success && existing) {
        const before = projectTerminal(existing.raw, existing.raw.address, this.#resolveProgram);
        const updated: CoreRawTerminal = { ...existing.raw, labels: parsed.data.labels };
        core.terminals.set(address, { raw: updated, seq: notification.seq });
        const after = projectTerminal(updated, updated.address, this.#resolveProgram);
        if (!sameProjectedTerminal(before, after)) {
          this.#emitTerminalUpsert(core, updated);
        }
        this.#emitDelta(core, "event", address, "labels");
      }
      return;
    }

    if (notification.type === "foreground") {
      const parsed = foregroundEventDataSchema.safeParse(notification.data);
      const existing = core.terminals.get(address);
      if (parsed.success && existing) {
        const before = projectTerminal(existing.raw, existing.raw.address, this.#resolveProgram);
        const updated: CoreRawTerminal = {
          ...existing.raw,
          foreground: parsed.data ?? null,
        };
        core.terminals.set(address, { raw: updated, seq: notification.seq });
        const after = projectTerminal(updated, updated.address, this.#resolveProgram);
        if (!sameProjectedTerminal(before, after)) {
          this.#emitTerminalUpsert(core, updated);
        }
        this.#emitDelta(core, "event", address, "foreground");
      }
      return;
    }

    if (notification.type === "status") {
      const parsed = statusEventDataSchema.safeParse(notification.data);
      const existing = core.terminals.get(address);
      if (existing) {
        if (parsed.success && "status" in parsed.data) {
          const before = projectTerminal(existing.raw, existing.raw.address, this.#resolveProgram);
          const updated: CoreRawTerminal = {
            ...existing.raw,
            status: parsed.data.status ?? null,
          };
          core.terminals.set(address, { raw: updated, seq: notification.seq });
          const after = projectTerminal(updated, updated.address, this.#resolveProgram);
          if (!sameProjectedTerminal(before, after)) {
            this.#emitTerminalUpsert(core, updated);
          }
        } else {
          existing.seq = notification.seq;
        }
        this.#emitDelta(core, "event", address, "status");
      }
      return;
    }

    if (notification.type === "restarted") {
      const existing = core.terminals.get(address);
      if (existing) {
        const updated: CoreRawTerminal = {
          ...existing.raw,
          state: "live",
          exit_code: null,
          finished_ms: null,
        };
        core.terminals.set(address, { raw: updated, seq: notification.seq });
        this.#emitTerminalUpsert(core, updated);
        this.#emitDelta(core, "event", address, "restarted");
      }
      return;
    }

    // status / turn / keep / lost, etc.: keep the latest seq and notify downstream consumers (such as Inbox).
    const existing = core.terminals.get(address);
    if (existing) {
      existing.seq = notification.seq;
      this.#emitDelta(core, "event", address, notification.type);
    }
  }

  /**
   * On-demand supplementary read (`terminal.list { all: true }`): fills in finished terminals and machine targets missed by event snapshots.
   * Concurrent delta updates and removals are protected by `(startSnapGen, startSeq)` and `deletedSeq` tombstones so stale replies never overwrite or resurrect them.
   */
  async #supplementDirectory(
    core: ProjectedLocalCore,
    session: CoreRpcSession,
    startSnapGen: number,
    startSeq: number,
    signal: AbortSignal | undefined,
    rethrowFatal: boolean,
  ): Promise<void> {
    const callStartedAt = this.#now();
    try {
      const reply = await readSessionDirectory(session, {
        finished: true,
        timeoutMs: this.#supplementaryTimeoutMs,
        ...(signal && { signal }),
      });
      if (
        this.#closed ||
        this.#cores.get(core.path) !== core ||
        core.snapshotGeneration !== startSnapGen ||
        this.#manager.getOpenSession(core.path) !== session
      ) {
        return;
      }

      const parsed = coreDirectoryReplySchema.safeParse(reply);
      if (!parsed.success) return;

      if (!core.pendingMachineVerify) {
        this.#snapshotOnlineMachineTerminals(core);
      }
      const nextMachines = parseMachines(parsed.data.machines);
      let machinesChanged = false;
      if (this.#hostSyncListeners.size > 0) {
        // When MachineTargetProjection is attached, route through permanent identity verification and state machine instead of raw overwrite.
        this.#emitHostSync({
          path: core.path,
          coreId: core.coreId,
          reason: "resync",
          fallbackMachines: nextMachines,
        });
      } else {
        machinesChanged = JSON.stringify(core.machines) !== JSON.stringify(nextMachines);
        if (machinesChanged) {
          core.machines = nextMachines;
        }
      }

      let terminalsChanged = false;
      const seenAddresses = new Set<string>();
      for (const raw of parseRawTerminals(parsed.data.terminals ?? [])) {
        if (this.#isBlockedAddress(core, raw.address)) continue;
        seenAddresses.add(raw.address);
        // Anti-resurrection: if a removed event arrived after this query started, never resurrect it from a stale supplementary read.
        const removedAt = core.deletedSeq.get(raw.address);
        if (removedAt !== undefined && removedAt > startSeq) continue;

        const existing = core.terminals.get(raw.address);
        // Anti-overwrite: if a newer event updated this entry after this query started, keep the newer event fact instead of overwriting with stale read data.
        if (existing && existing.seq > startSeq) continue;

        const merged = mergeRawTerminal(existing?.raw, raw);
        if (
          !existing ||
          !sameProjectedTerminal(
            projectTerminal(existing.raw, existing.raw.address, this.#resolveProgram),
            projectTerminal(merged, merged.address, this.#resolveProgram),
          )
        ) {
          terminalsChanged = true;
        }
        core.terminals.set(raw.address, { raw: merged, seq: existing?.seq ?? startSeq });
      }

      // Prune stale terminals missing from the full supplementary read with seq <= startSeq (reconciles exited/removed terminals after machine recovery);
      // entries created or updated by live events after the query started (seq > startSeq) are preserved.
      for (const [address, existing] of core.terminals.entries()) {
        if (seenAddresses.has(address)) continue;
        if (existing.seq > startSeq) continue;
        this.#clearTitleThrottle(core, address);
        core.terminals.delete(address);
        terminalsChanged = true;
      }

      const wasDegraded = core.status.freshness !== "fresh";
      const syncedAt = this.#now();
      this.#suppressStatusEmit = true;
      try {
        const updatedStatus = this.#manager.updateProjectionFreshness(core.path, "fresh", {
          syncedAt,
          errorStage: null,
          errorCode: null,
        });
        if (updatedStatus) core.status = updatedStatus;
      } finally {
        this.#suppressStatusEmit = false;
      }

      if (machinesChanged || terminalsChanged) {
        this.#emitSnapshot("resync");
        this.#emitDelta(core, "snapshot");
        if (machinesChanged) {
          this.#emitMachineDocsInvalidated(core, "resync");
        }
      } else if (wasDegraded) {
        this.#emitStatus();
      }
    } catch (error) {
      if (signal?.aborted) {
        if (rethrowFatal) throw error;
        return;
      }
      if (
        this.#closed ||
        this.#cores.get(core.path) !== core ||
        core.snapshotGeneration !== startSnapGen
      ) {
        return;
      }

      const transient = isCoreRpcTimeout(error) || error instanceof CoreRpcError;
      if (transient && session.state === "open") {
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
          sockets: [core.path],
          durationMs,
          generation: session.generation,
        });
        const alive = await this.#verifySessionAlive(session, callStartedAt, signal);
        if (
          alive &&
          session.state === "open" &&
          this.#manager.getOpenSession(core.path) === session
        ) {
          const updated = this.#manager.updateProjectionFreshness(core.path, "stale", {
            errorStage: error instanceof CoreSessionError ? error.stage : "rpc",
            errorCode: code,
          });
          if (updated) core.status = updated;
          return;
        }
      }

      if (rethrowFatal) throw error;
    }
  }

  /**
   * Single-terminal on-demand supplementary read (`terminal.get`), strictly guarded by `(startSnapGen, startSeq)` and `deletedSeq`
   * so stale replies never overwrite concurrent updates or resurrect removals.
   */
  async #supplementTerminal(
    core: ProjectedLocalCore,
    session: CoreRpcSession,
    address: string,
    startSnapGen: number,
    startSeq: number,
  ): Promise<void> {
    try {
      const rawReply = await readSessionTerminal(session, address);
      if (
        this.#closed ||
        this.#cores.get(core.path) !== core ||
        core.snapshotGeneration !== startSnapGen ||
        this.#manager.getOpenSession(core.path) !== session
      ) {
        return;
      }

      // Deletion tombstone check: if a removed event arrived during the query, never resurrect.
      const removedAt = core.deletedSeq.get(address);
      if (removedAt !== undefined && removedAt > startSeq) return;

      const existing = core.terminals.get(address);
      // Concurrent update protection: if a newer event landed during the query, never overwrite with stale query data.
      if (existing && existing.seq > startSeq) return;

      if (rawReply === undefined) {
        if (existing) {
          this.#clearTitleThrottle(core, address);
          core.terminals.delete(address);
          this.#emitTerminalRemove(core, address);
          this.#emitDelta(core, "event", address, "removed");
        }
        return;
      }

      const parsed = coreRawTerminalSchema.safeParse(rawReply);
      if (!parsed.success) return;
      const merged = mergeRawTerminal(existing?.raw, normalizeRawTerminal(parsed.data));
      core.terminals.set(address, { raw: merged, seq: existing?.seq ?? startSeq });
      this.#emitTerminalUpsert(core, merged);
      this.#emitDelta(core, "event", address, "supplement");
    } catch {
      // Single-terminal supplementary read failure does not disrupt the main event stream.
    }
  }

  async #verifySessionAlive(
    session: CoreRpcSession,
    sinceAt: number,
    signal?: AbortSignal,
  ): Promise<boolean> {
    if (session.lastActivityAt > sinceAt && session.state === "open") return true;
    try {
      await session.probeNow("manual", signal);
      return session.state === "open";
    } catch {
      return false;
    }
  }

  #clearTitleThrottle(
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

  #clearAllTitleThrottles(core: ProjectedLocalCore): void {
    for (const throttle of core.titleThrottles.values()) {
      if (throttle.timer !== undefined) {
        clearTimeout(throttle.timer);
      }
    }
    core.titleThrottles.clear();
  }

  #flushTitleThrottle(core: ProjectedLocalCore, address: string): void {
    const throttle = core.titleThrottles.get(address);
    if (!throttle) return;
    throttle.timer = undefined;
    const pending = throttle.pending;
    throttle.pending = undefined;
    if (this.#closed || this.#cores.get(core.path) !== core || !pending) {
      core.titleThrottles.delete(address);
      return;
    }
    const existing = core.terminals.get(address);
    if (
      !existing ||
      existing.raw.state === "finished" ||
      this.#isBlockedAddress(core, address) ||
      pending.title === (existing.raw.title ?? "")
    ) {
      core.titleThrottles.delete(address);
      return;
    }
    const updated: CoreRawTerminal = { ...existing.raw, title: pending.title };
    core.terminals.set(address, { raw: updated, seq: Math.max(existing.seq, pending.seq) });
    this.#emitTerminalUpsert(core, updated);
    this.#emitDelta(core, "event", address, "title");
    if (this.#titleThrottleMs > 0) {
      throttle.timer = setTimeout(() => {
        this.#flushTitleThrottle(core, address);
      }, this.#titleThrottleMs);
    } else {
      core.titleThrottles.delete(address);
    }
  }

  #isBlockedAddress(core: ProjectedLocalCore, fullAddress: string): boolean {
    const slash = fullAddress.indexOf("/");
    if (slash <= 0) return false;
    return core.blockedMachineNames.has(fullAddress.slice(0, slash));
  }

  #snapshotOnlineMachineTerminals(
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

  #collectViewTerminals(core: ProjectedLocalCore): CoreRawTerminal[] {
    const result: CoreRawTerminal[] = [];
    const seen = new Set<string>();
    for (const { raw } of core.terminals.values()) {
      if (this.#isBlockedAddress(core, raw.address)) continue;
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

  #emitHostSync(event: HostSyncTriggerEvent): void {
    for (const listener of this.#hostSyncListeners) {
      listener(event);
    }
  }

  #resolveTarget(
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

  #emitTerminalUpsert(core: ProjectedLocalCore, raw: CoreRawTerminal): void {
    const resolved = this.#resolveTarget(core, raw.address);
    if (!resolved) return;
    this.#revision += 1;
    const event: EnvironmentStreamEvent = {
      kind: "delta",
      revision: this.#revision,
      generation: this.#generation,
      coreId: resolved.coreId,
      upserts: [projectTerminal(raw, resolved.localAddress, this.#resolveProgram)],
    };
    this.#broadcastStream(event);
  }

  #emitTerminalRemove(core: ProjectedLocalCore, fullAddress: string): void {
    const resolved = this.#resolveTarget(core, fullAddress);
    if (!resolved) return;
    this.#revision += 1;
    const event: EnvironmentStreamEvent = {
      kind: "delta",
      revision: this.#revision,
      generation: this.#generation,
      coreId: resolved.coreId,
      removes: [resolved.localAddress],
    };
    this.#broadcastStream(event);
  }

  #emitSnapshot(reason: EnvironmentSnapshotReason): void {
    this.#revision += 1;
    const { directory, localCore, machines } = this.#buildDirectory();
    const event: EnvironmentStreamEvent = {
      kind: "snapshot",
      revision: this.#revision,
      generation: this.#generation,
      reason,
      directory,
      localCore,
      machines,
    };
    this.#broadcastStream(event);
  }

  #emitStatus(): void {
    const readyCores = [...this.#cores.values()].filter((core) => core.ready);
    if (readyCores.length === 0) return;
    this.#revision += 1;
    const { localCore, machines } = this.#buildDirectory();
    const event: EnvironmentStreamEvent = {
      kind: "status",
      revision: this.#revision,
      generation: this.#generation,
      localCore,
      freshness: localCore.freshness,
      machines,
    };
    this.#broadcastStream(event);
  }

  #broadcastStream(event: EnvironmentStreamEvent): void {
    for (const listener of this.#streamListeners) {
      listener(event);
    }
  }

  #emitDelta(
    core: ProjectedLocalCore,
    origin: EnvironmentDeltaOrigin,
    changedAddress?: string,
    eventType?: string,
  ): void {
    if (this.#deltaListeners.size === 0) return;
    const terminals = new Map<string, CoreRawTerminal>();
    for (const [address, entry] of core.terminals) {
      if (this.#isBlockedAddress(core, address)) continue;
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
    for (const listener of this.#deltaListeners) {
      listener(delta);
    }
  }

  #emitCoreRemoved(core: ProjectedLocalCore): void {
    if (this.#deltaListeners.size === 0) return;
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
    for (const listener of this.#deltaListeners) {
      listener(delta);
    }
  }

  #emitCoreAndMachineDocsInvalidated(
    core: ProjectedLocalCore,
    reason: DocInvalidatedEvent["reason"],
  ): void {
    this.#emitDocInvalidated({
      coreId: core.coreId,
      docName: "herdr-app",
      reason,
    });
    this.#emitMachineDocsInvalidated(core, reason);
  }

  #emitMachineDocsInvalidated(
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
      this.#emitDocInvalidated({
        coreId: machine.id,
        docName: "herdr-app",
        reason,
      });
    }
  }

  #emitDocInvalidated(event: DocInvalidatedEvent): void {
    for (const listener of this.#docListeners) {
      listener(event);
    }
  }

  #emitDiagnostic(event: CoreLogRecordInput): void {
    this.#onDiagnostic?.(event);
  }

  #buildDirectory(): {
    directory: EnvironmentDirectory;
    localCore: LocalCoreStatus;
    machines: MachineTargetStatus[];
  } {
    const cores: ProjectedCoreDirectory[] = [];
    const seen = new Set<string>();
    const localStatuses: LocalCoreStatus[] = [];

    for (const core of this.#cores.values()) {
      if (!core.ready || seen.has(core.coreId)) continue;
      seen.add(core.coreId);
      const status = this.#manager.status(core.path) ?? core.status;
      localStatuses.push(status);
      const localTerminals: ProjectedTerminal[] = [];
      for (const { raw } of core.terminals.values()) {
        if (raw.address.includes("/")) continue;
        localTerminals.push(projectTerminal(raw, raw.address, this.#resolveProgram));
      }
      cores.push({
        coreId: core.coreId,
        name: coreDisplayName(core.path),
        freshness: status.freshness,
        terminals: localTerminals,
      });
    }

    type MachineCandidate = {
      order: number;
      sourceCoreId: string;
      machine: CoreMachine;
      status: MachineTargetStatus | undefined;
      terminals: ProjectedTerminal[];
      freshness: DirectoryFreshness;
    };
    const candidates: MachineCandidate[] = [];
    let order = 0;
    for (const core of this.#cores.values()) {
      if (!core.ready) continue;
      const hostStatus = this.#manager.status(core.path) ?? core.status;
      for (const machine of core.machines) {
        if (!machine.name || machine.name.includes("/")) continue;
        const prefix = `${machine.name}/`;
        const customStatus = core.machineStatuses.get(machine.id);
        const identityMismatch =
          customStatus?.state === "identity_mismatch" || core.blockedMachineNames.has(machine.name);
        const isConnected = !identityMismatch && machine.state === "connected";

        const machineTerminals: ProjectedTerminal[] = [];
        if (isConnected && !core.pendingMachineVerify) {
          const liveRaw: CoreRawTerminal[] = [];
          for (const { raw } of core.terminals.values()) {
            if (!raw.address.startsWith(prefix)) continue;
            liveRaw.push(raw);
            machineTerminals.push(
              projectTerminal(raw, raw.address.slice(prefix.length), this.#resolveProgram),
            );
          }
          if (liveRaw.length > 0) {
            core.staleMachineTerminals.set(machine.id, liveRaw);
          }
        } else {
          // While disconnected, identity-mismatched, or awaiting permanent identity check after missed, retain the last valid snapshot without mixing unverified same-named terminals.
          const cached = core.staleMachineTerminals.get(machine.id) ?? [];
          for (const raw of cached) {
            const localAddr = raw.address.includes("/")
              ? raw.address.slice(raw.address.indexOf("/") + 1)
              : raw.address;
            machineTerminals.push(projectTerminal(raw, localAddr, this.#resolveProgram));
          }
        }
        const effectiveFreshness: DirectoryFreshness =
          customStatus?.freshness ?? (isConnected ? hostStatus.freshness : "stale");
        candidates.push({
          order: order++,
          sourceCoreId: core.coreId,
          machine,
          status: customStatus,
          terminals: machineTerminals,
          freshness: effectiveFreshness,
        });
      }
    }

    const rank = (candidate: MachineCandidate) =>
      (candidate.status?.state === "identity_mismatch"
        ? 4
        : candidate.machine.state === "connected"
          ? 0
          : 2) + (candidate.terminals.length ? 0 : 1);
    const chosen = new Map<string, MachineCandidate>();
    for (const candidate of candidates) {
      const current = chosen.get(candidate.machine.id);
      if (!current || rank(candidate) < rank(current)) chosen.set(candidate.machine.id, candidate);
    }

    const machines: MachineTargetStatus[] = [];
    for (const candidate of [...chosen.values()].sort((a, b) => a.order - b.order)) {
      if (seen.has(candidate.machine.id)) continue;
      seen.add(candidate.machine.id);
      const normalizedState =
        candidate.status?.state ?? normalizeMachineTargetState(candidate.machine.state);
      const rawState = candidate.status?.rawState ?? candidate.machine.state;
      const reportedState =
        normalizedState === "identity_mismatch" ? "identity_mismatch" : candidate.machine.state;
      cores.push({
        coreId: candidate.machine.id,
        name: candidate.machine.name,
        freshness: candidate.freshness,
        machine: {
          id: candidate.machine.id,
          name: candidate.machine.name,
          state: reportedState,
          ...(rawState && { rawState }),
          since: candidate.status?.since ?? candidate.machine.since_ms,
          why: candidate.status?.why ?? candidate.machine.why,
          host: candidate.status?.host ?? candidate.machine.host,
          version: candidate.status?.version ?? candidate.machine.version,
          ...(candidate.status?.generation !== undefined && {
            generation: candidate.status.generation,
          }),
          ...(candidate.status?.lastSyncedAt !== undefined && {
            lastSyncedAt: candidate.status.lastSyncedAt,
          }),
          ...(candidate.status?.expectedId !== undefined && {
            expectedId: candidate.status.expectedId,
          }),
          ...(candidate.status?.actualId !== undefined && {
            actualId: candidate.status.actualId,
          }),
        },
        terminals: candidate.terminals,
      });
      machines.push(
        candidate.status ?? {
          id: candidate.machine.id,
          name: candidate.machine.name,
          sourceCoreId: candidate.sourceCoreId,
          state: normalizedState,
          rawState,
          freshness: candidate.freshness,
          since: candidate.machine.since_ms,
          why: candidate.machine.why,
          host: candidate.machine.host,
          version: candidate.machine.version,
        },
      );
    }

    const aggregated = aggregateLocalStatus(localStatuses, this.#generation);
    return {
      localCore: aggregated,
      machines,
      directory: {
        environmentId: this.#environmentId,
        name: this.#environmentName(),
        freshness: aggregated.freshness,
        coreStatus: aggregated,
        cores,
      },
    };
  }
}

function aggregateLocalStatus(
  statuses: readonly LocalCoreStatus[],
  generation: number,
): LocalCoreStatus {
  if (statuses.length === 0) {
    return {
      state: "connecting",
      generation,
      freshness: "syncing",
      lastSyncedAt: null,
    };
  }
  const unreachable = statuses.find((status) => status.state === "unreachable");
  const reconnecting = statuses.find((status) => status.state === "reconnecting");
  const stale = statuses.find((status) => status.freshness === "stale");
  const syncing = statuses.find((status) => status.freshness === "syncing");
  const primary = unreachable ?? reconnecting ?? stale ?? syncing ?? statuses[0]!;
  const freshness: DirectoryFreshness = stale ? "stale" : syncing ? "syncing" : "fresh";
  return {
    ...primary,
    freshness,
  };
}
