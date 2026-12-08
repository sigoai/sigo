import {
  approveMcpDrift,
  completeConnectorOAuth,
  connectConnectorToken,
  disconnectConnector,
  inspectMcpServer,
  listConnectors,
  refreshMcpServer,
  removeMcpServer,
  saveMcpServer,
  setConnectionGrant,
  startConnectorOAuth,
  type ApproveMcpDriftRequest,
  type CompleteConnectorOAuthRequest,
  type ConnectConnectorTokenRequest,
  type ConnectorApiTransport,
  type InspectMcpServerRequest,
  type SaveMcpServerRequest,
  type SetConnectionGrantRequest,
  type StartConnectorOAuthRequest,
} from "@sigo/connectors/client";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect } from "react";
import { z } from "zod";

import {
  computerClient,
  environmentKey,
  workbenchProof,
  type EnvironmentClient,
} from "../environment/environment-api.ts";
import { useWorkbench } from "../workbench/workbench-context.ts";

const PENDING_OAUTH_STORAGE_KEY = "sigo:connector-oauth-pending";
const PENDING_OAUTH_RESULT_KEY = "sigo:connector-oauth-result";

const pendingOAuthSchema = z.object({
  environmentId: z.string().min(1),
  botId: z.string().min(1).optional(),
  returnPath: z.string().min(1),
  state: z.string().min(1),
});

const pendingOAuthResultSchema = z.object({
  environmentId: z.string().min(1),
  state: z.string().min(1),
  code: z.string().min(1),
});

export type PendingConnectorOAuth = z.infer<typeof pendingOAuthSchema>;
export type PendingConnectorOAuthResult = z.infer<typeof pendingOAuthResultSchema>;

export function savePendingConnectorOAuth(record: PendingConnectorOAuth): void {
  try {
    sessionStorage.setItem(PENDING_OAUTH_STORAGE_KEY, JSON.stringify(record));
  } catch {
    // Session storage may be unavailable in restricted contexts.
  }
}

export function takePendingConnectorOAuth(): PendingConnectorOAuth | undefined {
  try {
    const raw = sessionStorage.getItem(PENDING_OAUTH_STORAGE_KEY);
    sessionStorage.removeItem(PENDING_OAUTH_STORAGE_KEY);
    if (!raw) return undefined;
    const parsed = pendingOAuthSchema.safeParse(JSON.parse(raw));
    return parsed.success ? parsed.data : undefined;
  } catch {
    return undefined;
  }
}

export function savePendingConnectorOAuthResult(record: PendingConnectorOAuthResult): void {
  try {
    sessionStorage.setItem(PENDING_OAUTH_RESULT_KEY, JSON.stringify(record));
  } catch {
    // Session storage may be unavailable in restricted contexts.
  }
}

export function takePendingConnectorOAuthResult(
  environmentId: string,
): PendingConnectorOAuthResult | undefined {
  try {
    const raw = sessionStorage.getItem(PENDING_OAUTH_RESULT_KEY);
    if (!raw) return undefined;
    const parsed = pendingOAuthResultSchema.safeParse(JSON.parse(raw));
    if (!parsed.success || parsed.data.environmentId !== environmentId) return undefined;
    sessionStorage.removeItem(PENDING_OAUTH_RESULT_KEY);
    return parsed.data;
  } catch {
    return undefined;
  }
}

export function connectorsQueryKey(client: EnvironmentClient, botId?: string) {
  return ["connectors", "list", environmentKey(client.target), botId ?? "all"] as const;
}

/** Build a `ConnectorApiTransport` over an `EnvironmentClient` (proof-free for local owner, `bots` proof via Relay). */
export function createWebConnectorTransport(client: EnvironmentClient): ConnectorApiTransport {
  return {
    async postJson(path, body, signal) {
      const { proof, lease } = await workbenchProof(client, "bots", signal, { join: true });
      return lease.api
        .post(path, {
          json: { ...proof, ...body },
          ...(signal && { signal }),
        })
        .json();
    },
  };
}

/** Query and mutations for environment Connections, per-Bot grants, and owner-added remote MCP servers. */
export function useBotConnectors(environmentId: string, botId: string) {
  const workbench = useWorkbench();
  const queryClient = useQueryClient();
  const client = computerClient(workbench, environmentId);
  const transport = createWebConnectorTransport(client);
  const queryKey = connectorsQueryKey(client, botId);

  const query = useQuery({
    queryKey,
    queryFn: ({ signal }) => listConnectors(transport, { botId }, signal),
  });

  function invalidate() {
    void queryClient.invalidateQueries({
      queryKey: ["connectors", "list", environmentKey(client.target)],
    });
  }

  const startOAuth = useMutation({
    mutationFn: (input: StartConnectorOAuthRequest) => startConnectorOAuth(transport, input),
  });

  const completeOAuth = useMutation({
    mutationFn: (input: CompleteConnectorOAuthRequest) => completeConnectorOAuth(transport, input),
    onSuccess: invalidate,
  });

  // Complete any remote-computer OAuth handoff returned via `/oauth/callback`.
  useEffect(() => {
    const handoff = takePendingConnectorOAuthResult(environmentId);
    if (!handoff) return;
    completeOAuth.mutate({ code: handoff.code, state: handoff.state });
    // eslint-disable-next-line react-hooks/exhaustive-deps -- consume pending OAuth handoff once per environment mount
  }, [environmentId]);

  const connectToken = useMutation({
    mutationFn: (input: ConnectConnectorTokenRequest) => connectConnectorToken(transport, input),
    onSuccess: invalidate,
  });

  const disconnect = useMutation({
    mutationFn: (connectionId: string) => disconnectConnector(transport, { connectionId }),
    onSuccess: invalidate,
  });

  const setGrant = useMutation({
    mutationFn: (input: Omit<SetConnectionGrantRequest, "botId">) =>
      setConnectionGrant(transport, { ...input, botId }),
    onSuccess: invalidate,
  });

  const inspectMcp = useMutation({
    mutationFn: (input: InspectMcpServerRequest) => inspectMcpServer(transport, input),
  });

  const saveMcp = useMutation({
    mutationFn: (input: SaveMcpServerRequest) => saveMcpServer(transport, input),
    onSuccess: invalidate,
  });

  const refreshMcp = useMutation({
    mutationFn: (connectionId: string) => refreshMcpServer(transport, { connectionId }),
    onSuccess: invalidate,
  });

  const approveDrift = useMutation({
    mutationFn: (input: ApproveMcpDriftRequest) => approveMcpDrift(transport, input),
    onSuccess: invalidate,
  });

  const removeMcp = useMutation({
    mutationFn: (connectionId: string) => removeMcpServer(transport, { connectionId }),
    onSuccess: invalidate,
  });

  return {
    data: query.data,
    isLoading: query.isLoading,
    isError: query.isError,
    startOAuth,
    completeOAuth,
    connectToken,
    disconnect,
    setGrant,
    inspectMcp,
    saveMcp,
    refreshMcp,
    approveDrift,
    removeMcp,
  };
}
