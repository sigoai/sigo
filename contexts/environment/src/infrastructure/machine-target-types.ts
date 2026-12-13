import { CoreRpcError, CoreSessionError } from "@sigo/hc-rpc";
import { z } from "zod";

import {
  coreMachineSchema,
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

export interface TrackedMachine {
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

export interface HostSchedule {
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

export function readEnvNonNegativeInt(name: string): number | undefined {
  const raw = process.env[name];
  if (!raw) return undefined;
  const parsed = Number(raw);
  if (!Number.isFinite(parsed) || parsed < 0) return undefined;
  return Math.floor(parsed);
}

export function parseMachineListReply(reply: unknown): CoreMachine[] | undefined {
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

export function isUnsupportedMachineListError(error: unknown): boolean {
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

export function toMachineStatus(sourceCoreId: string, record: TrackedMachine): MachineTargetStatus {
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

export function toProjectedCoreMachine(record: TrackedMachine): CoreMachine {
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

/** Read all currently projected Machine target statuses for a host core. */
export function statusesForHost(host: HostSchedule): MachineTargetStatus[] {
  return [...host.trackedById.values()].map((record) => toMachineStatus(host.coreId, record));
}
