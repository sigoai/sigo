import {
  CoreManagementService,
  CorePowerEventKind,
  CorePowerState,
  CoreSelectOutcome,
  createDaemonRpcClient,
  type CoreLogEntry as ProtoCoreLogEntry,
  type GetCoreStateResponse,
} from "@sigo/daemon-protocol";
import type { Session } from "@sigo/secure-channel";

import {
  CORE_LOG_PATH,
  CORE_POWER_PATH,
  CORE_SELECT_PATH,
  CORE_STATE_PATH,
  coreLogEntrySchema,
  corePowerEventSchema,
  coreSelectRequestSchema,
  HOST_DAEMON_STATUS_PATH,
  LOCAL_ENVIRONMENT_PATH,
  type CoreLogEntry,
  type CoreState,
} from "../contract.ts";
import { mapProtoAccessError, type ProtoHttpReply } from "./proto-access-mappers.ts";

const PROTO_CORE_PATHS = new Set<string>([
  CORE_STATE_PATH,
  CORE_SELECT_PATH,
  CORE_LOG_PATH,
  CORE_POWER_PATH,
  HOST_DAEMON_STATUS_PATH,
  LOCAL_ENVIRONMENT_PATH,
]);

function decodeCoreState(response: GetCoreStateResponse): CoreState {
  const report = response.current;
  const sourceKind =
    report?.source?.kind === "explicit" ||
    report?.source?.kind === "selected" ||
    report?.source?.kind === "scanned"
      ? report.source.kind
      : "scanned";
  const source: CoreState["current"]["source"] = {
    kind: sourceKind,
    sockets: [...(report?.source?.sockets ?? [])],
  };
  const current: CoreState["current"] =
    report?.state === "reachable"
      ? { source, state: "reachable", coreIds: [...report.coreIds] }
      : { source, state: "unreachable" };
  const candidates: CoreState["candidates"] = response.candidates.map((candidate) =>
    candidate.state === "reachable"
      ? {
          socket: candidate.socket,
          state: "reachable",
          coreId: candidate.coreId ?? "",
          terminals: candidate.terminals ?? 0,
        }
      : { socket: candidate.socket, state: "unreachable" },
  );
  return { current, candidates };
}

function decodeCoreLogEntry(entry: ProtoCoreLogEntry): CoreLogEntry {
  return coreLogEntrySchema.parse({
    at: entry.atMs,
    kind: entry.kind,
    detail: entry.detail,
    ...(entry.scope !== undefined ? { scope: entry.scope } : {}),
    ...(entry.stage !== undefined ? { stage: entry.stage } : {}),
    ...(entry.code !== undefined ? { code: entry.code } : {}),
    ...(entry.durationMs !== undefined ? { durationMs: entry.durationMs } : {}),
    ...(entry.attempt !== undefined ? { attempt: entry.attempt } : {}),
    ...(entry.generation !== undefined ? { generation: entry.generation } : {}),
    ...(entry.outcome !== undefined ? { outcome: entry.outcome } : {}),
  });
}

function decodeSelectOutcome(outcome: CoreSelectOutcome): "selected" | "explicit" | "not_found" {
  switch (outcome) {
    case CoreSelectOutcome.SELECTED:
      return "selected";
    case CoreSelectOutcome.EXPLICIT:
      return "explicit";
    default:
      return "not_found";
  }
}

function decodePowerState(state: CorePowerState): "suspended" | "probing" | "idle" {
  switch (state) {
    case CorePowerState.SUSPENDED:
      return "suspended";
    case CorePowerState.PROBING:
      return "probing";
    default:
      return "idle";
  }
}

/** Whether `path` is handled by `CoreManagementService` Protobuf RPCs. */
export function isProtoCoreManagementPath(path: string): boolean {
  return PROTO_CORE_PATHS.has(path);
}

/** Dispatch local core management and Host daemon status routes over an active mux `Session`. */
export async function callProtoCoreManagementRoute(
  session: Session,
  path: string,
  body: unknown,
  signal?: AbortSignal,
): Promise<ProtoHttpReply | undefined> {
  if (!isProtoCoreManagementPath(path)) return undefined;
  const rpc = createDaemonRpcClient(session, { acceptServerStreams: false });
  const opts = { ...(signal && { signal }), deadlineMs: 15_000 };
  try {
    if (path === CORE_STATE_PATH) {
      const reply = await rpc.unary(CoreManagementService.method.getCoreState, {}, opts);
      return { status: 200, body: decodeCoreState(reply) };
    }
    if (path === CORE_SELECT_PATH) {
      const parsed = coreSelectRequestSchema.safeParse(body);
      if (!parsed.success) return { status: 400, body: { error: "invalid_request" } };
      const reply = await rpc.unary(
        CoreManagementService.method.selectCore,
        { socket: parsed.data.socket },
        opts,
      );
      return { status: 200, body: { outcome: decodeSelectOutcome(reply.outcome) } };
    }
    if (path === CORE_LOG_PATH) {
      const reply = await rpc.unary(CoreManagementService.method.getCoreLog, {}, opts);
      return { status: 200, body: { entries: reply.entries.map(decodeCoreLogEntry) } };
    }
    if (path === CORE_POWER_PATH) {
      const parsed = corePowerEventSchema.safeParse(body);
      if (!parsed.success) return { status: 400, body: { error: "invalid_request" } };
      const event =
        parsed.data.event === "suspend" ? CorePowerEventKind.SUSPEND : CorePowerEventKind.RESUME;
      const reply = await rpc.unary(
        CoreManagementService.method.reportCorePower,
        { event, atMs: parsed.data.at },
        opts,
      );
      return { status: 200, body: { ok: true, state: decodePowerState(reply.state) } };
    }
    if (path === HOST_DAEMON_STATUS_PATH) {
      const reply = await rpc.unary(CoreManagementService.method.getHostDaemonStatus, {}, opts);
      return {
        status: 200,
        body: { host: reply.host, pid: reply.pid, startedAt: reply.startedAtMs },
      };
    }
    if (path === LOCAL_ENVIRONMENT_PATH) {
      const reply = await rpc.unary(CoreManagementService.method.getLocalEnvironment, {}, opts);
      return { status: 200, body: { id: reply.id, name: reply.name } };
    }
    return undefined;
  } catch (error) {
    if (signal?.aborted) throw error;
    return mapProtoAccessError(error);
  } finally {
    rpc.dispose();
  }
}
