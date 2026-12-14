// Mobile Settings > Models screen (`IOSModels`, ADR-0070 / Decision 0132).
// Groups coding plans and API keys per computer, loads live balances on demand, and hosts
// `AddProviderSheet` for adding, managing, replacing, disconnecting, and custom endpoints.
import { startCodingPlanSignIn } from "@sigo/model-access/client";
import {
  CODING_PLAN_SETUP,
  type ByokProviderId,
  type CliSubscriptionKind,
  type CodingPlanReadiness,
  type ModelCredentialSummary,
} from "@sigo/model-access/contract";
import { useComputerModelsOverviews, type ModelsPageQuickPick } from "@sigo/model-access/headless";
import type { TerminalReference } from "@sigo/terminals/contract";
import { useMutation } from "@tanstack/react-query";
import { useRef } from "react";
import { Alert, Linking } from "react-native";

import type { Computer } from "../account/use-computers.ts";
import { AddProviderSheet, type AddProviderInitialStep } from "../bots/add-provider/index.ts";
import { useAccountBots } from "../bots/use-account-bots.ts";
import { createMobileBotTransport } from "../environment-api.ts";
import { relayConnectionFor } from "../environment/relay.ts";
import { useSheetWith } from "../ui/index.ts";
import { buildRowsForComputer, formatComputerHeaderName } from "./models-screen-summary.ts";
import {
  ModelsScreenSurface,
  type ModelsComputerSectionView,
  type ModelsProviderRowAction,
  type ModelsProviderRowView,
} from "./models-screen-surface.tsx";

export {
  summarizeModelsOverview,
  summarizeModelsOverviews,
  useAccountModelsSummary,
} from "./models-screen-summary.ts";
export {
  ModelsScreenSurface,
  type ModelsComputerSectionView,
  type ModelsProviderRowAction,
  type ModelsProviderRowView,
  type ModelsScreenSurfaceProps,
} from "./models-screen-surface.tsx";

interface ModelsSheetRequest {
  readonly environmentId: string;
  readonly computerName: string;
  readonly initialStep: AddProviderInitialStep;
  readonly initialProviderId?: ByokProviderId | undefined;
  readonly initialCredentialId?: string | undefined;
  readonly requestKey: number;
}

