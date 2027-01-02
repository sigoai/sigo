import { accessQueryKey, trustedAccessQueryOptions } from "@sigo/access/headless";
import { isDaemonRpcError, StatusCode } from "@sigo/daemon-protocol";
import {
  listTrustedDevices,
  logOutDevice,
  readEnvironmentDirectory,
} from "@sigo/environment/client";
import type { ClientTransportScope } from "@sigo/environment/contract";
import { queryKeys } from "@sigo/state/react";
import {
  queryOptions,
  skipToken,
  useIsFetching,
  useMutation,
  useQuery,
  useQueryClient,
} from "@tanstack/react-query";
import { useRouter } from "@tanstack/react-router";

import { disconnectWebEnvironment } from "../security/access-scopes.ts";
import { LocalOwnerRequired } from "./channel-port.ts";
import { WebApprovalPending } from "./channel-worker-bridge.ts";
import {
  environmentKey,
  reconnectRemoteEnvironment,
  type EnvironmentClient,
} from "./environment-api.ts";
import { useEnvironmentContext } from "./environment-context.ts";
import { notifyEnvironmentDisconnected } from "./environment-disconnect-hooks.ts";
import {
  clearEnvironmentSignedOut,
  getCachedEnvironmentProjection,
  isEnvironmentSignedOut,
  markEnvironmentSignedOut,
  probeEnvironmentProjection,
  reconnectEnvironmentProjection,
  useAnyEnvironmentRenewing,
  useEnvironmentTopology,
} from "./environment-projection.ts";
import { remoteRefusal } from "./remote-access.ts";

const DEVICE_POLL_MS = 5_000;

/** One-shot Environment details for Settings or route preloading. */
export async function readRemoteEnvironment(
  client: EnvironmentClient,
  view: "terminals" | "devices",
  signal: AbortSignal,
) {
  try {
    if (view === "devices") {
      signal.throwIfAborted();
      await client.channel();
      signal.throwIfAborted();
      return {
        kind: "devices",
        devices: await listTrustedDevices(client.connectedRpc, signal),
      } as const;
    }
    const directory = await readEnvironmentDirectory(client.rpc, {}, signal);
    return { kind: "directory", directory } as const;
  } catch (error) {
    const reason = remoteRefusal(error);
    if (reason) return { kind: "refused", reason } as const;
    if (error instanceof WebApprovalPending && client.connection) {
      const { name } = await client.connection.environment();
      return { kind: "approval", waiting: error.review, environmentName: name } as const;
    }
    throw error;
  }
}

/**
 * Environment is refetching or exchanging a new AccessSession via Relay: terminal reconnect waits for it to finish
 * to avoid triggering a guaranteed 401 with a stale session (SIGO-97 B12).
 */
export function useEnvironmentRenewing(): boolean {
  const fetching =
    useIsFetching({
      predicate: ({ queryKey }) =>
        queryKey[0] === "environment" &&
        (queryKey[2] === "terminals" || (queryKey[2] === "access" && queryKey[3] === "devices")),
    }) > 0;
  const streamRenewing = useAnyEnvironmentRenewing();
  return fetching || streamRenewing;
}

async function readLocalEnvironment(client: EnvironmentClient, signal: AbortSignal) {
  try {
    const directory = await readEnvironmentDirectory(client.rpc, {}, signal);
    return { kind: "directory", directory } as const;
  } catch (error) {
    if (
      error instanceof LocalOwnerRequired ||
      (isDaemonRpcError(error) && error.status === StatusCode.PERMISSION_DENIED)
    )
      return { kind: "local_unauthorized" } as const;
    throw error;
  }
}

/** Environment state read by the workbench; `disconnected` is only written by the sign-out action. */
type EnvironmentState =
  | Awaited<ReturnType<typeof readRemoteEnvironment>>
  | Awaited<ReturnType<typeof readLocalEnvironment>>
  | { readonly kind: "disconnected" };

function environmentViewKey(key: string, view: "terminals" | "devices") {
  return view === "devices"
    ? accessQueryKey({ kind: "environment", key }, "devices")
    : queryKeys.environment(key, "terminals");
}

/**
 * Reads this computer's Environment state (directory, waiting approval, refused, or disconnected).
 * The terminal directory view (desktop, local browser, and Relay Web) subscribes to Host daemon's `StreamEnvironment` RPC,
 * replacing periodic directory polling while exposing transport scope and backoff progress.
 */
