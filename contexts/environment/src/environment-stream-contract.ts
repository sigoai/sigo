import { z } from "zod";

// Unified environment projection stream and local core session status contract (frozen in SIGO-258, shared by Stage 4 machine targets/layout/Inbox and Stage 5 Web/Mobile):
// - Endpoint path matches the Relay 3-segment lowercase regex `/^\/api\/[a-z]+(?:\/[a-z]+){0,2}$/`.
// - First frame is a full snapshot with `revision` / `generation`, followed sequentially by `delta` or `status` and `heartbeat`.
// - When the client falls behind or reconnects, the server emits a new `snapshot` to converge.

/** Connection state of the shared local core control session (determined by Host daemon and consumed by all clients). */
export const localCoreConnectionStateSchema: z.ZodEnum<{
  connecting: "connecting";
  connected: "connected";
  reconnecting: "reconnecting";
  unreachable: "unreachable";
}> = z.enum(["connecting", "connected", "reconnecting", "unreachable"]);
export type LocalCoreConnectionState = z.infer<typeof localCoreConnectionStateSchema>;

/** Directory projection freshness: `stale` / `syncing` indicates retaining the last snapshot while the local core session is live or reconciling. */
export const directoryFreshnessSchema: z.ZodEnum<{
  fresh: "fresh";
  stale: "stale";
  syncing: "syncing";
}> = z.enum(["fresh", "stale", "syncing"]);
export type DirectoryFreshness = z.infer<typeof directoryFreshnessSchema>;

/** Core session failure stage (aligned with `@sigo/hc-rpc`, shared by connection status and diagnostic logs). */
export const coreSessionStageSchema: z.ZodEnum<{
  connect: "connect";
  handshake: "handshake";
  rpc: "rpc";
  heartbeat: "heartbeat";
  stream: "stream";
  identity: "identity";
}> = z.enum(["connect", "handshake", "rpc", "heartbeat", "stream", "identity"]);
export type CoreSessionStage = z.infer<typeof coreSessionStageSchema>;

/** Summary of local core session connection status and directory freshness (shared by directory responses and the environment projection stream). */
export const localCoreStatusSchema: z.ZodObject<{
  state: typeof localCoreConnectionStateSchema;
  generation: z.ZodNumber;
  freshness: typeof directoryFreshnessSchema;
  lastSyncedAt: z.ZodNullable<z.ZodNumber>;
  lastErrorStage: z.ZodOptional<z.ZodNullable<typeof coreSessionStageSchema>>;
  lastErrorCode: z.ZodOptional<z.ZodNullable<z.ZodString>>;
  attempt: z.ZodOptional<z.ZodNumber>;
  nextRetryAt: z.ZodOptional<z.ZodNullable<z.ZodNumber>>;
  suspended: z.ZodOptional<z.ZodBoolean>;
  lastRecoveredAt: z.ZodOptional<z.ZodNullable<z.ZodNumber>>;
}> = z.object({
  state: localCoreConnectionStateSchema,
  generation: z.number().int().nonnegative(),
  freshness: directoryFreshnessSchema,
  lastSyncedAt: z.number().int().nonnegative().nullable(),
  lastErrorStage: coreSessionStageSchema.nullable().optional(),
  lastErrorCode: z.string().max(64).nullable().optional(),
  attempt: z.number().int().nonnegative().optional(),
  nextRetryAt: z.number().int().nonnegative().nullable().optional(),
  suspended: z.boolean().optional(),
  lastRecoveredAt: z.number().int().nonnegative().nullable().optional(),
});
export type LocalCoreStatus = z.infer<typeof localCoreStatusSchema>;

/** Unified environment projection stream endpoint (NDJSON, POST). */
export const ENVIRONMENT_STREAM_PATH = "/api/environment/stream";

const referencePart = z.string().min(1).max(128);

/** Program running in a projected terminal (matches `terminalProgramSchema` in `@sigo/terminals/contract`). */
export const projectedTerminalProgramSchema: z.ZodObject<{
  key: z.ZodString;
  name: z.ZodString;
  agent: z.ZodBoolean;
}> = z.object({
  key: z.string().max(256),
  name: z.string().max(256),
  agent: z.boolean(),
});
export type ProjectedTerminalProgram = z.infer<typeof projectedTerminalProgramSchema>;

