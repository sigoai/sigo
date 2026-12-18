import { z } from "zod";

import {
  environmentDirectorySchema,
  projectedCoreDirectorySchema,
  type EnvironmentDirectory,
  type ProjectedCoreDirectory,
} from "./environment-directory.ts";
import {
  directoryFreshnessSchema,
  localCoreStatusSchema,
  machineTargetStatusSchema,
  type DirectoryFreshness,
  type LocalCoreStatus,
  type MachineTargetStatus,
} from "./environment-stream-status.ts";
import { referencePart } from "./projected-terminal-reference.ts";
import { projectedTerminalSchema, type ProjectedTerminal } from "./projected-terminal.ts";

export * from "./environment-directory.ts";
export * from "./environment-stream-status.ts";
export * from "./projected-terminal.ts";

/** Unified environment projection stream endpoint (NDJSON, POST). */
export const ENVIRONMENT_STREAM_PATH = "/api/environment/stream";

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
      (event.upserts ?? []).map((terminal) => [terminal.terminalId, terminal]),
    );
    const updated: ProjectedTerminal[] = [];
    for (const terminal of existing.terminals) {
      if (removeSet.has(terminal.terminalId)) continue;
      const replacement = upsertMap.get(terminal.terminalId);
      if (replacement) {
        updated.push(replacement);
        upsertMap.delete(terminal.terminalId);
      } else {
        updated.push(terminal);
      }
    }
    for (const added of upsertMap.values()) {
      if (!removeSet.has(added.terminalId)) updated.push(added);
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
