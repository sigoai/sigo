import type { BotModelReadiness } from "@sigo/bots/contract";
import {
  codingPlanTarget,
  type ByokProviderId,
  type CliSubscriptionKind,
  type ModelCredentialSummary,
  type ModelSlotTarget,
} from "@sigo/model-access/contract";
import { credentialTarget } from "@sigo/model-access/headless";
import { useEffect, useState } from "react";

import { toast } from "../../ui/index.ts";
import { useModelAccessMutations, useModelAccessOverview } from "./model-access-api.ts";
import { useCodingPlanSignIn } from "./use-coding-plan-sign-in.ts";
import { useDiscoveryRefreshOnMount } from "./use-discovery-refresh.ts";

export interface AddProviderLaunch {
  readonly initialStep: "list" | "replace";
  readonly initialProviderId?: ByokProviderId;
  readonly initialCredentialId?: string;
}

/** The model of the Bot, and every way to change it (ADR-0057, ADR-0070). */
export function useBotModel({
  environmentId,
  botId,
  modelReadiness,
}: {
  readonly environmentId: string;
  readonly botId: string;
  /** Model readiness pushed on the Bot stream; newer than the overview when present. */
  readonly modelReadiness: BotModelReadiness | undefined;
}) {
  const { data: overview, isError, refetch } = useModelAccessOverview(environmentId, botId);
  const { updateSlots } = useModelAccessMutations(environmentId);
  const signIn = useCodingPlanSignIn(environmentId);
  const [addProvider, setAddProvider] = useState<AddProviderLaunch>();
  useDiscoveryRefreshOnMount(environmentId);

  // A readiness push means its inputs changed; refetch the per-plan rows too.
  const pushedFingerprint = modelReadiness ? JSON.stringify(modelReadiness) : "";
  useEffect(() => {
    if (pushedFingerprint) void refetch();
  }, [pushedFingerprint, refetch]);

  const brain = overview?.botModel?.brain;

  const keyTarget = (credential: ModelCredentialSummary) =>
    credentialTarget(credential, overview?.botModels, brain);

  function change(next: ModelSlotTarget) {
    updateSlots.mutate(
      { botId, brain: next },
      { onError: () => toast.error("Could not change the model. Try again.") },
    );
  }

  return {
    overview,
    isError,
    refetch,
    brain,
    readiness: modelReadiness ?? overview?.readiness,
    updating: updateSlots.isPending,
    signingIn: signIn.pending,
    signIn: (codingPlan: CliSubscriptionKind) => signIn.start(codingPlan),
    change,
    selectPlan: (codingPlan: CliSubscriptionKind) => change(codingPlanTarget(codingPlan)),
    keyTarget,
    selectCredential: (credential: ModelCredentialSummary) => {
      const target = keyTarget(credential);
      if (target) change(target);
      else setAddProvider({ initialStep: "list" });
    },
    addProvider,
    openAddProvider: () => setAddProvider({ initialStep: "list" }),
    replaceCredential: (credential: ModelCredentialSummary) =>
      setAddProvider({
        initialStep: "replace",
        initialProviderId: credential.provider,
        initialCredentialId: credential.id,
      }),
    closeAddProvider: () => setAddProvider(undefined),
  };
}

export type BotModel = ReturnType<typeof useBotModel>;