/** Label on a Codex Sigo launched with its Chat hook: the launch token the hook reports under (ADR-0012). */
export const CODEX_CHAT_LABEL: string = "sigo.codex-chat";
/** Label on a terminal Sigo launched running the Chat bridge (`sigo chat <agent>`): the bridge agent (ADR-0012). */
export const CHAT_BRIDGE_LABEL: string = "sigo.chat-bridge";

/** Whether Sigo launched the terminal's agent with a Chat source: the Codex hook or the Chat bridge (`chatHook`). */
export function launchedWithChat(
  labels: Readonly<Record<string, string>> | null | undefined,
): boolean {
  return Boolean(labels?.[CODEX_CHAT_LABEL] || labels?.[CHAT_BRIDGE_LABEL]);
}

/** Core terminal label attached to per-root Scratch terminals, storing the canonical Files root path as its value (Decision 0113). */
export const SCRATCH_TERMINAL_LABEL = "sigo.scratch";

/** Readonly Scratch metadata derived server-side from the `sigo.scratch` label without exposing raw core labels to clients. */
export const projectedTerminalScratchSchema: z.ZodObject<{
  root: z.ZodString;
  foregroundBusy: z.ZodOptional<z.ZodBoolean>;
}> = z.object({
  root: z.string().min(1).max(4096),
  /** Whether a live Scratch terminal currently has a foreground process distinct from its root shell (including child shells and shell scripts). */
  foregroundBusy: z.boolean().optional(),
});
export type ProjectedTerminalScratch = z.infer<typeof projectedTerminalScratchSchema>;

export interface ScratchForegroundFacts {
  readonly state: "live" | "finished";
  readonly pid?: number | null | undefined;
  readonly argv?: readonly string[] | undefined;
  readonly foreground?:
    | {
        readonly pid?: number | null | undefined;
        readonly argv?: readonly string[] | undefined;
      }
    | null
    | undefined;
  readonly program?: Pick<ProjectedTerminalProgram, "key"> | undefined;
}

function sameArgv(a: readonly string[], b: readonly string[]): boolean {
  if (a.length !== b.length) return false;
  for (let index = 0; index < a.length; index += 1) {
    if (a[index] !== b[index]) return false;
  }
  return true;
}

/**
 * Derive whether a Scratch terminal has an active foreground process distinct from its root shell:
 * prefers comparing foreground PID against root terminal PID (catching child shells and shell scripts like `sh -c "sleep 100"` or `bash ./dev.sh`),
 * falls back to comparing foreground argv against root argv when PIDs are absent, and finally falls back to `program.key !== "shell"`.
 */
export function deriveScratchForegroundBusy(facts: ScratchForegroundFacts): boolean | undefined {
  if (facts.state !== "live") return false;
  if (facts.foreground === null) return false;
  if (facts.foreground === undefined) return undefined;
  if (facts.pid != null && facts.foreground.pid != null) {
    return facts.foreground.pid !== facts.pid;
  }
  if (facts.foreground.argv?.length && facts.argv?.length) {
    return !sameArgv(facts.foreground.argv, facts.argv);
  }
  if (facts.program !== undefined) {
    return facts.program.key !== "shell";
  }
  return false;
}

/** Derive readonly Scratch metadata from core terminal labels; returns undefined when unset, cleared, or over the path limit. */
export function scratchMetadataFromLabels(
  labels: Readonly<Record<string, string>> | undefined,
  facts?: ScratchForegroundFacts,
): ProjectedTerminalScratch | undefined {
  const root = labels?.[SCRATCH_TERMINAL_LABEL];
  if (!root || root.length > 4096) return undefined;
  if (!facts) return { root };
  const foregroundBusy = deriveScratchForegroundBusy(facts);
  return foregroundBusy === undefined ? { root } : { root, foregroundBusy };
}

