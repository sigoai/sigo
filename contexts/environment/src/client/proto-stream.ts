import {
  createDaemonRpcClient,
  DirectoryFreshness,
  DOMAIN_CODES,
  EnvironmentSnapshotReason,
  EnvironmentStreamService,
  isDaemonRpcError,
  LocalCoreConnectionState,
  MachineTargetConnectionState,
  StatusCode,
  type EnvironmentDirectory as ProtoEnvironmentDirectory,
  type LocalCoreStatus as ProtoLocalCoreStatus,
  type MachineTargetStatus as ProtoMachineTargetStatus,
  type ProjectedCoreDirectory as ProtoProjectedCoreDirectory,
  type ProjectedMachineTarget as ProtoProjectedMachineTarget,
  type ProjectedTerminal as ProtoProjectedTerminal,
  type StreamEnvironmentResponse,
} from "@sigo/daemon-protocol";
import { openLocalSession, type Carrier, type Session } from "@sigo/secure-channel";

import {
  environmentStreamEventSchema,
  type DirectoryFreshness as ContractFreshness,
  type EnvironmentDirectory,
  type EnvironmentSnapshotReason as ContractSnapshotReason,
  type EnvironmentStreamEvent,
  type LocalCoreConnectionState as ContractLocalCoreState,
  type LocalCoreStatus,
  type MachineTargetConnectionState as ContractMachineState,
  type MachineTargetStatus,
  type ProjectedCoreDirectory,
  type ProjectedMachine,
  type ProjectedTerminal,
} from "../environment-stream-contract.ts";
import { shownTitle } from "../shown-title.ts";
import { EnvironmentHelloRefused } from "./protocol-session.ts";

export class ProtoCoreUnavailableError extends Error {
  constructor(message = "Local core is unavailable.") {
    super(message);
    this.name = "ProtoCoreUnavailableError";
  }
}

function mapFreshness(value: DirectoryFreshness): ContractFreshness {
  switch (value) {
    case DirectoryFreshness.STALE:
      return "stale";
    case DirectoryFreshness.SYNCING:
      return "syncing";
    default:
      return "fresh";
  }
}

function mapSnapshotReason(value: EnvironmentSnapshotReason): ContractSnapshotReason {
  switch (value) {
    case EnvironmentSnapshotReason.RESYNC:
      return "resync";
    case EnvironmentSnapshotReason.LAGGED:
      return "lagged";
    case EnvironmentSnapshotReason.RECONNECT:
      return "reconnect";
    case EnvironmentSnapshotReason.MISSED:
      return "missed";
    default:
      return "initial";
  }
}

function mapLocalCoreState(value: LocalCoreConnectionState): ContractLocalCoreState {
  switch (value) {
    case LocalCoreConnectionState.CONNECTING:
      return "connecting";
    case LocalCoreConnectionState.CONNECTED:
      return "connected";
    case LocalCoreConnectionState.RECONNECTING:
      return "reconnecting";
    default:
      return "unreachable";
  }
}

function mapMachineState(value: MachineTargetConnectionState): ContractMachineState {
  switch (value) {
    case MachineTargetConnectionState.CONNECTED:
      return "connected";
    case MachineTargetConnectionState.RECONNECTING:
      return "reconnecting";
    case MachineTargetConnectionState.IDENTITY_MISMATCH:
      return "identity_mismatch";
    default:
      return "unreachable";
  }
}

function mapLocalCoreStatus(status: ProtoLocalCoreStatus): LocalCoreStatus {
  const stage = status.lastErrorStage;
  const validStage =
    stage === "connect" ||
    stage === "handshake" ||
    stage === "rpc" ||
    stage === "heartbeat" ||
    stage === "stream" ||
    stage === "identity"
      ? stage
      : undefined;
  return {
    state: mapLocalCoreState(status.state),
    generation: status.generation,
    freshness: mapFreshness(status.freshness),
    lastSyncedAt: status.lastSyncedAtMs ?? null,
    ...(validStage !== undefined && { lastErrorStage: validStage }),
    ...(status.lastErrorCode !== undefined && { lastErrorCode: status.lastErrorCode }),
    ...(status.attempt !== undefined && { attempt: status.attempt }),
    ...(status.nextRetryAtMs !== undefined && { nextRetryAt: status.nextRetryAtMs }),
    ...(status.suspended !== undefined && { suspended: status.suspended }),
    ...(status.lastRecoveredAtMs !== undefined && { lastRecoveredAt: status.lastRecoveredAtMs }),
  };
}

