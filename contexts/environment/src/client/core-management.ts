import {
  CoreManagementService,
  CorePowerEventKind,
  CorePowerState,
  CoreSelectOutcome as ProtoCoreSelectOutcome,
  type CoreLogEntry as ProtoCoreLogEntry,
  type DaemonRpcClient,
  type GetCoreStateResponse,
  type GetHostDaemonStatusResponse,
} from "@sigo/daemon-protocol";

import {
  coreLogEntrySchema,
  hostDaemonStatusSchema,
  type AccountLinkStatus,
  type CoreLogEntry,
  type CorePowerEvent,
  type CorePowerReply,
  type CoreSelectOutcome,
  type CoreState,
  type HostDaemonStatus,
  type LocalEnvironment,
} from "../contract.ts";
import { decodeProtoAccountLinkStatus } from "./proto-access-mappers.ts";

// Local owner client for `CoreManagementService`: core selection, connection log, Host daemon status, and
// the computer's Account link. Failures keep their `DaemonRpcError` status and domain code.

const DEADLINE_MS = 15_000;
const methods = CoreManagementService.method;

function options(signal: AbortSignal | undefined) {
  return { deadlineMs: DEADLINE_MS, ...(signal && { signal }) };
}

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

function decodeSelectOutcome(outcome: ProtoCoreSelectOutcome): CoreSelectOutcome {
  switch (outcome) {
    case ProtoCoreSelectOutcome.SELECTED:
      return "selected";
    case ProtoCoreSelectOutcome.EXPLICIT:
      return "explicit";
    default:
      return "not_found";
  }
}

function decodePowerState(state: CorePowerState): CorePowerReply["state"] {
  switch (state) {
    case CorePowerState.SUSPENDED:
      return "suspended";
    case CorePowerState.PROBING:
      return "probing";
    default:
      return "idle";
  }
}

function decodeHostDaemonStatus(reply: GetHostDaemonStatusResponse): HostDaemonStatus {
  return hostDaemonStatusSchema.parse({
    host: reply.host,
    pid: reply.pid,
    startedAt: reply.startedAtMs,
  });
}

/** Core that the Host daemon uses now, and the local cores it could use instead. */
export async function getCoreState(rpc: DaemonRpcClient, signal?: AbortSignal): Promise<CoreState> {
  return decodeCoreState(await rpc.unary(methods.getCoreState, {}, options(signal)));
}

/** Save a core selection. The Host daemon then closes the streams of the previous core. */
export async function selectCore(
  rpc: DaemonRpcClient,
  socket: string,
  signal?: AbortSignal,
): Promise<CoreSelectOutcome> {
  const reply = await rpc.unary(methods.selectCore, { socket }, options(signal));
  return decodeSelectOutcome(reply.outcome);
}

export async function getCoreLog(
  rpc: DaemonRpcClient,
  signal?: AbortSignal,
): Promise<CoreLogEntry[]> {
  const reply = await rpc.unary(methods.getCoreLog, {}, options(signal));
  return reply.entries.map(decodeCoreLogEntry);
}

/** Tell the core connection that this computer is going to sleep or has woken up. */
export async function reportCorePower(
  rpc: DaemonRpcClient,
  { event, at }: CorePowerEvent,
  signal?: AbortSignal,
): Promise<CorePowerReply> {
  const reply = await rpc.unary(
    methods.reportCorePower,
    {
      event: event === "suspend" ? CorePowerEventKind.SUSPEND : CorePowerEventKind.RESUME,
      atMs: at,
    },
    options(signal),
  );
  return { ok: true, state: decodePowerState(reply.state) };
}

export async function getHostDaemonStatus(
  rpc: DaemonRpcClient,
  signal?: AbortSignal,
): Promise<HostDaemonStatus> {
  return decodeHostDaemonStatus(await rpc.unary(methods.getHostDaemonStatus, {}, options(signal)));
}

export async function getLocalEnvironment(
  rpc: DaemonRpcClient,
  signal?: AbortSignal,
): Promise<LocalEnvironment> {
  const { id, name } = await rpc.unary(methods.getLocalEnvironment, {}, options(signal));
  return { id, name };
}

export async function getAccountLinkStatus(
  rpc: DaemonRpcClient,
  signal?: AbortSignal,
): Promise<AccountLinkStatus> {
  const reply = await rpc.unary(methods.getAccountLinkStatus, {}, options(signal));
  return decodeProtoAccountLinkStatus(reply.linked, reply.login);
}

/**
 * Link this computer to an Account: with `bearer` at once, otherwise by starting a device sign-in.
 * `replaces` is the generation of the link that the user agreed to replace (ADR-0100).
 */
export async function linkAccount(
  rpc: DaemonRpcClient,
  {
    service,
    bearer,
    replaces,
  }: { service: string; bearer?: string | undefined; replaces?: string | undefined },
  signal?: AbortSignal,
): Promise<AccountLinkStatus> {
  const reply = await rpc.unary(
    methods.linkAccount,
    {
      service,
      ...(bearer !== undefined && { bearer }),
      ...(replaces !== undefined && { replaces }),
    },
    options(signal),
  );
  return decodeProtoAccountLinkStatus(reply.linked, reply.login);
}