/** Single terminal entry in the projection (matches `terminalSchema` in `@sigo/terminals/contract`). */
export const projectedTerminalSchema: z.ZodObject<{
  address: z.ZodString;
  name: z.ZodDefault<z.ZodNullable<z.ZodString>>;
  title: z.ZodDefault<z.ZodString>;
  state: z.ZodEnum<{ live: "live"; finished: "finished" }>;
  cwd: z.ZodOptional<z.ZodString>;
  exitCode: z.ZodOptional<z.ZodNullable<z.ZodNumber>>;
  finishedAt: z.ZodOptional<z.ZodNullable<z.ZodNumber>>;
  program: z.ZodOptional<typeof projectedTerminalProgramSchema>;
  chatHook: z.ZodOptional<z.ZodLiteral<true>>;
  scratch: z.ZodOptional<typeof projectedTerminalScratchSchema>;
}> = z.object({
  address: referencePart,
  name: z.string().nullable().default(null),
  title: z.string().default(""),
  state: z.enum(["live", "finished"]),
  cwd: z.string().max(4096).optional(),
  exitCode: z.number().int().nullable().optional(),
  finishedAt: z.number().int().nonnegative().nullable().optional(),
  program: projectedTerminalProgramSchema.optional(),
  /** Sigo launched this Codex with its Chat hook, so Chat can follow it; a Codex typed into a terminal cannot be. */
  chatHook: z.literal(true).optional(),
  scratch: projectedTerminalScratchSchema.optional(),
});
export type ProjectedTerminal = z.infer<typeof projectedTerminalSchema>;

/** Canonical machine target connection state: distinguishes connected, reconnecting, unreachable, and permanent identity_mismatch (SIGO-259). */
export const machineTargetConnectionStateSchema: z.ZodEnum<{
  connected: "connected";
  reconnecting: "reconnecting";
  unreachable: "unreachable";
  identity_mismatch: "identity_mismatch";
}> = z.enum(["connected", "reconnecting", "unreachable", "identity_mismatch"]);
export type MachineTargetConnectionState = z.infer<typeof machineTargetConnectionStateSchema>;

/** Normalize raw core machine state strings into the 4-state connection model; unknown strings map to unreachable. */
export function normalizeMachineTargetState(state: string): MachineTargetConnectionState {
  if (state === "connected") return "connected";
  if (state === "connecting" || state === "reconnecting") return "reconnecting";
  if (state === "identity_mismatch") return "identity_mismatch";
  return "unreachable";
}

/** Machine target summary in the projection (matches `coreMachineSchema` in `@sigo/terminals/contract`). */
export const projectedMachineSchema: z.ZodObject<{
  id: z.ZodString;
  name: z.ZodString;
  state: z.ZodString;
  rawState: z.ZodOptional<z.ZodNullable<z.ZodString>>;
  since: z.ZodNullable<z.ZodNumber>;
  why: z.ZodNullable<z.ZodString>;
  host: z.ZodNullable<z.ZodString>;
  version: z.ZodNullable<z.ZodString>;
  generation: z.ZodOptional<z.ZodNumber>;
  lastSyncedAt: z.ZodOptional<z.ZodNullable<z.ZodNumber>>;
  expectedId: z.ZodOptional<z.ZodString>;
  actualId: z.ZodOptional<z.ZodString>;
}> = z.object({
  id: referencePart,
  name: z.string().min(1).max(256),
  state: z.string().min(1).max(32),
  rawState: z.string().min(1).max(32).nullable().optional(),
  since: z.number().int().nonnegative().nullable(),
  why: z.string().max(4096).nullable(),
  host: z.string().max(256).nullable(),
  version: z.string().max(64).nullable(),
  generation: z.number().int().nonnegative().optional(),
  lastSyncedAt: z.number().int().nonnegative().nullable().optional(),
  expectedId: referencePart.optional(),
  actualId: referencePart.optional(),
});
export type ProjectedMachine = z.infer<typeof projectedMachineSchema>;