export function useEnvironmentQuery(view: "terminals" | "devices", enabled = true) {
  const queryClient = useQueryClient();
  const { client: computer, host } = useEnvironmentContext();
  const useStream = view === "terminals";
  const identity = environmentKey(computer.target);
  const stream = useEnvironmentTopology(computer, host, enabled && useStream);
  const options = environmentQuery(computer, host, view);
  const query = useQuery({
    ...options,
    ...(useStream && {
      queryKey: queryKeys.environment(identity, "stream-inert"),
      queryFn: skipToken,
    }),
    enabled: enabled && !useStream,
  });

  if (!useStream) {
    const transportScope: ClientTransportScope = query.isError
      ? computer.target.via === "local"
        ? "host_daemon_unavailable"
        : "relay_disconnected"
      : "connected";
    return {
      ...query,
      transportScope,
      offlineSnapshotAt: undefined,
      coreUnavailable: false,
      streamDisconnected: query.isError,
      disconnectedAt: query.errorUpdatedAt,
      retryAttempt: 0,
      nextRetryAt: null as number | null,
      streamRecoveries: 0,
      probe: () => void query.refetch(),
    };
  }

  const seeded = queryClient.getQueryData<EnvironmentState>(options.queryKey);
  let data: EnvironmentState | undefined;
  if (stream.status === "local_unauthorized") {
    data = { kind: "local_unauthorized" };
  } else if (stream.status === "disconnected") {
    data = { kind: "disconnected" };
  } else if (stream.status === "refused" && stream.refusal) {
    data = { kind: "refused", reason: stream.refusal };
  } else if (stream.approval) {
    // The request outlives a dropped connection: `isError` then says that the computer cannot be reached.
    data = {
      kind: "approval",
      waiting: stream.approval.waiting,
      environmentName: stream.approval.environmentName,
    };
  } else if (stream.projection) {
    data = { kind: "directory", directory: stream.projection.directory };
  } else if (seeded && seeded.kind !== "disconnected") {
    data = seeded;
  }

  const isError =
    stream.status === "error" ||
    stream.coreUnavailable ||
    (stream.streamDisconnected &&
      stream.status !== "local_unauthorized" &&
      stream.status !== "refused" &&
      stream.status !== "approval" &&
      stream.status !== "disconnected");
  const isPending = !data && !isError;
  const isSuccess = Boolean(data) && !isError;
  const isFetching =
    (stream.status === "connecting" && !data && !stream.coreUnavailable) || stream.renewing;

  return {
    ...query,
    data,
    error: isError ? stream.error : null,
    isError,
    isPending,
    isSuccess,
    isFetching,
    dataUpdatedAt: stream.updatedAt,
    errorUpdatedAt: stream.errorUpdatedAt,
    transportScope: stream.transportScope,
    offlineSnapshotAt: stream.offlineSnapshotAt,
    coreUnavailable: stream.coreUnavailable,
    streamDisconnected: stream.streamDisconnected,
    disconnectedAt: stream.disconnectedAt,
    retryAttempt: stream.retryAttempt,
    nextRetryAt: stream.nextRetryAt,
    streamRecoveries: stream.recoveries,
    refetch: () => reconnectEnvironmentProjection(computer, { force: true }),
    probe: () => probeEnvironmentProjection(computer),
  };
}

export function environmentQuery(
  computer: EnvironmentClient,
  _host: boolean,
  view: "terminals" | "devices",
  fresh = false,
) {
  const identity = environmentKey(computer.target);
  const local = computer.target.via === "local";
  async function read(signal: AbortSignal): Promise<EnvironmentState> {
    if (view === "terminals" && !fresh) {
      const cached = getCachedEnvironmentProjection(computer);
      if (cached) return { kind: "directory", directory: cached.directory };
    }
    if (local) return readLocalEnvironment(computer, signal);
    if (isEnvironmentSignedOut(computer)) return { kind: "disconnected" };
    return readRemoteEnvironment(computer, view, signal);
  }
  if (view === "devices") {
    return queryOptions(
      trustedAccessQueryOptions(
        { kind: "environment", key: identity },
        "devices",
        read,
        ({ state }) => (state.data?.kind === "devices" ? DEVICE_POLL_MS : false),
      ),
    );
  }
  return queryOptions({
    queryKey: environmentViewKey(identity, view),
    ...(fresh && { staleTime: 0 }),
    retry: false,
    queryFn: ({ signal }) => read(signal),
  });
}

/** Retry only after an explicit reconnect, including a new request following a refusal. */
export function useEnvironmentReconnect(computer: EnvironmentClient) {
  const client = useQueryClient();
  const router = useRouter();
  const identity = environmentKey(computer.target);
  return useMutation({
    mutationFn: () => reconnectRemoteEnvironment(computer),
    onSuccess: async (authorized) => {
      clearEnvironmentSignedOut(authorized);
      await router.invalidate();
      client.removeQueries({ queryKey: environmentViewKey(identity, "terminals") });
      await reconnectEnvironmentProjection(authorized, { force: true });
      // Sign-out also caches a disconnected device list, even when Settings is closed.
      await client.invalidateQueries({ queryKey: environmentViewKey(identity, "devices") });
    },
  });
}

/** Reconnect and disconnect actions for this computer: mutation state belongs to the initiating page and resets when switching computers. */
function useEnvironmentActions() {
  const client = useQueryClient();
  const { client: computer } = useEnvironmentContext();
  const identity = environmentKey(computer.target);
  const authorize = useEnvironmentReconnect(computer);
  const logout = useMutation({
    mutationFn: async () => {
      try {
        if (computer.target.via === "relay")
          await (await computer.channel()).cancelApproval(AbortSignal.timeout(5_000));
        else await logOutDevice(computer.rpc);
      } finally {
        markEnvironmentSignedOut(computer);
        notifyEnvironmentDisconnected(computer.target.environmentId);
        if (computer.access) await disconnectWebEnvironment(computer.access);
      }
    },
    onSuccess: async () => {
      const keys = (["terminals", "devices"] as const).map((each) =>
        environmentViewKey(identity, each),
      );
      await Promise.all(keys.map((key) => client.cancelQueries({ queryKey: key })));
      for (const key of keys) client.setQueryData(key, { kind: "disconnected" });
      authorize.reset();
    },
  });
  return { authorize, logout };
}

export function useEnvironment(view: "terminals" | "devices", enabled = true) {
  return { environment: useEnvironmentQuery(view, enabled), ...useEnvironmentActions() };
}