function mapProjectedMachine(machine: ProtoProjectedMachineTarget): ProjectedMachine {
  return {
    id: machine.id,
    name: machine.name,
    state: machine.state,
    ...(machine.rawState !== undefined && { rawState: machine.rawState }),
    since: machine.sinceMs ?? null,
    why: machine.why ?? null,
    host: machine.host ?? null,
    version: machine.version ?? null,
    ...(machine.generation !== undefined && { generation: machine.generation }),
    ...(machine.lastSyncedAtMs !== undefined && { lastSyncedAt: machine.lastSyncedAtMs }),
    ...(machine.expectedId !== undefined && { expectedId: machine.expectedId }),
    ...(machine.actualId !== undefined && { actualId: machine.actualId }),
  };
}

function mapMachineStatus(machine: ProtoMachineTargetStatus): MachineTargetStatus {
  return {
    id: machine.id,
    name: machine.name,
    sourceCoreId: machine.sourceCoreId,
    state: mapMachineState(machine.state),
    ...(machine.rawState !== undefined && { rawState: machine.rawState }),
    freshness: mapFreshness(machine.freshness),
    since: machine.sinceMs ?? null,
    why: machine.why ?? null,
    host: machine.host ?? null,
    version: machine.version ?? null,
    ...(machine.generation !== undefined && { generation: machine.generation }),
    ...(machine.lastSyncedAtMs !== undefined && { lastSyncedAt: machine.lastSyncedAtMs }),
    ...(machine.expectedId !== undefined && { expectedId: machine.expectedId }),
    ...(machine.actualId !== undefined && { actualId: machine.actualId }),
  };
}

function mapProjectedTerminal(terminal: ProtoProjectedTerminal): ProjectedTerminal {
  const isFinished = terminal.state === "finished" || terminal.state === "exited";
  return {
    terminalId: terminal.terminalId,
    name: terminal.name ?? null,
    title: shownTitle(terminal.title),
    state: isFinished ? "finished" : "live",
    ...(terminal.cwd !== undefined && { cwd: terminal.cwd }),
    ...(isFinished
      ? { exitCode: terminal.exitCode ?? null }
      : terminal.exitCode !== undefined
        ? { exitCode: terminal.exitCode }
        : {}),
    ...(terminal.finishedAtMs !== undefined && { finishedAt: terminal.finishedAtMs }),
    ...(terminal.program !== undefined && {
      program: {
        key: terminal.program.key,
        name: terminal.program.name,
        agent: terminal.program.agent,
      },
    }),
    ...(terminal.chatHook ? { chatHook: true as const } : {}),
    ...(terminal.scratch !== undefined && {
      scratch: {
        root: terminal.scratch.root,
        ...(terminal.scratch.foregroundBusy !== undefined && {
          foregroundBusy: terminal.scratch.foregroundBusy,
        }),
      },
    }),
  };
}

function mapProjectedCore(core: ProtoProjectedCoreDirectory): ProjectedCoreDirectory {
  return {
    coreId: core.coreId,
    name: core.name,
    ...(core.machine !== undefined && { machine: mapProjectedMachine(core.machine) }),
    ...(core.freshness !== DirectoryFreshness.UNSPECIFIED && {
      freshness: mapFreshness(core.freshness),
    }),
    terminals: core.terminals.map(mapProjectedTerminal),
  };
}

function mapDirectory(dir: ProtoEnvironmentDirectory): EnvironmentDirectory {
  return {
    environmentId: dir.environmentId,
    name: dir.name,
    ...(dir.freshness !== DirectoryFreshness.UNSPECIFIED && {
      freshness: mapFreshness(dir.freshness),
    }),
    ...(dir.coreStatus !== undefined && { coreStatus: mapLocalCoreStatus(dir.coreStatus) }),
    cores: dir.cores.map(mapProjectedCore),
  };
}

export function decodeProtoEnvironmentDirectory(
  dir: ProtoEnvironmentDirectory,
): EnvironmentDirectory {
  return mapDirectory(dir);
}