/** Single core directory in the projection (local core or `hc machine` target). */
export const projectedCoreDirectorySchema: z.ZodObject<{
  coreId: z.ZodString;
  name: z.ZodDefault<z.ZodString>;
  machine: z.ZodOptional<typeof projectedMachineSchema>;
  freshness: z.ZodOptional<typeof directoryFreshnessSchema>;
  terminals: z.ZodArray<typeof projectedTerminalSchema>;
}> = z.object({
  coreId: referencePart,
  name: z.string().max(256).default(""),
  machine: projectedMachineSchema.optional(),
  freshness: directoryFreshnessSchema.optional(),
  terminals: z.array(projectedTerminalSchema),
});
export type ProjectedCoreDirectory = z.infer<typeof projectedCoreDirectorySchema>;

/** Full environment directory in the projection (field-for-field aligned with `TerminalDirectory`). */
export const environmentDirectorySchema: z.ZodObject<{
  environmentId: z.ZodString;
  name: z.ZodDefault<z.ZodString>;
  freshness: z.ZodOptional<typeof directoryFreshnessSchema>;
  coreStatus: z.ZodOptional<typeof localCoreStatusSchema>;
  cores: z.ZodArray<typeof projectedCoreDirectorySchema>;
}> = z.object({
  environmentId: referencePart,
  name: z.string().max(64).default(""),
  freshness: directoryFreshnessSchema.optional(),
  coreStatus: localCoreStatusSchema.optional(),
  cores: z.array(projectedCoreDirectorySchema),
});
export type EnvironmentDirectory = z.infer<typeof environmentDirectorySchema>;

/** Four-scope status: independent machine target status (refined in SIGO-259 for isolated per-target display and recovery across clients). */
export const machineTargetStatusSchema: z.ZodObject<{
  id: z.ZodString;
  name: z.ZodString;
  sourceCoreId: z.ZodString;
  state: typeof machineTargetConnectionStateSchema;
  rawState: z.ZodOptional<z.ZodNullable<z.ZodString>>;
  freshness: typeof directoryFreshnessSchema;
  since: z.ZodDefault<z.ZodNullable<z.ZodNumber>>;
  why: z.ZodDefault<z.ZodNullable<z.ZodString>>;
  host: z.ZodDefault<z.ZodNullable<z.ZodString>>;
  version: z.ZodDefault<z.ZodNullable<z.ZodString>>;
  generation: z.ZodOptional<z.ZodNumber>;
  lastSyncedAt: z.ZodOptional<z.ZodNullable<z.ZodNumber>>;
  expectedId: z.ZodOptional<z.ZodString>;
  actualId: z.ZodOptional<z.ZodString>;
}> = z.object({
  id: referencePart,
  name: z.string().min(1).max(256),
  sourceCoreId: referencePart,
  state: machineTargetConnectionStateSchema,
  rawState: z.string().min(1).max(32).nullable().optional(),
  freshness: directoryFreshnessSchema,
  since: z.number().int().nonnegative().nullable().default(null),
  why: z.string().max(4096).nullable().default(null),
  host: z.string().max(256).nullable().default(null),
  version: z.string().max(64).nullable().default(null),
  generation: z.number().int().nonnegative().optional(),
  lastSyncedAt: z.number().int().nonnegative().nullable().optional(),
  expectedId: referencePart.optional(),
  actualId: referencePart.optional(),
});
export type MachineTargetStatus = z.infer<typeof machineTargetStatusSchema>;

/** Four-scope status: client-to-environment transport scope (maintained client-side for unified Stage 5 presentation). */
export const clientTransportScopeSchema: z.ZodEnum<{
  connected: "connected";
  reconnecting: "reconnecting";
  host_daemon_unavailable: "host_daemon_unavailable";
  relay_disconnected: "relay_disconnected";
  unauthorized: "unauthorized";
}> = z.enum([
  "connected",
  "reconnecting",
  "host_daemon_unavailable",
  "relay_disconnected",
  "unauthorized",
]);
export type ClientTransportScope = z.infer<typeof clientTransportScopeSchema>;

/** Four-scope status: per-pane terminal stream scope (maintained client-side for unified Stage 5 presentation). */
export const paneStreamScopeSchema: z.ZodEnum<{
  live: "live";
  paused: "paused";
  host_unavailable: "host_unavailable";
  disconnected: "disconnected";
  finished: "finished";
}> = z.enum(["live", "paused", "host_unavailable", "disconnected", "finished"]);
export type PaneStreamScope = z.infer<typeof paneStreamScopeSchema>;

