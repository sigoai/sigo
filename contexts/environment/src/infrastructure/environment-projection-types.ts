import type { CoreEventSubscription, CoreRpcSession } from "@sigo/hc-rpc";
import { z } from "zod";

import {
  launchedWithChat,
  coreMachineSchema,
  scratchMetadataFromLabels,
  shownTitle,
  type CoreMachine,
  type EnvironmentDirectory,
  type LocalCoreStatus,
  type MachineTargetStatus,
  type ProjectedTerminal,
  type ProjectedTerminalProgram,
} from "../contract.ts";
import type { CoreLogRecordInput } from "./core-log.ts";
import type { LocalCoreSessionManager } from "./local-core-manager.ts";

export const DEFAULT_EVENT_IDLE_TIMEOUT_MS = 45_000;
export const DEFAULT_RESUBSCRIBE_BASE_MS = 250;
export const DEFAULT_RESUBSCRIBE_MAX_MS = 5_000;
export const DEFAULT_TITLE_THROTTLE_MS = 200;

/** Raw terminal facts from core: preserves all unknown fields so directory and Stage 4 AgentProjection share the same source of truth. */
export const coreRawTerminalSchema: z.ZodObject<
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

export const coreDirectoryReplySchema: z.ZodObject<{
  terminals: z.ZodOptional<z.ZodArray<z.ZodUnknown>>;
  machines: z.ZodOptional<z.ZodArray<z.ZodUnknown>>;
}> = z.object({
  terminals: z.array(z.unknown()).optional(),
  machines: z.array(z.unknown()).optional(),
});

/** `size` event payload: the PTY grid core now runs the terminal at. */
export const terminalSizeSchema: z.ZodObject<{ cols: z.ZodNumber; rows: z.ZodNumber }> = z.object({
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

export const docEventDataSchema: z.ZodObject<{
  name: z.ZodString;
  version: z.ZodOptional<z.ZodNumber>;
}> = z.object({
  name: z.string().min(1),
  version: z.number().int().nonnegative().optional(),
});

export const finishedEventDataSchema: z.ZodObject<{
  exit_code: z.ZodOptional<z.ZodNullable<z.ZodNumber>>;
  finished_ms: z.ZodOptional<z.ZodNullable<z.ZodNumber>>;
  reason: z.ZodOptional<z.ZodNullable<z.ZodString>>;
  signal: z.ZodOptional<z.ZodNullable<z.ZodString>>;
}> = z.object({
  exit_code: z.number().int().nullish(),
  finished_ms: z.number().int().nonnegative().nullish(),
  reason: z.string().nullish(),
  signal: z.string().nullish(),
});

export const labelsEventDataSchema: z.ZodObject<{
  labels: z.ZodRecord<z.ZodString, z.ZodString>;
}> = z.object({
  labels: z.record(z.string(), z.string()),
});

export const titleEventDataSchema: z.ZodUnion<[z.ZodString, z.ZodObject<{ title: z.ZodString }>]> =
  z.union([z.string(), z.object({ title: z.string() })]);

export const foregroundEventDataSchema: z.ZodType<
  | {
      [key: string]: unknown;
      pid?: number | null | undefined;
      cwd?: string | undefined;
      argv?: string[] | undefined;
    }
  | null
  | undefined
> = z
  .looseObject({
    pid: z.number().int().positive().nullish(),
    cwd: z.string().max(4096).optional(),
    argv: z.array(z.string()).optional(),
  })
  .nullish();

export const statusEventDataSchema: z.ZodType<{
  [key: string]: unknown;
  status?: { [key: string]: unknown; app?: string | undefined } | null | undefined;
}> = z.looseObject({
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

export interface ProjectedTerminalEntry {
  raw: CoreRawTerminal;
  seq: number;
}

export interface TitleThrottleEntry {
  timer: ReturnType<typeof setTimeout> | undefined;
  pending: { title: string; seq: number } | undefined;
}

export interface ProjectedLocalCore {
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

export function readEnvPositiveInt(name: string): number | undefined {
  const raw = process.env[name];
  if (!raw) return undefined;
  const parsed = Number(raw);
  if (!Number.isFinite(parsed) || parsed <= 0) return undefined;
  return Math.floor(parsed);
}

export function normalizeRawTerminal(raw: CoreRawTerminal): CoreRawTerminal {
  return raw.title !== undefined ? { ...raw, title: shownTitle(raw.title) } : raw;
}

export function parseRawTerminals(items: readonly unknown[]): CoreRawTerminal[] {
  const result: CoreRawTerminal[] = [];
  for (const item of items) {
    const parsed = coreRawTerminalSchema.safeParse(item);
    if (parsed.success) result.push(normalizeRawTerminal(parsed.data));
  }
  return result;
}

export function parseMachines(items: readonly unknown[] | undefined): CoreMachine[] {
  if (!items) return [];
  const result: CoreMachine[] = [];
  for (const item of items) {
    const parsed = coreMachineSchema.safeParse(item);
    if (parsed.success) result.push(parsed.data);
  }
  return result;
}

export function projectTerminal(
  raw: CoreRawTerminal,
  address: string = raw.address,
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

export function mergeRawTerminal(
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

export function sameProjectedTerminal(
  a: ProjectedTerminal | undefined,
  b: ProjectedTerminal,
): boolean {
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
