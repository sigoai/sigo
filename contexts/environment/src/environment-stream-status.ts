import { z } from "zod";

import { referencePart } from "./projected-terminal-reference.ts";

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
