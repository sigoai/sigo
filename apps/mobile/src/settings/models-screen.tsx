// Mobile Settings > Models screen (`IOSModels`, ADR-0070 / Decision 0132).
// Groups coding plans and API keys per computer, loads live balances on demand, and hosts
// `AddProviderSheet` for adding, managing, replacing, disconnecting, and custom endpoints.
import { startCodingPlanSignIn } from "@sigo/model-access/client";
import {
  CODING_PLAN_SETUP,
  botIdsUsingCodingPlan,
  botIdsUsingCredential,
  getModelProvider,
  getModelProviderLabel,
  type CliSubscriptionKind,
  type CodingPlanReadiness,
  type CredentialBalanceResult,
  type ListedModelProviderId,
  type ModelAccessOverviewResponse,
  type ModelCredentialSummary,
} from "@sigo/model-access/contract";
import {
  ADD_PROVIDER_CODING_PLANS,
  credentialBalanceQueryOptions,
  modelAccessOverviewQueryOptions,
  readinessLabel,
  readinessTone,
  type ModelsPageQuickPick,
} from "@sigo/model-access/headless";
import type { TerminalReference } from "@sigo/terminals/contract";
import { useMutation, useQueries } from "@tanstack/react-query";
import { useRef } from "react";
import { Alert, Linking } from "react-native";

import type { Computer } from "../account/use-computers.ts";
import { AddProviderSheet, type AddProviderInitialStep } from "../bots/add-provider/index.ts";
import { useAccountBots } from "../bots/use-account-bots.ts";
import { createMobileBotTransport } from "../environment-api.ts";
import { relayConnectionFor } from "../environment/relay.ts";
import { useSheetWith } from "../ui/index.ts";
import {
  ModelsScreenSurface,
  type ModelsComputerSectionView,
  type ModelsProviderRowAction,
  type ModelsProviderRowView,
} from "./models-screen-surface.tsx";

export {
  ModelsScreenSurface,
  type ModelsComputerSectionView,
  type ModelsProviderRowAction,
  type ModelsProviderRowView,
  type ModelsScreenSurfaceProps,
} from "./models-screen-surface.tsx";

const CODING_PLAN_META_BY_ID = new Map(ADD_PROVIDER_CODING_PLANS.map((meta) => [meta.id, meta]));

interface ModelsSheetRequest {
  readonly environmentId: string;
  readonly computerName: string;
  readonly initialStep: AddProviderInitialStep;
  readonly initialProviderId?: ListedModelProviderId | undefined;
  readonly initialCredentialId?: string | undefined;
  readonly requestKey: number;
}

/** Summarize model setup across one or more computer overviews for Settings > Account > Models. */
export function summarizeModelsOverviews(
  overviews: readonly (ModelAccessOverviewResponse | undefined)[],
): string {
  const readyLabels: string[] = [];
  let hasAttention = false;
  let hasSignInRequired = false;

  for (const overview of overviews) {
    if (!overview) continue;
    for (const credential of overview.credentials) {
      if (
        credential.status === "invalid_key" ||
        credential.status === "out_of_credit" ||
        credential.verifiedAt === null
      ) {
        hasAttention = true;
      } else {
        readyLabels.push(
          credential.provider === "custom"
            ? credential.label || "Custom endpoint"
            : getModelProviderLabel(credential.provider),
        );
      }
    }
    for (const plan of overview.codingPlans) {
      if (plan.readiness.state === "ready") {
        readyLabels.push(plan.displayName);
      } else if (plan.readiness.state === "sign_in_required") {
        hasSignInRequired = true;
      }
    }
  }

  if (hasAttention) return "Needs attention";
  if (readyLabels.length === 1) return readyLabels[0] ?? "Not set up";
  if (readyLabels.length > 1) return `${readyLabels.length} connected`;
  if (hasSignInRequired) return "Sign in required";
  return "Not set up";
}

/** Concise summary for a single computer overview (Settings > Account > Models row). */
export function summarizeModelsOverview(overview: ModelAccessOverviewResponse | undefined): string {
  return summarizeModelsOverviews(overview ? [overview] : []);
}

/** Queries online computers' model overviews so Settings shows an accurate Models summary. */
export function useAccountModelsSummary(
  service: URL,
  computers: readonly Computer[] | undefined,
): string {
  const onlineComputers = (computers ?? []).filter((computer) => computer.online);
  const queries = useQueries({
    queries: onlineComputers.map((computer) => {
      const connection = relayConnectionFor(service, computer.id);
      return modelAccessOverviewQueryOptions(
        connection.id,
        createMobileBotTransport(connection),
        undefined,
        true,
      );
    }),
  });
  return summarizeModelsOverviews(queries.map((query) => query.data));
}

function formatComputerHeaderName(computer: Computer): string {
  if (!computer.online) {
    return `${computer.name} · offline`;
  }
  return computer.name;
}

function maskedKey(credential: ModelCredentialSummary): string {
  if (credential.keyLast4) return `••••${credential.keyLast4}`;
  return credential.keyHint;
}

