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
import {
  environmentStreamEventSchema,
  type ClientTransportScope,
  type EnvironmentProjectionState,
  type EnvironmentStreamEvent,
} from "@sigo/environment/contract";
import { TopicReader, TopicUnavailable } from "@sigo/relay/channel-client";
import { offlineSnapshotMatches } from "@sigo/state";

import { readApprovalStatus, subscribeEnvironment } from "../environment-api.ts";
import { clearMobileEnvironment, mobileAccess } from "../security/access-scopes.ts";
import { mobileOfflineSnapshot } from "../security/offline-snapshot.ts";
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
  readonly offlineSnapshotAt?: number;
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
    ...(state.offlineSnapshotAt !== undefined && { offlineSnapshotAt: state.offlineSnapshotAt }),
  };
}

export function createMobileProjectionStore(
  connection: EnvironmentConnection,
  options: EnvironmentProjectionStoreOptions = {},
): EnvironmentProjectionStore {
  const reader = new TopicReader<EnvironmentStreamEvent>();
  let persist: ReturnType<typeof mobileOfflineSnapshot>;
  let hydration:
    | Promise<{ event: EnvironmentStreamEvent; savedAt: number } | undefined>
    | undefined;
  let cachedSeed: typeof reader.seed;
  function loadSnapshot(signal: AbortSignal) {
    if (hydration) return hydration;
    const request = (async () => {
      persist ??= mobileOfflineSnapshot(connection.access, "environment", 512 * 1024);
      const cached = await persist?.read();
      if (!cached || signal.aborted) return undefined;
      const event = environmentStreamEventSchema.safeParse(cached.value);
      if (!event.success || event.data.kind !== "snapshot") return undefined;
      if (cached.cursor) cachedSeed = { cursor: cached.cursor, value: cached.value };
      return {
        event: { ...event.data, ...(cached.cursor && { incarnation: cached.cursor.generation }) },
        savedAt: cached.savedAt,
      };
    })();
    hydration = request;
    void request
      .finally(() => {
        if (hydration === request) hydration = undefined;
      })
      .catch(() => {});
    return request;
  }
  async function* follow(signal: AbortSignal) {
    await loadSnapshot(signal);
    if (signal.aborted) return;
    for await (const event of subscribeEnvironment(connection, signal, reader, cachedSeed)) {
      persist ??= mobileOfflineSnapshot(connection.access, "environment", 512 * 1024);
      const seed = reader.seed;
      const raw = environmentStreamEventSchema.safeParse(seed?.value);
      if (persist && raw.success) {
        const exact = offlineSnapshotMatches(raw.data, seed?.value);
        persist.save(raw.data, exact ? seed?.cursor : undefined);
      }
      yield event;
    }
  }
  const readApproval = options.readApproval ?? readApprovalStatus;
  return createEnvironmentProjectionStore({
    transport: {
      via: "relay",
      open: (signal) =>
        options.subscribe ? options.subscribe(connection, signal) : follow(signal),
      ...(!options.subscribe && { loadSnapshot }),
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
