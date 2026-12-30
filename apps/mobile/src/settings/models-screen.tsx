// Settings > Models (`IOSModels`, ADR-0070, decision 0236): what every computer's Bots think with, and the
// `AddProviderSheet` that adds, manages, replaces and disconnects it.
import { startCodingPlanSignIn } from "@sigo/model-access/client";
import {
  CODING_PLAN_SETUP,
  type ByokProviderId,
  type CliSubscriptionKind,
  type CodingPlanReadiness,
  type ModelCredentialSummary,
} from "@sigo/model-access/contract";
import { useComputerModelsOverviews } from "@sigo/model-access/headless";
import type { TerminalReference } from "@sigo/terminals/contract";
import { useMutation } from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";
import { Alert } from "react-native";

import type { Computer } from "../account/use-computers.ts";
import { AddProviderSheet, type AddProviderInitialStep } from "../bots/add-provider/index.ts";
import { useAccountBots } from "../bots/use-account-bots.ts";
import { relayConnectionFor } from "../environment/relay.ts";
import { useSheetWith } from "../ui/index.ts";
import { buildRowsForComputer } from "./models-screen-summary.ts";
import {
  ModelsScreenSurface,
  type ModelsComputerSectionView,
  type ModelsProviderRowView,
  type ModelsView,
} from "./models-screen-surface.tsx";

/** After this long the page says which computer it is waiting for. */
const SLOW_AFTER_MS = 8000;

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
  onOpenTerminal,
}: {
  readonly service: URL;
  readonly computers: readonly Computer[] | undefined;
  readonly onOpenTerminal?: ((reference: TerminalReference, title?: string) => void) | undefined;
}) {
  const allComputers = computers ?? [];
  const onlineComputers = allComputers.filter((computer) => computer.online);
  const accountBots = useAccountBots(
    service,
    { computers: allComputers, failed: false, retry: () => undefined },
    onlineComputers.length > 0,
  );
  const sheet = useSheetWith<ModelsSheetRequest>();
  const requestSeqRef = useRef(0);

  const { overviewByEnv, anyOnlinePending, allOnlineFailed, retryAll } = useComputerModelsOverviews(
    onlineComputers.map((computer) => {
      const connection = relayConnectionFor(service, computer.id);
      return {
        environmentId: computer.id,
        queryKey: connection.id,
        rpc: connection.rpc,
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
      const started = await startCodingPlanSignIn(connection.rpc, {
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

  const sections = allComputers.map((computer): ModelsComputerSectionView => {
    const overview = computer.online ? overviewByEnv.get(computer.id) : undefined;
    return {
      environmentId: computer.id,
      name: computer.name,
      online: computer.online,
      rows: buildRowsForComputer({ overview, botNameById }),
      bare: !computer.online ? "Offline" : overview ? "Nothing yet" : "Not loaded yet",
    };
  });

  const loading = computers === undefined || anyOnlinePending;
  const [slow, setSlow] = useState(false);
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    if (!loading) return;
    const timer = setTimeout(() => setSlow(true), SLOW_AFTER_MS);
    return () => {
      clearTimeout(timer);
      setSlow(false);
    };
  }, [loading, attempt]);

  const primaryOnline = onlineComputers[0];
  const view: ModelsView = loading
    ? slow && primaryOnline
      ? { kind: "slow", computerName: primaryOnline.name }
      : { kind: "loading" }
    : allOnlineFailed
      ? { kind: "error" }
      : sections.every((section) => section.rows.length === 0)
        ? { kind: "empty" }
        : { kind: "list", computers: sections };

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

  function openRow(environmentId: string, row: ModelsProviderRowView) {
    if (row.kind === "coding_plan") {
      if (row.opens) signInMutation.mutate({ environmentId, codingPlan: row.codingPlan });
      return;
    }
    openSheet(environmentId, {
      initialStep: "manage",
      initialProviderId: row.providerId,
      initialCredentialId: row.credentialId,
    });
  }

  function fixRow(environmentId: string, row: ModelsProviderRowView) {
    if (row.kind === "coding_plan") {
      openRow(environmentId, row);
      return;
    }
    openSheet(environmentId, {
      initialStep: "replace",
      initialProviderId: row.providerId,
      initialCredentialId: row.credentialId,
    });
  }

  // The sheet can only be asked to open once it is there, so it stands ready for the first computer that is online.
  const activeSubject: ModelsSheetRequest | undefined =
    sheet.subject ??
    (primaryOnline && {
      environmentId: primaryOnline.id,
      computerName: primaryOnline.name,
      initialStep: "list",
      requestKey: 0,
    });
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
        view={view}
        onRetry={() => {
          setAttempt((count) => count + 1);
          retryAll();
        }}
        onAddProvider={(environmentId) => openSheet(environmentId, { initialStep: "list" })}
        onSelectRow={openRow}
        onFix={fixRow}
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