/** Snapshot emission reason: initial frame, event resync, lagged consumer catch-up, reconnect, or core `missed`. */
export const environmentSnapshotReasonSchema: z.ZodEnum<{
  initial: "initial";
  resync: "resync";
  lagged: "lagged";
  reconnect: "reconnect";
  missed: "missed";
}> = z.enum(["initial", "resync", "lagged", "reconnect", "missed"]);
export type EnvironmentSnapshotReason = z.infer<typeof environmentSnapshotReasonSchema>;

type EnvironmentStreamSnapshotSchema = z.ZodObject<{
  kind: z.ZodLiteral<"snapshot">;
  revision: z.ZodNumber;
  generation: z.ZodNumber;
  reason: typeof environmentSnapshotReasonSchema;
  incarnation: z.ZodOptional<z.ZodGUID>;
  directory: typeof environmentDirectorySchema;
  localCore: typeof localCoreStatusSchema;
  machines: z.ZodDefault<z.ZodArray<typeof machineTargetStatusSchema>>;
}>;

const environmentStreamSnapshotSchema: EnvironmentStreamSnapshotSchema = z.object({
  kind: z.literal("snapshot"),
  revision: z.number().int().positive(),
  generation: z.number().int().nonnegative(),
  reason: environmentSnapshotReasonSchema,
  incarnation: z.guid().optional(),
  directory: environmentDirectorySchema,
  localCore: localCoreStatusSchema,
  machines: z.array(machineTargetStatusSchema).default([]),
});

type EnvironmentStreamDeltaSchema = z.ZodObject<{
  kind: z.ZodLiteral<"delta">;
  revision: z.ZodNumber;
  generation: z.ZodNumber;
  coreId: z.ZodString;
  upserts: z.ZodOptional<z.ZodArray<typeof projectedTerminalSchema>>;
  removes: z.ZodOptional<z.ZodArray<z.ZodString>>;
  core: z.ZodOptional<typeof projectedCoreDirectorySchema>;
  removeCore: z.ZodOptional<z.ZodBoolean>;
  freshness: z.ZodOptional<typeof directoryFreshnessSchema>;
}>;

const environmentStreamDeltaSchema: EnvironmentStreamDeltaSchema = z.object({
  kind: z.literal("delta"),
  revision: z.number().int().positive(),
  generation: z.number().int().nonnegative(),
  coreId: referencePart,
  upserts: z.array(projectedTerminalSchema).optional(),
  removes: z.array(referencePart).optional(),
  core: projectedCoreDirectorySchema.optional(),
  removeCore: z.boolean().optional(),
  freshness: directoryFreshnessSchema.optional(),
});

type EnvironmentStreamStatusSchema = z.ZodObject<{
  kind: z.ZodLiteral<"status">;
  revision: z.ZodNumber;
  generation: z.ZodNumber;
  localCore: typeof localCoreStatusSchema;
  freshness: typeof directoryFreshnessSchema;
  machines: z.ZodOptional<z.ZodArray<typeof machineTargetStatusSchema>>;
}>;

const environmentStreamStatusSchema: EnvironmentStreamStatusSchema = z.object({
  kind: z.literal("status"),
  revision: z.number().int().positive(),
  generation: z.number().int().nonnegative(),
  localCore: localCoreStatusSchema,
  freshness: directoryFreshnessSchema,
  machines: z.array(machineTargetStatusSchema).optional(),
});

type EnvironmentStreamHeartbeatSchema = z.ZodObject<{
  kind: z.ZodLiteral<"heartbeat">;
  revision: z.ZodNumber;
  generation: z.ZodNumber;
  at: z.ZodNumber;
}>;

const environmentStreamHeartbeatSchema: EnvironmentStreamHeartbeatSchema = z.object({
  kind: z.literal("heartbeat"),
  revision: z.number().int().positive(),
  generation: z.number().int().nonnegative(),
  at: z.number().int().nonnegative(),
});

