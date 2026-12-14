import { useQueries } from "@tanstack/react-query";

import type { ModelAccessApiTransport } from "../client.ts";
import {
  getModelProvider,
  type CredentialBalanceResult,
  type ModelAccessOverviewResponse,
  type ModelCredentialSummary,
} from "../contract.ts";
import { credentialBalanceQueryOptions, modelAccessOverviewQueryOptions } from "./queries.ts";

export interface ComputerModelsTarget {
  readonly environmentId: string;
  readonly queryKey: string;
  readonly transport: ModelAccessApiTransport;
}

export interface ComputerModelsQueryResult {
  readonly overviewByEnv: ReadonlyMap<string, ModelAccessOverviewResponse>;
  readonly balanceByCredentialId: ReadonlyMap<string, CredentialBalanceResult>;
  readonly anyOnlinePending: boolean;
  readonly allOnlineFailed: boolean;
  readonly retryAll: () => void;
}

/**
 * Shared multi-computer overview and live balance query wiring for Settings › Models on Web and Mobile.
 */
export function useComputerModelsOverviews(
  onlineTargets: readonly ComputerModelsTarget[],
): ComputerModelsQueryResult {
  const overviewQueries = useQueries({
    queries: onlineTargets.map((target) =>
      modelAccessOverviewQueryOptions(target.queryKey, target.transport, undefined, true),
    ),
  });

  const overviewByEnv = new Map<string, ModelAccessOverviewResponse>();
  const targetByEnv = new Map<string, ComputerModelsTarget>();
  onlineTargets.forEach((target, index) => {
    targetByEnv.set(target.environmentId, target);
    const data = overviewQueries[index]?.data;
    if (data) overviewByEnv.set(target.environmentId, data);
  });

  const balanceTargets: Array<{
    readonly target: ComputerModelsTarget;
    readonly credential: ModelCredentialSummary;
  }> = [];
  for (const target of onlineTargets) {
    const overview = overviewByEnv.get(target.environmentId);
    if (!overview) continue;
    for (const credential of overview.credentials) {
      if (
        credential.status !== "invalid_key" &&
        credential.status !== "out_of_credit" &&
        getModelProvider(credential.provider).supportsBalance
      ) {
        balanceTargets.push({ target, credential });
      }
    }
  }

  const balanceQueries = useQueries({
    queries: balanceTargets.map(({ target, credential }) =>
      credentialBalanceQueryOptions(target.queryKey, target.transport, credential.id, true),
    ),
  });

  const balanceByCredentialId = new Map<string, CredentialBalanceResult>();
  balanceTargets.forEach(({ credential }, index) => {
    const data = balanceQueries[index]?.data;
    if (data) balanceByCredentialId.set(credential.id, data);
  });

  const anyOnlinePending =
    onlineTargets.length > 0 && overviewQueries.every((query) => query.isPending);
  const allOnlineFailed =
    onlineTargets.length > 0 && overviewQueries.every((query) => query.isError);

  return {
    overviewByEnv,
    balanceByCredentialId,
    anyOnlinePending,
    allOnlineFailed,
    retryAll() {
      for (const query of overviewQueries) {
        void query.refetch();
      }
    },
  };
}
