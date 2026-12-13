import { z } from "zod";

import { coreCandidateSchema, coreReportSchema, coreSocketSchema } from "./core.ts";
import { hostDaemonHolderSchema, type HostDaemonHolder } from "./host-daemon.ts";

/**
 * Local Environment runtime status endpoints (SIGO-165, ADR-0014): core selection, connection log, and Host daemon status.
 * All are `POST` and open to Local owner only (Desktop window, local browser); Trusted devices calling through Relay get 403 `owner_only`.
 */
export const CORE_STATE_PATH = "/api/core";
export const CORE_SELECT_PATH = "/api/core/select";
export const CORE_LOG_PATH = "/api/core/log";
export const CORE_POWER_PATH = "/api/core/power";
// Existing Desktop and Web clients use this route to discover the current local holder.
export const HOST_DAEMON_STATUS_PATH = "/api/companion";

/** System sleep/resume event reported by Desktop main process to Host daemon (SIGO-257). */
export const corePowerEventKindSchema: z.ZodEnum<{ suspend: "suspend"; resume: "resume" }> = z.enum(
  ["suspend", "resume"],
);
export type CorePowerEventKind = z.infer<typeof corePowerEventKindSchema>;

export const corePowerEventSchema: z.ZodObject<{
  event: typeof corePowerEventKindSchema;
  at: z.ZodNumber;
}> = z.object({
  event: corePowerEventKindSchema,
  at: z.number().int().nonnegative(),
});
export type CorePowerEvent = z.infer<typeof corePowerEventSchema>;

export const corePowerReplySchema: z.ZodObject<{
  ok: z.ZodLiteral<true>;
  state: z.ZodEnum<{ suspended: "suspended"; probing: "probing"; idle: "idle" }>;
}> = z.object({
  ok: z.literal(true),
  state: z.enum(["suspended", "probing", "idle"]),
});
export type CorePowerReply = z.infer<typeof corePowerReplySchema>;

/** `POST /api/core`: whether the current source is reachable and locally scanned candidates. */
export const coreStateSchema: z.ZodObject<{
  current: typeof coreReportSchema;
  candidates: z.ZodArray<typeof coreCandidateSchema>;
}> = z.object({
  current: coreReportSchema,
  candidates: z.array(coreCandidateSchema),
});
export type CoreState = z.infer<typeof coreStateSchema>;

/** `POST /api/core/select {socket}`: socket must be one of the local candidates. */
export const coreSelectRequestSchema: z.ZodObject<{ socket: z.ZodString }> = z.object({
  socket: coreSocketSchema,
});

/**
 * Selection result: `selected` saved and switched (streams to the old core close), `explicit` means core is pinned by HC_SOCKET
 * or startup flags and cannot be changed, `not_found` means the socket is no longer among local candidates.
 */
export const coreSelectOutcomeSchema: z.ZodEnum<{
  selected: "selected";
  explicit: "explicit";
  not_found: "not_found";
}> = z.enum(["selected", "explicit", "not_found"]);
export type CoreSelectOutcome = z.infer<typeof coreSelectOutcomeSchema>;

export const coreSelectReplySchema: z.ZodObject<{ outcome: typeof coreSelectOutcomeSchema }> =
  z.object({ outcome: coreSelectOutcomeSchema });

/** Fault scope in connection logs. Existing readers use `companion` for the Host daemon. */
export const coreLogScopeSchema: z.ZodEnum<{
  local_core: "local_core";
  companion: "companion";
  terminal_host: "terminal_host";
  machine_target: "machine_target";
  pane: "pane";
}> = z.enum(["local_core", "companion", "terminal_host", "machine_target", "pane"]);
export type CoreLogScope = z.infer<typeof coreLogScopeSchema>;

/** Stage in the connection log: connect, handshake, single RPC, heartbeat probe, close, identity check, and core selection. */
export const coreLogStageSchema: z.ZodEnum<{
  connect: "connect";
  handshake: "handshake";
  rpc: "rpc";
  heartbeat: "heartbeat";
  close: "close";
  identity: "identity";
  select: "select";
}> = z.enum(["connect", "handshake", "rpc", "heartbeat", "close", "identity", "select"]);
export type CoreLogStage = z.infer<typeof coreLogStageSchema>;

/** Connection log entry kind. */
export const coreLogKindSchema: z.ZodEnum<{
  connected: "connected";
  unreachable: "unreachable";
  selected: "selected";
  reconnecting: "reconnecting";
  degraded: "degraded";
}> = z.enum(["connected", "unreachable", "selected", "reconnecting", "degraded"]);
export type CoreLogKind = z.infer<typeof coreLogKindSchema>;

/** Recovery or diagnostic outcome in the connection log. */
export const coreLogOutcomeSchema: z.ZodEnum<{
  ok: "ok";
  recovered: "recovered";
  failed: "failed";
  reconnecting: "reconnecting";
  stale: "stale";
  suspended: "suspended";
  probing: "probing";
  identity_changed: "identity_changed";
  selected: "selected";
}> = z.enum([
  "ok",
  "recovered",
  "failed",
  "reconnecting",
  "stale",
  "suspended",
  "probing",
  "identity_changed",
  "selected",
]);
export type CoreLogOutcome = z.infer<typeof coreLogOutcomeSchema>;

/** Single connection log entry: structured scope, stage, stable error code, duration, retry attempt, and outcome; excludes credentials, terminal content, and input. */
export const coreLogEntrySchema: z.ZodObject<{
  at: z.ZodNumber;
  kind: typeof coreLogKindSchema;
  detail: z.ZodString;
  scope: z.ZodOptional<typeof coreLogScopeSchema>;
  stage: z.ZodOptional<typeof coreLogStageSchema>;
  code: z.ZodOptional<z.ZodString>;
  durationMs: z.ZodOptional<z.ZodNumber>;
  attempt: z.ZodOptional<z.ZodNumber>;
  generation: z.ZodOptional<z.ZodNumber>;
  outcome: z.ZodOptional<typeof coreLogOutcomeSchema>;
}> = z.object({
  at: z.number().int(),
  kind: coreLogKindSchema,
  detail: z.string().max(512),
  scope: coreLogScopeSchema.optional(),
  stage: coreLogStageSchema.optional(),
  code: z.string().max(64).optional(),
  durationMs: z.number().int().nonnegative().optional(),
  attempt: z.number().int().nonnegative().optional(),
  generation: z.number().int().nonnegative().optional(),
  outcome: coreLogOutcomeSchema.optional(),
});
export type CoreLogEntry = z.infer<typeof coreLogEntrySchema>;

/** `POST /api/core/log`: chronological connection records since this Host daemon started. */
export const coreLogSchema: z.ZodObject<{ entries: z.ZodArray<typeof coreLogEntrySchema> }> =
  z.object({ entries: z.array(coreLogEntrySchema) });

/** `POST /api/companion`: who is running the active Host daemon (Desktop-hosted or CLI), PID, and start time. */
export const hostDaemonStatusSchema: typeof hostDaemonHolderSchema = hostDaemonHolderSchema;
export type HostDaemonStatus = HostDaemonHolder;