/** Schema for a single `/api/environment/stream` NDJSON event. */
export const environmentStreamEventSchema: z.ZodDiscriminatedUnion<
  [
    EnvironmentStreamSnapshotSchema,
    EnvironmentStreamDeltaSchema,
    EnvironmentStreamStatusSchema,
    EnvironmentStreamHeartbeatSchema,
  ],
  "kind"
> = z.discriminatedUnion("kind", [
  environmentStreamSnapshotSchema,
  environmentStreamDeltaSchema,
  environmentStreamStatusSchema,
  environmentStreamHeartbeatSchema,
]);
export type EnvironmentStreamEvent = z.infer<typeof environmentStreamEventSchema>;

/** Client-held environment projection state. */
export interface EnvironmentProjectionState {
  readonly incarnation?: string;
  readonly revision: number;
  readonly generation: number;
  readonly directory: EnvironmentDirectory;
  readonly localCore: LocalCoreStatus;
  readonly machines: readonly MachineTargetStatus[];
}

export interface ApplyEnvironmentStreamResult {
  readonly state: EnvironmentProjectionState | undefined;
  readonly resyncRequired: boolean;
}

function applyCoreDelta(
  cores: readonly ProjectedCoreDirectory[],
  event: Extract<EnvironmentStreamEvent, { kind: "delta" }>,
): ProjectedCoreDirectory[] {
  const index = cores.findIndex((core) => core.coreId === event.coreId);
  if (event.removeCore) {
    return index >= 0 ? cores.filter((core) => core.coreId !== event.coreId) : [...cores];
  }
  if (event.core) {
    if (index < 0) return [...cores, event.core];
    const next = [...cores];
    next[index] = event.core;
    return next;
  }
  if (index < 0) return [...cores];
  const existing = cores[index];
  if (!existing) return [...cores];

  let terminals = existing.terminals;
  if (event.removes?.length || event.upserts?.length) {
    const removeSet = new Set(event.removes ?? []);
    const upsertMap = new Map(
      (event.upserts ?? []).map((terminal) => [terminal.address, terminal]),
    );
    const updated: ProjectedTerminal[] = [];
    for (const terminal of existing.terminals) {
      if (removeSet.has(terminal.address)) continue;
      const replacement = upsertMap.get(terminal.address);
      if (replacement) {
        updated.push(replacement);
        upsertMap.delete(terminal.address);
      } else {
        updated.push(terminal);
      }
    }
    for (const added of upsertMap.values()) {
      if (!removeSet.has(added.address)) updated.push(added);
    }
    terminals = updated;
  }

  const nextCore: ProjectedCoreDirectory = {
    ...existing,
    ...(event.freshness !== undefined && { freshness: event.freshness }),
    terminals,
  };
  const next = [...cores];
  next[index] = nextCore;
  return next;
}

/**
 * Apply a single `/api/environment/stream` event to the local environment projection state:
 * - Strictly orders by `(generation, revision)` and drops stale-generation or duplicate events;
 * - Returns `resyncRequired: true` on revision gaps or generation jumps so the client resynchronizes a snapshot.
 */
