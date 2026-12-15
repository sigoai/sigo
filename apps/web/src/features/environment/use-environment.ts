import { trustedDevicesSchema } from "@sigo/access/contract";
import { accessQueryKey, trustedAccessQueryOptions } from "@sigo/access/headless";
import type { ClientTransportScope } from "@sigo/environment/contract";
import { queryKeys } from "@sigo/state/react";
import { terminalDirectorySchema } from "@sigo/terminals/contract";
import {
  queryOptions,
  skipToken,
  useIsFetching,
  useMutation,
  useQuery,
  useQueryClient,
} from "@tanstack/react-query";
import { useRouter } from "@tanstack/react-router";
import { HTTPError } from "ky";

import { disposeFilesChannelClient } from "../files/files-channel-registry.ts";
import { clearEnvironmentFilesSnapshots } from "../files/files-snapshot-idb.ts";
import { disconnectWebEnvironment } from "../security/access-scopes.ts";
import { useWorkbench } from "../workbench/workbench-context.ts";
import { LocalOwnerRequired } from "./channel-port.ts";
import { WebApprovalPending } from "./channel-worker-bridge.ts";
import {
  environmentKey,
  reconnectRemoteEnvironment,
  type EnvironmentClient,
} from "./environment-api.ts";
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
import {
  readProtoLocalTerminalDirectory,
  shouldUseProtoLocalTerminalDirectory,
} from "./terminal-directory-proto.ts";

const APPROVAL_POLL_MS = 2_000;

/** One-shot Environment details for Settings or route preloading. */
export async function readRemoteEnvironment(
  client: EnvironmentClient,
  view: "terminals" | "devices",
  signal: AbortSignal,
) {
  try {
    if (view === "devices") {
      const reply = await client.api.post("/api/devices", { json: {}, signal }).json();
      return { kind: "devices", devices: trustedDevicesSchema.parse(reply) } as const;
    }
    const reply = await client.api.post("/api/terminals", { json: {}, signal }).json();
    return { kind: "directory", directory: terminalDirectorySchema.parse(reply) } as const;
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
    if (shouldUseProtoLocalTerminalDirectory(client)) {
      const directory = await readProtoLocalTerminalDirectory(false, signal);
      return { kind: "directory", directory } as const;
    }
    const reply = await client.api.post("/api/terminals", { json: {}, signal }).json();
    return { kind: "directory", directory: terminalDirectorySchema.parse(reply) } as const;
  } catch (error) {
    if (
      error instanceof LocalOwnerRequired ||
      (error instanceof HTTPError && error.response.status === 403)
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
 * The terminal directory view (desktop, local browser, and Relay Web) subscribes to Host daemon's `/api/environment/stream`,
 * replacing periodic `/api/terminals` polling while exposing transport scope and backoff progress.
 */
export function useEnvironmentQuery(view: "terminals" | "devices", enabled = true) {
  const queryClient = useQueryClient();
  const { client: computer, host } = useWorkbench();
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
  } else if (stream.status === "approval" && stream.approval) {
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
  const isFetching = (stream.status === "connecting" && !data) || stream.renewing;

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
        ({ state }) => (state.data?.kind === "approval" ? APPROVAL_POLL_MS : false),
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

/** Reconnect and disconnect actions for this computer: mutation state belongs to the initiating page and resets when switching computers. */
export function useEnvironmentActions(view: "terminals" | "devices") {
  const client = useQueryClient();
  const router = useRouter();
  const { client: computer } = useWorkbench();
  const identity = environmentKey(computer.target);
  const queryKey = environmentViewKey(identity, view);
  const authorize = useMutation({
    mutationFn: () => reconnectRemoteEnvironment(computer),
    onSuccess: async (authorized) => {
      clearEnvironmentSignedOut(authorized);
      await router.invalidate();
      client.removeQueries({ queryKey: environmentViewKey(identity, "terminals") });
      await reconnectEnvironmentProjection(authorized, { force: true });
      await client.invalidateQueries({ queryKey });
    },
  });
  const logout = useMutation({
    mutationFn: async () => {
      try {
        if (computer.target.via === "relay")
          await (await computer.channel()).cancelApproval(AbortSignal.timeout(5_000));
        else await computer.api.post("/api/logout");
      } finally {
        markEnvironmentSignedOut(computer);
        if (computer.access) await disconnectWebEnvironment(computer.access);
        else {
          disposeFilesChannelClient(computer);
          await clearEnvironmentFilesSnapshots(computer.target.environmentId);
        }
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

export function useEnvironment(view: "terminals" | "devices") {
  return { environment: useEnvironmentQuery(view), ...useEnvironmentActions(view) };
}
