import { queryKeys } from "@sigo/state/react";
import {
  useMutation,
  useQueryClient,
  type UseMutationResult,
  type UseQueryOptions,
} from "@tanstack/react-query";

import {
  clearQuotaWindow,
  connectCustomEndpoint,
  connectModelCredential,
  deleteModelCredential,
  detectCliAgents,
  disconnectModelCredential,
  discoverCustomModels,
  getCredentialBalance,
  getModelAccessOverview,
  recheckModelCredential,
  replaceModelCredential,
  startCodingPlanSignIn,
  updateModelSlots,
  upsertModelCredential,
  type ModelAccessApiTransport,
} from "../client.ts";
import type {
  CliSubscriptionKind,
  ConnectCustomEndpointRequest,
  ConnectModelCredentialRequest,
  CredentialBalanceResult,
  DisconnectModelCredentialRequest,
  DiscoverCustomModelsRequest,
  ModelAccessOverviewResponse,
  RecheckModelCredentialRequest,
  ReplaceModelCredentialRequest,
  UpdateModelSlotsRequest,
  UpsertModelCredentialRequest,
} from "../contract.ts";

function overviewKey(key: string, botId?: string) {
  return queryKeys.environment(key, "model-access", "overview", botId ?? null);
}

function balanceKey(key: string, credentialId: string) {
  return queryKeys.environment(key, "model-access", "balance", credentialId);
}

export function modelAccessOverviewQueryOptions(
  key: string,
  transport: ModelAccessApiTransport,
  botId: string | undefined,
  enabled = true,
): UseQueryOptions<ModelAccessOverviewResponse> {
  return {
    queryKey: overviewKey(key, botId),
    queryFn: ({ signal }) => getModelAccessOverview(transport, botId ? { botId } : {}, signal),
    enabled,
    staleTime: 10_000,
  };
}

/** Live on-demand balance query for OpenRouter, DeepSeek, or Kimi credentials (never persisted). */
export function credentialBalanceQueryOptions(
  key: string,
  transport: ModelAccessApiTransport,
  credentialId: string,
  enabled = true,
): UseQueryOptions<CredentialBalanceResult> {
  return {
    queryKey: balanceKey(key, credentialId),
    queryFn: ({ signal }) => getCredentialBalance(transport, { credentialId }, signal),
    enabled,
    staleTime: 30_000,
    retry: false,
  };
}

type Mutation<F extends (...args: never[]) => Promise<unknown>, Input> = UseMutationResult<
  Awaited<ReturnType<F>>,
  Error,
  Input
>;

export interface ModelAccessMutations {
  readonly detectClis: Mutation<typeof detectCliAgents, void>;
  readonly connectCredential: Mutation<
    typeof connectModelCredential,
    ConnectModelCredentialRequest
  >;
  // Custom endpoint (SIGO-806)
  readonly discoverCustomModels: Mutation<typeof discoverCustomModels, DiscoverCustomModelsRequest>;
  readonly connectCustomEndpoint: Mutation<
    typeof connectCustomEndpoint,
    ConnectCustomEndpointRequest
  >;
  // Credential management (SIGO-805)
  readonly replaceCredential: Mutation<
    typeof replaceModelCredential,
    ReplaceModelCredentialRequest
  >;
  readonly recheckCredential: Mutation<
    typeof recheckModelCredential,
    RecheckModelCredentialRequest
  >;
  readonly disconnectCredential: Mutation<
    typeof disconnectModelCredential,
    DisconnectModelCredentialRequest
  >;
  readonly upsertCredential: Mutation<typeof upsertModelCredential, UpsertModelCredentialRequest>;
  readonly deleteCredential: Mutation<typeof deleteModelCredential, string>;
  readonly updateSlots: Mutation<typeof updateModelSlots, UpdateModelSlotsRequest>;
  readonly clearQuota: Mutation<typeof clearQuotaWindow, string>;
  /** Open the terminal that signs in to a coding plan; readiness follows on the Bot stream when it exits. */
  readonly signIn: Mutation<typeof startCodingPlanSignIn, CliSubscriptionKind>;
}