export function applyEnvironmentStreamEvent(
  current: EnvironmentProjectionState | undefined,
  event: EnvironmentStreamEvent,
): ApplyEnvironmentStreamResult {
  if (event.kind === "snapshot") {
    if (current && (event.incarnation === undefined || event.incarnation === current.incarnation)) {
      if (event.generation < current.generation) {
        return { state: current, resyncRequired: false };
      }
      if (event.generation === current.generation && event.revision < current.revision) {
        return { state: current, resyncRequired: false };
      }
    }
    return {
      state: {
        ...(event.incarnation && { incarnation: event.incarnation }),
        revision: event.revision,
        generation: event.generation,
        directory: {
          ...event.directory,
          freshness: event.localCore.freshness,
          coreStatus: event.localCore,
        },
        localCore: event.localCore,
        machines: event.machines,
      },
      resyncRequired: false,
    };
  }

  if (!current) {
    return { state: undefined, resyncRequired: true };
  }

  if (event.generation < current.generation) {
    return { state: current, resyncRequired: false };
  }
  if (event.generation > current.generation) {
    return { state: current, resyncRequired: true };
  }

  if (event.kind === "heartbeat") {
    return {
      state: current,
      resyncRequired: event.revision > current.revision,
    };
  }

  if (event.revision <= current.revision) {
    return { state: current, resyncRequired: false };
  }
  if (event.revision !== current.revision + 1) {
    return { state: current, resyncRequired: true };
  }

  if (event.kind === "status") {
    const machines = event.machines ?? current.machines;
    const machineMap = new Map(machines.map((machine) => [machine.id, machine]));
    const cores = current.directory.cores.map((core) => {
      if (!core.machine) {
        return { ...core, freshness: event.freshness };
      }
      const nextMachine = machineMap.get(core.machine.id);
      if (!nextMachine) return core;
      return {
        ...core,
        name: nextMachine.name,
        freshness: nextMachine.freshness,
        machine: {
          ...core.machine,
          name: nextMachine.name,
          state: nextMachine.state,
          ...(nextMachine.rawState !== undefined && { rawState: nextMachine.rawState }),
          since: nextMachine.since,
          why: nextMachine.why,
          host: nextMachine.host,
          version: nextMachine.version,
          ...(nextMachine.generation !== undefined && { generation: nextMachine.generation }),
          ...(nextMachine.lastSyncedAt !== undefined && { lastSyncedAt: nextMachine.lastSyncedAt }),
          ...(nextMachine.expectedId !== undefined && { expectedId: nextMachine.expectedId }),
          ...(nextMachine.actualId !== undefined && { actualId: nextMachine.actualId }),
        },
      };
    });
    return {
      state: {
        revision: event.revision,
        generation: event.generation,
        localCore: event.localCore,
        machines,
        directory: {
          ...current.directory,
          freshness: event.freshness,
          coreStatus: event.localCore,
          cores,
        },
      },
      resyncRequired: false,
    };
  }

  const targetCore = current.directory.cores.find((core) => core.coreId === event.coreId);
  const affectsLocalCore = !targetCore?.machine;
  const nextFreshness: DirectoryFreshness | undefined =
    affectsLocalCore && event.freshness !== undefined
      ? event.freshness
      : current.directory.freshness;
  const nextLocalCore: LocalCoreStatus =
    affectsLocalCore && event.freshness
      ? { ...current.localCore, freshness: event.freshness }
      : current.localCore;
  return {
    state: {
      revision: event.revision,
      generation: event.generation,
      localCore: nextLocalCore,
      machines: current.machines,
      directory: {
        ...current.directory,
        ...(nextFreshness !== undefined && { freshness: nextFreshness }),
        coreStatus: nextLocalCore,
        cores: applyCoreDelta(current.directory.cores, event),
      },
    },
    resyncRequired: false,
  };
}

const MAX_ENVIRONMENT_STREAM_EVENT_BYTES = 6 * 1024 * 1024;

/** Line-by-line NDJSON parser for `/api/environment/stream`; throws on oversized or truncated events instead of skipping. */
export async function* readEnvironmentStreamEvents(
  chunks: AsyncIterable<string>,
): AsyncGenerator<EnvironmentStreamEvent, void, unknown> {
  let pending = "";
  for await (const chunk of chunks) {
    pending += chunk;
    let start = 0;
    for (let end = pending.indexOf("\n"); end !== -1; end = pending.indexOf("\n", start)) {
      if (end - start > MAX_ENVIRONMENT_STREAM_EVENT_BYTES) {
        throw new Error("Environment stream event exceeds limit.");
      }
      const line = pending.slice(start, end);
      if (line.length > 0) {
        yield environmentStreamEventSchema.parse(JSON.parse(line));
      }
      start = end + 1;
    }
    pending = pending.slice(start);
    if (pending.length > MAX_ENVIRONMENT_STREAM_EVENT_BYTES) {
      throw new Error("Environment stream event exceeds limit.");
    }
  }
  if (pending.length > 0) {
    throw new Error("Incomplete environment stream event.");
  }
}
