import type { BotModelReadiness } from "@sigo/bots/contract";
import {
  CODING_PLAN_SETUP,
  codingPlanTarget,
  getRecommendedModelId,
  type ByokProviderId,
  type CliSubscriptionKind,
  type ModelCredentialSummary,
} from "@sigo/model-access/contract";
import {
  modelAccessOverviewQueryOptions,
  useModelAccessMutations,
} from "@sigo/model-access/headless";
import type { TerminalReference } from "@sigo/terminals/contract";
import { useQuery } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { Alert, Text, View } from "react-native";

import { relayConnectionFor } from "../environment/relay.ts";
import { Button, useSheet } from "../ui/index.ts";
import { AddProviderSheet } from "./add-provider/index.ts";
import { BotModelSectionSurface } from "./bot-model-section-surface.tsx";
import { useDiscoveryRefreshOnMount, useRefetchOnReadinessPush } from "./use-discovery-refresh.ts";

export {
  BotModelSectionSurface,
  type BotModelSectionSurfaceProps,
} from "./bot-model-section-surface.tsx";

function alertModelNotSwitched() {
  Alert.alert("Could not switch the Bot model", "Check the connection to this Bot and try again.");
}

/**
 * `Bot model` section of mobile Bot settings (ADR-0057, ADR-0070, Decision 0132, IOSBotChat sheet=settings):
 * Single radio list of coding plans and connected API keys, inline curated model picker under the chosen
 * API key, and direct `Add provider` sheet entry. Opening it refreshes host runtime discovery.
 */
export function BotModelSection({
  service,
  environmentId,
  botId,
  botName,
  computerLabel,
  modelReadiness,
  onOpenTerminal,
}: {
  readonly service: URL;
  readonly environmentId: string;
  readonly botId: string;
  readonly botName?: string | undefined;
  readonly computerLabel: string;
  readonly modelReadiness?: BotModelReadiness | undefined;
  /** Shows a terminal of this computer in the terminal view, as Bot cards do. */
  readonly onOpenTerminal: (reference: TerminalReference, title?: string) => void;
}) {
  const connection = relayConnectionFor(service, environmentId);
  const overviewQuery = useQuery(
    modelAccessOverviewQueryOptions(connection.id, connection.rpc, botId),
  );
  const { updateSlots } = useModelAccessMutations(connection.id, connection.rpc);
  const signIn = useCodingPlanSignIn(service, environmentId, computerLabel, onOpenTerminal);
  const addProviderSheet = useSheet();
  const [addProviderTarget, setAddProviderTarget] = useState<{
    readonly providerId?: ByokProviderId | undefined;
    readonly replaceCredentialId?: string | undefined;
    readonly requestKey: number;
  }>({ requestKey: 0 });
  // Ticks the `Coding plans checked ... ago` footnote.
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 30_000);
    return () => clearInterval(timer);
  }, []);

  useDiscoveryRefreshOnMount(service, environmentId);
  useRefetchOnReadinessPush(modelReadiness, overviewQuery.refetch);

  const overview = overviewQuery.data;
  if (!overview) {
    return (
      <View className="gap-2" testID="bot-model-section">
        <Text className="px-1 text-label font-semibold text-fg-subtle">Bot model</Text>
        <View
          accessibilityRole={overviewQuery.isError ? "alert" : undefined}
          className="flex-row items-center justify-between gap-2 rounded-card bg-surface-card p-3.5"
        >
          <Text className="min-w-0 flex-1 text-label text-fg-subtle">
            {overviewQuery.isError ? "Could not load the Bot model." : "Loading the Bot model…"}
          </Text>
          {overviewQuery.isError && (
            <Button
              size="small"
              variant="secondary"
              testID="bot-model-retry"
              onPress={() => void overviewQuery.refetch()}
            >
              Try again
            </Button>
          )}
        </View>
      </View>
    );
  }

  function selectCodingPlan(codingPlan: CliSubscriptionKind) {
    updateSlots.mutate(
      { botId, brain: codingPlanTarget(codingPlan) },
      { onError: alertModelNotSwitched },
    );
  }

  function selectCredential(credential: ModelCredentialSummary, modelId?: string) {
    const fallbackSlotModelId = overview?.botModels?.find(
      (slot) => slot.brain.credentialId === credential.id && slot.brain.modelId.trim(),
    )?.brain.modelId;
    const chosenModelId =
      modelId || getRecommendedModelId(credential.provider) || fallbackSlotModelId || "";
    if (!chosenModelId) {
      openAddProvider();
      return;
    }
    updateSlots.mutate(
      {
        botId,
        brain: {
          mode: credential.mode,
          provider: credential.provider,
          modelId: chosenModelId,
          credentialId: credential.id,
        },
      },
      { onError: alertModelNotSwitched },
    );
  }

  function openAddProvider() {
    setAddProviderTarget((current) => ({ requestKey: current.requestKey + 1 }));
    void addProviderSheet.present();
  }

  function openReplaceCredential(credential: ModelCredentialSummary) {
    setAddProviderTarget((current) => ({
      providerId: credential.provider,
      replaceCredentialId: credential.id,
      requestKey: current.requestKey + 1,
    }));
    void addProviderSheet.present();
  }

  return (
    <>
      <BotModelSectionSurface
        overview={overview}
        computerLabel={computerLabel}
        readiness={modelReadiness ?? overview.readiness}
        now={now}
        signingIn={signIn.pending}
        onSelectCodingPlan={selectCodingPlan}
        onSignInCodingPlan={(codingPlan) => signIn.start(codingPlan)}
        onSelectCredential={selectCredential}
        onReplaceCredential={openReplaceCredential}
        onAddProvider={openAddProvider}
      />
      <AddProviderSheet
        controller={addProviderSheet}
        service={service}
        environmentId={environmentId}
        computerName={computerLabel}
        botId={botId}
        botName={botName}
        codingPlans={overview.codingPlans}
        credentials={overview.credentials}
        botModels={overview.botModels}
        initialStep={addProviderTarget.replaceCredentialId ? "replace" : "list"}
        initialProviderId={addProviderTarget.providerId}
        initialCredentialId={addProviderTarget.replaceCredentialId}
        requestKey={addProviderTarget.requestKey}
        onOpenTerminal={onOpenTerminal}
      />
    </>
  );
}

/**
 * `Sign in` for a coding plan (decision 0122): a terminal on the Bot's computer runs the agent's own login command
 * and is shown in the terminal view; readiness turns `Ready` on its own when that terminal exits.
 */
export function useCodingPlanSignIn(
  service: URL,
  environmentId: string,
  computerLabel: string,
  onOpenTerminal: (reference: TerminalReference, title?: string) => void,
) {
  const connection = relayConnectionFor(service, environmentId);
  const { signIn } = useModelAccessMutations(connection.id, connection.rpc);
  return {
    pending: signIn.isPending,
    start(codingPlan: CliSubscriptionKind) {
      const { displayName } = CODING_PLAN_SETUP[codingPlan];
      signIn.mutate(codingPlan, {
        onSuccess: ({ terminal }) =>
          onOpenTerminal({ environmentId, ...terminal }, `Sign in to ${displayName}`),
        onError: () =>
          Alert.alert(
            `Could not sign in to ${displayName}`,
            `Could not open a terminal on ${computerLabel}. Try again.`,
          ),
      });
    },
  };
}