export function useModelAccessMutations(
  key: string,
  transport: ModelAccessApiTransport,
): ModelAccessMutations {
  const queryClient = useQueryClient();
  const policy = {
    mutationKey: queryKeys.environment(key, "model-access"),
    retry: false,
    networkMode: "always",
  } as const;
  const invalidate = () =>
    queryClient.invalidateQueries({
      queryKey: queryKeys.environment(key, "model-access", "overview"),
    });
  const invalidateAll = () =>
    queryClient.invalidateQueries({
      queryKey: queryKeys.environment(key, "model-access"),
    });

  const detectClis = useMutation({
    ...policy,
    mutationFn: () => detectCliAgents(transport),
    onSuccess: invalidate,
  });

  const connectCredential = useMutation({
    ...policy,
    mutationFn: (request: ConnectModelCredentialRequest) =>
      connectModelCredential(transport, request),
    onSuccess: invalidateAll,
  });

  const replaceCredential = useMutation({
    ...policy,
    mutationFn: (request: ReplaceModelCredentialRequest) =>
      replaceModelCredential(transport, request),
    onSuccess: invalidateAll,
  });

  const recheckCredential = useMutation({
    ...policy,
    mutationFn: (request: RecheckModelCredentialRequest) =>
      recheckModelCredential(transport, request),
    onSuccess: invalidateAll,
  });

  const disconnectCredential = useMutation({
    ...policy,
    mutationFn: (request: DisconnectModelCredentialRequest) =>
      disconnectModelCredential(transport, request),
    onSuccess: invalidateAll,
  });

  // Custom endpoint (SIGO-806)
  const discoverCustomModelsMutation = useMutation({
    ...policy,
    mutationFn: (request: DiscoverCustomModelsRequest) => discoverCustomModels(transport, request),
  });

  const connectCustomEndpointMutation = useMutation({
    ...policy,
    mutationFn: (request: ConnectCustomEndpointRequest) =>
      connectCustomEndpoint(transport, request),
    onSuccess: invalidate,
  });

  const upsertCredential = useMutation({
    ...policy,
    mutationFn: (request: UpsertModelCredentialRequest) =>
      upsertModelCredential(transport, request),
    onSuccess: invalidate,
  });

  const deleteCredential = useMutation({
    ...policy,
    mutationFn: (credentialId: string) => deleteModelCredential(transport, credentialId),
    onSuccess: invalidate,
  });

  const updateSlots = useMutation({
    ...policy,
    mutationFn: (request: UpdateModelSlotsRequest) => updateModelSlots(transport, request),
    onSuccess({ slots }) {
      return queryClient.invalidateQueries({
        queryKey: overviewKey(key, slots.botId),
        exact: true,
      });
    },
  });

  const clearQuota = useMutation({
    ...policy,
    mutationFn: (subscriptionKey: string) => clearQuotaWindow(transport, { subscriptionKey }),
    onSuccess: invalidate,
  });

  const signIn = useMutation({
    ...policy,
    mutationFn: (codingPlan: CliSubscriptionKind) =>
      startCodingPlanSignIn(transport, { codingPlan }),
  });

  return {
    detectClis,
    connectCredential,
    discoverCustomModels: discoverCustomModelsMutation,
    connectCustomEndpoint: connectCustomEndpointMutation,
    replaceCredential,
    recheckCredential,
    disconnectCredential,
    upsertCredential,
    deleteCredential,
    updateSlots,
    clearQuota,
    signIn,
  };
}

/** Minimum time between automatic host runtime discovery refreshes per environment (ADR-0057). */
export const DISCOVERY_REFRESH_INTERVAL_MS = 30_000;

const lastDiscoveryRefresh = new Map<string, number>();

/**
 * Whether an automatic discovery refresh (Bot settings opened, app focused) may run now for this
 * environment, recording it when it may. Throttled so focus changes do not spawn a login shell each time.
 */
export function claimDiscoveryRefresh(key: string, now: number = Date.now()): boolean {
  const last = lastDiscoveryRefresh.get(key);
  if (last !== undefined && now - last < DISCOVERY_REFRESH_INTERVAL_MS) return false;
  lastDiscoveryRefresh.set(key, now);
  return true;
}