function buildRowsForComputer(input: {
  readonly overview: ModelAccessOverviewResponse | undefined;
  readonly botNameById: ReadonlyMap<string, string>;
  readonly balanceByCredentialId: ReadonlyMap<string, CredentialBalanceResult>;
}): readonly ModelsProviderRowView[] {
  const { overview, botNameById, balanceByCredentialId } = input;
  if (!overview) return [];
  const rows: ModelsProviderRowView[] = [];

  for (const plan of overview.codingPlans) {
    if (plan.readiness.state === "not_found") continue;
    const meta = CODING_PLAN_META_BY_ID.get(plan.codingPlan);
    const usedIds = botIdsUsingCodingPlan(overview.botModels, plan.codingPlan);
    const usedNames = usedIds.map((id) => botNameById.get(id) ?? id);
    const tone = readinessTone(plan.readiness.state);
    const baseStatus = readinessLabel(plan.readiness);
    const statusLabel =
      plan.readiness.state === "ready" && usedNames.length > 0
        ? `Ready · used by ${usedNames.join(", ")}`
        : baseStatus;
    const action: ModelsProviderRowAction | undefined =
      plan.readiness.state === "sign_in_required"
        ? {
            kind: "sign_in",
            label: "Sign in",
            accessibilityLabel: `Sign in to ${plan.displayName}`,
            primary: false,
          }
        : undefined;

    rows.push({
      id: `plan:${plan.codingPlan}`,
      kind: "coding_plan",
      markId: meta?.markId ?? "anthropic",
      name: plan.displayName,
      kindLabel: "Plan",
      statusLabel,
      tone,
      ...(action !== undefined && { action }),
      codingPlan: plan.codingPlan,
    });
  }

  for (const credential of overview.credentials) {
    const providerDef = getModelProvider(credential.provider);
    const displayName =
      credential.provider === "custom"
        ? credential.label || "Custom endpoint"
        : providerDef.displayName;
    const usedIds = botIdsUsingCredential(overview.botModels, credential.id);
    const usedNames = usedIds.map((id) => botNameById.get(id) ?? id);
    const balance = balanceByCredentialId.get(credential.id);
    const masked = maskedKey(credential);

    let statusLabel: string;
    let tone: ModelsProviderRowView["tone"];
    let action: ModelsProviderRowAction | undefined;

    if (credential.status === "invalid_key" || credential.verifiedAt === null) {
      statusLabel = `Key rejected · ${masked}`;
      tone = "danger";
      action = {
        kind: "replace_key",
        label: "Replace",
        accessibilityLabel: `Replace ${displayName} key`,
        primary: true,
      };
    } else if (credential.status === "out_of_credit") {
      statusLabel = `Out of credit · ${masked}`;
      tone = "attention";
      if (providerDef.usageUrl) {
        action = {
          kind: "add_credit",
          label: "Add credit",
          accessibilityLabel: `Add credit on ${displayName}`,
          primary: false,
          url: providerDef.usageUrl,
        };
      }
    } else {
      tone = "done";
      const middle =
        balance?.status === "available" && balance.formatted ? balance.formatted : masked;
      statusLabel =
        usedNames.length > 0
          ? `Working · ${middle} · ${usedNames.join(", ")}`
          : `Working · ${middle}`;
    }

    rows.push({
      id: `cred:${credential.id}`,
      kind: "api_key",
      markId: credential.provider,
      name: displayName,
      kindLabel: "Key",
      statusLabel,
      tone,
      ...(action !== undefined && { action }),
      credentialId: credential.id,
      ...(credential.provider !== "custom" && { providerId: credential.provider }),
    });
  }

  return rows;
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

  const overviewQueries = useQueries({
    queries: onlineComputers.map((computer) => {
      const connection = relayConnectionFor(service, computer.id);
      return modelAccessOverviewQueryOptions(
        connection.id,
        createMobileBotTransport(connection),
        undefined,
        true,
      );
    }),
  });

  const overviewByEnv = new Map<string, ModelAccessOverviewResponse>();
  onlineComputers.forEach((computer, index) => {
    const data = overviewQueries[index]?.data;
    if (data) overviewByEnv.set(computer.id, data);
  });

  const balanceTargets: Array<{
    readonly environmentId: string;
    readonly credential: ModelCredentialSummary;
  }> = [];
  for (const computer of onlineComputers) {
    const overview = overviewByEnv.get(computer.id);
    if (!overview) continue;
    for (const credential of overview.credentials) {
      if (
        credential.status !== "invalid_key" &&
        credential.status !== "out_of_credit" &&
        credential.verifiedAt !== null &&
        getModelProvider(credential.provider).supportsBalance
      ) {
        balanceTargets.push({ environmentId: computer.id, credential });
      }
    }
  }

  const balanceQueries = useQueries({
    queries: balanceTargets.map(({ environmentId, credential }) => {
      const connection = relayConnectionFor(service, environmentId);
      return credentialBalanceQueryOptions(
        connection.id,
        createMobileBotTransport(connection),
        credential.id,
        true,
      );
    }),
  });

  const balanceByCredentialId = new Map<string, CredentialBalanceResult>();
  balanceTargets.forEach(({ credential }, index) => {
    const data = balanceQueries[index]?.data;
    if (data) balanceByCredentialId.set(credential.id, data);
  });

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
      : computer.name.toLowerCase().includes("cloud")
        ? "Nothing connected yet. Bots here need their own key."
        : "Nothing connected yet.";
    return {
      environmentId: computer.id,
      displayName: formatComputerHeaderName(computer),
      online: computer.online,
      rows,
      bareMessage,
    };
  });

  const anyOnlinePending =
    onlineComputers.length > 0 && overviewQueries.every((query) => query.isPending);
  const allOnlineFailed =
    onlineComputers.length > 0 && overviewQueries.every((query) => query.isError);
  const totalConnectedRows = sections.reduce((sum, section) => sum + section.rows.length, 0);
  const isEmpty = !anyOnlinePending && !allOnlineFailed && totalConnectedRows === 0;
  const primaryOnline = onlineComputers[0];

  function openSheet(
    targetEnvId: string | undefined,
    options: {
      readonly initialStep: AddProviderInitialStep;
      readonly initialProviderId?: ListedModelProviderId | undefined;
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
        onRetry={() => {
          for (const query of overviewQueries) {
            void query.refetch();
          }
        }}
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