/** Convert a Protobuf `StreamEnvironmentResponse` into a validated `EnvironmentStreamEvent`. */
export function decodeProtoEnvironmentStreamEvent(
  response: StreamEnvironmentResponse,
): EnvironmentStreamEvent | undefined {
  const { event } = response;
  if (event.case === "snapshot") {
    const snap = event.value;
    if (!snap.directory || !snap.localCore) {
      throw new Error("Environment snapshot missing directory or localCore.");
    }
    return environmentStreamEventSchema.parse({
      kind: "snapshot",
      revision: snap.revision,
      generation: snap.generation,
      reason: mapSnapshotReason(snap.reason),
      ...(snap.incarnation !== undefined && snap.incarnation.length > 0
        ? { incarnation: snap.incarnation }
        : {}),
      directory: mapDirectory(snap.directory),
      localCore: mapLocalCoreStatus(snap.localCore),
      machines: snap.machines.map(mapMachineStatus),
    });
  }
  if (event.case === "delta") {
    const delta = event.value;
    return environmentStreamEventSchema.parse({
      kind: "delta",
      revision: delta.revision,
      generation: delta.generation,
      coreId: delta.coreId,
      ...(delta.upserts.length > 0 && { upserts: delta.upserts.map(mapProjectedTerminal) }),
      ...(delta.removes.length > 0 && { removes: [...delta.removes] }),
      ...(delta.core !== undefined && { core: mapProjectedCore(delta.core) }),
      ...(delta.removeCore ? { removeCore: true } : {}),
      ...(delta.freshness !== DirectoryFreshness.UNSPECIFIED && {
        freshness: mapFreshness(delta.freshness),
      }),
    });
  }
  if (event.case === "status") {
    const status = event.value;
    if (!status.localCore) {
      throw new Error("Environment status event missing localCore.");
    }
    return environmentStreamEventSchema.parse({
      kind: "status",
      revision: status.revision,
      generation: status.generation,
      localCore: mapLocalCoreStatus(status.localCore),
      freshness: mapFreshness(status.freshness),
      ...(status.hasMachines ? { machines: status.machines.map(mapMachineStatus) } : {}),
    });
  }
  if (event.case === "heartbeat") {
    const hb = event.value;
    return environmentStreamEventSchema.parse({
      kind: "heartbeat",
      revision: hb.revision,
      generation: hb.generation,
      at: hb.atMs,
    });
  }
  return undefined;
}

function mapStreamRpcError(error: unknown): never {
  if (isDaemonRpcError(error)) {
    if (
      error.domainCode === DOMAIN_CODES.CORE_UNAVAILABLE ||
      (error.status === StatusCode.UNAVAILABLE && error.domainCode === "")
    ) {
      throw new ProtoCoreUnavailableError(error.message || "Local core is unavailable.");
    }
    if (
      error.status === StatusCode.PERMISSION_DENIED ||
      error.status === StatusCode.UNAUTHENTICATED
    ) {
      throw new EnvironmentHelloRefused(403);
    }
  }
  throw error;
}

export type ProtoEnvironmentStreamFrame =
  | { readonly kind: "event"; readonly event: EnvironmentStreamEvent }
  | {
      readonly kind: "caught-up";
      readonly cursor: { readonly generation: string; readonly seq: number };
    };

/**
 * Subscribe to `EnvironmentStreamService/StreamEnvironment` with optional topic resume cursor,
 * yielding both `EnvironmentStreamEvent` updates and server-side `caught-up` markers.
 */
export async function* streamProtoEnvironmentFrames(
  session: Session,
  signal: AbortSignal,
  resumeCursor?: { readonly generation: string; readonly seq: number },
): AsyncGenerator<ProtoEnvironmentStreamFrame, void, undefined> {
  const client = createDaemonRpcClient(session, { acceptServerStreams: false });
  try {
    const request = {
      resumeCursor: resumeCursor
        ? { generation: resumeCursor.generation, seq: resumeCursor.seq }
        : { generation: "", seq: 0 },
    };
    for await (const raw of client.serverStream(
      EnvironmentStreamService.method.streamEnvironment,
      request,
      { signal, priority: "metadata", compressible: true },
    )) {
      if (raw.event.case === "caughtUp") {
        const cursor = raw.event.value.cursor;
        if (cursor && cursor.generation && cursor.seq > 0) {
          yield {
            kind: "caught-up",
            cursor: { generation: cursor.generation, seq: cursor.seq },
          };
        }
        continue;
      }
      const event = decodeProtoEnvironmentStreamEvent(raw);
      if (event) yield { kind: "event", event };
    }
  } catch (error) {
    mapStreamRpcError(error);
  } finally {
    client.dispose();
  }
}

/** Subscribe to `EnvironmentStreamService/StreamEnvironment` over an established mux `Session`. */
export async function* streamProtoEnvironment(
  session: Session,
  signal: AbortSignal,
): AsyncGenerator<EnvironmentStreamEvent, void, undefined> {
  const client = createDaemonRpcClient(session, { acceptServerStreams: false });
  try {
    for await (const raw of client.serverStream(
      EnvironmentStreamService.method.streamEnvironment,
      {},
      { signal, priority: "metadata" },
    )) {
      const event = decodeProtoEnvironmentStreamEvent(raw);
      if (event) yield event;
    }
  } catch (error) {
    mapStreamRpcError(error);
  } finally {
    client.dispose();
  }
}

/** Open a local mux session on `openCarrier` and stream `EnvironmentStreamEvent` updates. */
export async function* openProtoEnvironmentStream(
  openCarrier: (signal: AbortSignal) => Carrier | Promise<Carrier>,
  signal: AbortSignal,
): AsyncGenerator<EnvironmentStreamEvent, void, undefined> {
  const carrier = await openCarrier(signal);
  const session = await openLocalSession(carrier, "initiator");
  try {
    yield* streamProtoEnvironment(session, signal);
  } finally {
    session.close();
  }
}
