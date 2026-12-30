import type { BotModelReadiness } from "@sigo/bots/contract";
import {
  CODING_PLAN_SETUP,
  type ByokProviderId,
  type CliSubscriptionKind,
  type ModelCredentialSummary,
  type ModelSlotTarget,
} from "@sigo/model-access/contract";
import {
  chooseModel,
  modelAccessOverviewQueryOptions,
  thinkingLevels,
  useModelAccessMutations,
  withEffort,
} from "@sigo/model-access/headless";
import type { TerminalReference } from "@sigo/terminals/contract";
import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { Alert, View } from "react-native";

import { relayConnectionFor } from "../environment/relay.ts";
import { Button, useSheet } from "../ui/index.ts";
import { AddProviderSheet } from "./add-provider/index.ts";
import { alertModelNotSwitched } from "./alert-model-not-switched.ts";
import { HomeText } from "./bot-home-parts.tsx";
import { BotModelSectionSurface } from "./bot-model-section-surface.tsx";
import { ThinkingList } from "./model-lists.tsx";
import { useDiscoveryRefreshOnMount, useRefetchOnReadinessPush } from "./use-discovery-refresh.ts";

export {
  BotModelSectionSurface,
  type BotModelSectionSurfaceProps,
} from "./bot-model-section-surface.tsx";

/**
 * The page `Model` of a Bot (IOSBotChat `model`, ADR-0057, ADR-0070, decisions 0132, 0225 and 0245), and `Thinking`
 * behind its first row. Opening either looks again for the agents of the computer.
 */
export function BotModelSection({
  service,
  environmentId,
  botId,
  botName,
  computerLabel,
  modelReadiness,
  thinkingOnly = false,
  onOpenThinking,
  onOpenTerminal,
}: {
  readonly service: URL;
  readonly environmentId: string;
  readonly botId: string;
  readonly botName?: string | undefined;
  readonly computerLabel: string;
  readonly modelReadiness?: BotModelReadiness | undefined;
  /** Shows the levels in place of the models. */
  readonly thinkingOnly?: boolean | undefined;
  readonly onOpenThinking: () => void;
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

  useDiscoveryRefreshOnMount(service, environmentId);
  useRefetchOnReadinessPush(modelReadiness, overviewQuery.refetch);

  const overview = overviewQuery.data;
  if (!overview) {
    const { isError } = overviewQuery;
    return (
      <View className="gap-4" testID="bot-model-section" accessibilityLiveRegion="polite">
        <HomeText>
          {isError ? `Could not read the models of ${computerLabel}.` : "Reading the models\u2026"}
        </HomeText>
        {isError && (
          <Button
            full
            variant="secondary"
            testID="bot-model-retry"
            onPress={() => void overviewQuery.refetch()}
          >
            Try again
          </Button>
        )}
      </View>
    );
  }

  const brain = overview.botModel?.brain;
  const change = (next: ModelSlotTarget) =>
    updateSlots.mutate({ botId, brain: next }, { onError: alertModelNotSwitched });

  if (thinkingOnly) {
    const thinking = thinkingLevels(overview, brain);
    return brain && thinking ? (
      <ThinkingList
        thinking={thinking}
        onSelect={(effort) => {
          if (effort !== thinking.value) change(withEffort(brain, effort));
        }}
      />
    ) : (
      <HomeText>This model has no levels to choose.</HomeText>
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
        signingIn={signIn.pending}
        onSelectModel={(entry) => change(chooseModel(overview, brain, entry))}
        onOpenThinking={onOpenThinking}
        onSignInCodingPlan={(codingPlan) => signIn.start(codingPlan)}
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
    start: (codingPlan: CliSubscriptionKind) => {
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
