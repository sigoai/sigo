import type { ApprovalStatus } from "@sigo/access/contract";
import {
  createEnvironmentProjectionStore,
  EnvironmentUpdateRequired,
  createProjectionRegistry,
  DEFAULT_APPROVAL_POLL_MS,
  type EnvironmentProjectionStore,
  type EnvironmentProjectionStoreState,
  type EnvironmentRefusal,
  type ProjectionFailure,
} from "@sigo/environment/client";
import type {
  ClientTransportScope,
  EnvironmentProjectionState,
  EnvironmentStreamEvent,
} from "@sigo/environment/contract";
import { TopicReader, TopicUnavailable } from "@sigo/relay/channel-client";

import { readApprovalStatus, subscribeEnvironment } from "../environment-api.ts";
import { clearMobileEnvironment, mobileAccess } from "../security/access-scopes.ts";
import { EnvironmentError, type EnvironmentConnection } from "./connection.ts";
import { AccessRefused, ApprovalPending, type WaitingApproval } from "./join.ts";
import type { ComputerRefusal } from "./open-computer.ts";

export const APPROVAL_POLL_MS = DEFAULT_APPROVAL_POLL_MS;

export type MobileEnvironmentPhase = "loading" | "ready" | "waiting" | "refused" | "failed";

export interface MobileEnvironmentProjectionState {
  readonly phase: MobileEnvironmentPhase;
  readonly projection: EnvironmentProjectionState | undefined;
  readonly waiting: WaitingApproval | undefined;
  readonly refusal: ComputerRefusal | undefined;
  readonly transport: ClientTransportScope;
  /** Host daemon is reachable but the local core is unavailable (503 `core_unavailable`); attribute to `local_core` and keep retrying with backoff. */
  readonly coreUnavailable: boolean;
  readonly updateAction?: EnvironmentUpdateRequired["action"];
  readonly updatedAt: number;
  readonly disconnectedAt: number | undefined;
  readonly recoveries: number;
}

export interface EnvironmentProjectionStoreOptions {
  subscribe?: (
    connection: EnvironmentConnection,
    signal: AbortSignal,
  ) => AsyncIterable<EnvironmentStreamEvent>;
  readApproval?: (
    connection: EnvironmentConnection,
    signal: AbortSignal,
    waiting: WaitingApproval,
  ) => Promise<ApprovalStatus | undefined>;
  approvalPollMs?: number;
  retryMinMs?: number;
  retryMaxMs?: number;
  probeTimeoutMs?: number;
  onFirstRetain?: () => void;
  onDispose?: () => void;
}

class ProjectionScopeRefused extends Error {
  readonly reason: EnvironmentRefusal;
  constructor(reason: EnvironmentRefusal) {
    super(reason);
    this.reason = reason;
  }
}

function classify(error: unknown): ProjectionFailure {
  if (error instanceof TopicUnavailable) return { kind: "core_unavailable" };
  if (error instanceof AccessRefused) return { kind: "refused", reason: error.reason };
  if (error instanceof ApprovalPending) {
    return {
      kind: "approval",
      approval: { waiting: error.waiting, environmentName: "" },
    };
  }
  if (error instanceof EnvironmentError) {
    if (error.status === 401 || error.status === 403) return { kind: "unauthorized" };
    if (error.status === 503 && error.code === "core_unavailable")
      return { kind: "core_unavailable" };
  }
  return { kind: "transport" };
}

export function toMobileProjection(
  state: EnvironmentProjectionStoreState,
): MobileEnvironmentProjectionState {
  let phase: MobileEnvironmentPhase = "loading";
  if (state.status === "approval") phase = "waiting";
  else if (state.status === "refused") phase = "refused";
  else if (state.status === "error") phase = "failed";
  else if (state.status === "ready") phase = "ready";

  return {
    phase,
    projection: state.projection,
    waiting: state.approval?.waiting,
    refusal: state.refusal,
    transport:
      state.projection && state.transportScope === "relay_disconnected"
        ? "reconnecting"
        : state.transportScope,
    coreUnavailable: state.coreUnavailable,
    ...(state.error instanceof EnvironmentUpdateRequired && { updateAction: state.error.action }),
    updatedAt: state.updatedAt,
    disconnectedAt: state.disconnectedAt || undefined,
    recoveries: state.recoveries,
  };
}

export function createMobileProjectionStore(
  connection: EnvironmentConnection,
  options: EnvironmentProjectionStoreOptions = {},
): EnvironmentProjectionStore {
  const reader = new TopicReader<EnvironmentStreamEvent>();
  const subscribe =
    options.subscribe ??
    ((environment, signal) => subscribeEnvironment(environment, signal, reader));
  const readApproval = options.readApproval ?? readApprovalStatus;
  return createEnvironmentProjectionStore({
    transport: {
      via: "relay",
      open: (signal) => subscribe(connection, signal),
      classify,
      pollApproval: (signal, approval) => readApproval(connection, signal, approval.waiting),
      probeAccess: (signal) => connection.join(signal),
      onRefused: (reason) => {
        if (connection.access)
          void clearMobileEnvironment(connection.access, new ProjectionScopeRefused(reason));
      },
    },
    retention: { preserveSnapshot: true },
    ...(options.onFirstRetain && { onFirstRetain: options.onFirstRetain }),
    ...(options.onDispose && { onDispose: options.onDispose }),
    retry: {
      ...(options.retryMinMs !== undefined && { minMs: options.retryMinMs }),
      ...(options.retryMaxMs !== undefined && { maxMs: options.retryMaxMs }),
    },
    ...(options.approvalPollMs !== undefined && { approvalPollMs: options.approvalPollMs }),
    ...(options.probeTimeoutMs !== undefined && { probeTimeoutMs: options.probeTimeoutMs }),
  });
}

const registry = createProjectionRegistry({
  keyOf: (connection: EnvironmentConnection) => connection.id,
  accessOf: (connection) => connection.access,
  track: (access, onEnd) => mobileAccess.track(access, onEnd),
  refusalOf: (failure) =>
    failure instanceof AccessRefused || failure instanceof ProjectionScopeRefused
      ? failure.reason
      : undefined,
  create: (connection, hooks) => createMobileProjectionStore(connection, hooks),
});

/** Share the warm projection for a connection. Only a retained observer can commit its replacement. */
export function getEnvironmentProjectionStore(
  connection: EnvironmentConnection,
): EnvironmentProjectionStore {
  return registry.get(connection);
}

/** Sign-out or unit test cleanup: dispose shared projection streams. */
export function resetEnvironmentProjectionStores(): void {
  registry.reset();
}