export function ModelsScreen({
  service,
  computers,
  scrollProps,
  onOpenTerminal,
}: {
  readonly service: URL;
  readonly computers: readonly Computer[] | undefined;
  readonly scrollProps?: Record<string, unknown> | undefined;
  readonly onOpenTerminal?: ((reference: TerminalReference, title?: string) => void) | undefined;
}) {
  const allComputers = computers ?? [];
  const onlineComputers = allComputers.filter((computer) => computer.online);
  const accountBots = useAccountBots(service, allComputers, onlineComputers.length > 0);
  const sheet = useSheetWith<ModelsSheetRequest>();
  const requestSeqRef = useRef(0);

  const { overviewByEnv, balanceByCredentialId, anyOnlinePending, allOnlineFailed, retryAll } =
    useComputerModelsOverviews(
      onlineComputers.map((computer) => {
        const connection = relayConnectionFor(service, computer.id);
        return {
          environmentId: computer.id,
          queryKey: connection.id,
          transport: createMobileBotTransport(connection),
        };
      }),
    );

  const botNameById = new Map(accountBots.entries.map((entry) => [entry.bot.id, entry.bot.name]));

  const signInMutation = useMutation({
    retry: false,
    networkMode: "always",
    mutationFn: async (input: {
      readonly environmentId: string;
      readonly codingPlan: CliSubscriptionKind;
    }) => {
      const connection = relayConnectionFor(service, input.environmentId);
      const started = await startCodingPlanSignIn(createMobileBotTransport(connection), {
        codingPlan: input.codingPlan,
      });
      return {
        environmentId: input.environmentId,
        codingPlan: input.codingPlan,
        terminal: started.terminal,
      };
    },
    onSuccess: ({ environmentId, codingPlan, terminal }) => {
      const { displayName } = CODING_PLAN_SETUP[codingPlan];
      onOpenTerminal?.({ environmentId, ...terminal }, `Sign in to ${displayName}`);
    },
    onError: (_error, variables) => {
      const { displayName } = CODING_PLAN_SETUP[variables.codingPlan];
      Alert.alert(`Could not sign in to ${displayName}`, "Could not open a terminal. Try again.");
    },
  });

  const sections: ModelsComputerSectionView[] = allComputers.map((computer) => {
    const overview = computer.online ? overviewByEnv.get(computer.id) : undefined;
    const rows = computer.online
      ? buildRowsForComputer({ overview, botNameById, balanceByCredentialId })
      : [];
    const bareMessage = !computer.online
      ? "Offline. Its providers show when it reconnects."
      : "Nothing connected yet.";
    return {
      environmentId: computer.id,
      displayName: formatComputerHeaderName(computer),
      online: computer.online,
      rows,
      bareMessage,
    };
  });

  const totalConnectedRows = sections.reduce((sum, section) => sum + section.rows.length, 0);
  const isEmpty = !anyOnlinePending && !allOnlineFailed && totalConnectedRows === 0;
  const primaryOnline = onlineComputers[0];

  function openSheet(
    targetEnvId: string | undefined,
    options: {
      readonly initialStep: AddProviderInitialStep;
      readonly initialProviderId?: ByokProviderId | undefined;
      readonly initialCredentialId?: string | undefined;
    },
  ) {
    const target =
      (targetEnvId ? onlineComputers.find((item) => item.id === targetEnvId) : undefined) ??
      primaryOnline;
    if (!target) {
      Alert.alert(
        "No computer online",
        "Bring a computer online to connect a provider or manage API keys.",
      );
      return;
    }
    requestSeqRef.current += 1;
    void sheet.present({
      environmentId: target.id,
      computerName: target.name,
      initialStep: options.initialStep,
      initialProviderId: options.initialProviderId,
      initialCredentialId: options.initialCredentialId,
      requestKey: requestSeqRef.current,
    });
  }

  function handleQuickPick(pick: ModelsPageQuickPick) {
    if (!primaryOnline) {
      Alert.alert(
        "No computer online",
        "Bring a computer online to connect a provider or sign in to a coding plan.",
      );
      return;
    }
    if (pick.kind === "api_key") {
      openSheet(primaryOnline.id, {
        initialStep: "connect",
        initialProviderId: pick.id,
      });
      return;
    }
    const overview = overviewByEnv.get(primaryOnline.id);
    const plan = overview?.codingPlans.find((item) => item.codingPlan === pick.id);
    if (plan?.readiness.state === "sign_in_required") {
      signInMutation.mutate({ environmentId: primaryOnline.id, codingPlan: pick.id });
      return;
    }
    if (plan?.readiness.state === "not_found") {
      void Linking.openURL(CODING_PLAN_SETUP[pick.id].installGuideUrl);
      return;
    }
    openSheet(primaryOnline.id, { initialStep: "list" });
  }

  function handleSelectRow(environmentId: string, row: ModelsProviderRowView) {
    if (row.kind !== "api_key" || !row.credentialId || !row.providerId) return;
    openSheet(environmentId, {
      initialStep: "manage",
      initialProviderId: row.providerId,
      initialCredentialId: row.credentialId,
    });
  }

  function handleRowAction(
    environmentId: string,
    row: ModelsProviderRowView,
    action: ModelsProviderRowAction,
  ) {
    if (action.kind === "replace_key" && row.credentialId && row.providerId) {
      openSheet(environmentId, {
        initialStep: "replace",
        initialProviderId: row.providerId,
        initialCredentialId: row.credentialId,
      });
      return;
    }
    if (action.kind === "sign_in" && row.codingPlan) {
      signInMutation.mutate({ environmentId, codingPlan: row.codingPlan });
    }
  }

  const activeSubject = sheet.subject;
  const activeOverview = activeSubject ? overviewByEnv.get(activeSubject.environmentId) : undefined;
  const activeCodingPlans: readonly CodingPlanReadiness[] = activeOverview?.codingPlans ?? [];
  const activeCredentials: readonly ModelCredentialSummary[] = activeOverview?.credentials ?? [];
  const activeBots = activeSubject
    ? accountBots.entries
        .filter((entry) => entry.environmentId === activeSubject.environmentId)
        .map((entry) => ({ id: entry.bot.id, name: entry.bot.name }))
    : [];

  return (
    <>
      <ModelsScreenSurface
        isEmpty={isEmpty}
        computers={sections}
        loading={anyOnlinePending}
        errorMessage={allOnlineFailed ? "Could not load models from your computers." : undefined}
        scrollProps={scrollProps}
        onRetry={retryAll}
        onOpenAddProvider={(envId) => openSheet(envId, { initialStep: "list" })}
        onQuickPick={handleQuickPick}
        onSelectRow={handleSelectRow}
        onRowAction={handleRowAction}
      />

      {activeSubject && (
        <AddProviderSheet
          controller={sheet.controller}
          service={service}
          environmentId={activeSubject.environmentId}
          computerName={activeSubject.computerName}
          codingPlans={activeCodingPlans}
          credentials={activeCredentials}
          bots={activeBots}
          botModels={activeOverview?.botModels}
          initialStep={activeSubject.initialStep}
          initialProviderId={activeSubject.initialProviderId}
          initialCredentialId={activeSubject.initialCredentialId}
          requestKey={activeSubject.requestKey}
          onOpenTerminal={onOpenTerminal}
        />
      )}
    </>
  );
}
