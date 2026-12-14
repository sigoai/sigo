import { startCodingPlanSignIn } from "@sigo/model-access/client";
import {
  CODING_PLAN_SETUP,
  botIdsUsingCodingPlan,
  botIdsUsingCredential,
  getModelProvider,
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
  formatCredentialStatusLine,
  modelAccessOverviewQueryOptions,
  readinessLabel,
  readinessTone,
  type ModelsPageQuickPick,
} from "@sigo/model-access/headless";
import { useMutation, useQueries } from "@tanstack/react-query";
import { useState } from "react";

import { toast } from "../../ui/index.ts";
import { AddProviderDialog } from "../bots/add-provider/index.ts";
import { useAccountBots } from "../bots/bots-api.ts";
import { createWebModelAccessTransport } from "../bots/model-access-api.ts";
import { computerClient, environmentKey } from "../environment/environment-api.ts";
import { useEnvironmentTopology } from "../environment/environment-projection.ts";
import { useOpenWorkbenchTerminal } from "../inbox/use-inbox-navigation.ts";
import { useComputers, type Computer } from "../workbench/computers.ts";
import { useWorkbench } from "../workbench/workbench-context.ts";
import {
  ModelsSettingsPageView,
  type ModelsComputerSectionView,
  type ModelsProviderRowAction,
  type ModelsProviderRowView,
} from "./models-settings-view.tsx";

export {
  ModelsSettingsPageView,
  type ModelsComputerSectionView,
  type ModelsProviderRowAction,
  type ModelsProviderRowView,
  type ModelsSettingsPageViewProps,
} from "./models-settings-view.tsx";

interface DialogRequest {
  readonly environmentId: string;
  readonly computerName: string;
  readonly initialStep?: "list" | "connect" | "manage" | "replace" | "disconnect" | undefined;
  readonly initialProviderId?: ListedModelProviderId | undefined;
  readonly initialCredentialId?: string | undefined;
}

const CODING_PLAN_META_BY_ID = new Map(ADD_PROVIDER_CODING_PLANS.map((meta) => [meta.id, meta]));

function formatComputerHeaderName(computer: Computer): string {
  if (computer.status !== "online") {
    return `${computer.name} · offline`;
  }
  if (computer.local && computer.name !== "This computer") {
    return `This computer · ${computer.name}`;
  }
  return computer.name;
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
    const action: ModelsProviderRowAction | undefined =
      plan.readiness.state === "sign_in_required"
        ? { kind: "sign_in", label: "Sign in", primary: false }
        : undefined;
    rows.push({
      id: `plan:${plan.codingPlan}`,
      kind: "coding_plan",
      markId: meta?.markId ?? "anthropic",
      name: plan.displayName,
      kindLabel: "Coding plan",
      statusLabel: readinessLabel(plan.readiness),
      tone,
      meta: usedNames.length > 0 ? `Used by ${usedNames.join(", ")}` : "",
      ...(action !== undefined && { action }),
      codingPlan: plan.codingPlan,
    });
  }

  for (const cred of overview.credentials) {
    const providerDef = getModelProvider(cred.provider);
    const usedIds = botIdsUsingCredential(overview.botModels, cred.id);
    const usedNames = usedIds.map((id) => botNameById.get(id) ?? id);
    const balance = balanceByCredentialId.get(cred.id);
    const statusLine = formatCredentialStatusLine(cred, {
      balanceFormatted: balance?.status === "available" ? balance.formatted : undefined,
    });

    let action: ModelsProviderRowAction | undefined;
    if (cred.status === "invalid_key") {
      action = { kind: "replace_key", label: "Replace key", primary: true };
    } else if (cred.status === "out_of_credit" && providerDef.usageUrl) {
      action = {
        kind: "add_credit",
        label: "Add credit",
        primary: false,
        url: providerDef.usageUrl,
      };
    }

    rows.push({
      id: `cred:${cred.id}`,
      kind: "api_key",
      markId: cred.provider,
      name: cred.provider === "custom" ? cred.label : providerDef.displayName,
      kindLabel: "API key",
      statusLabel: statusLine.label,
      tone: statusLine.tone,
      meta: usedNames.length > 0 ? `Used by ${usedNames.join(", ")}` : "",
      ...(action !== undefined && { action }),
      credentialId: cred.id,
      ...(cred.provider !== "custom" && { providerId: cred.provider }),
    });
  }

  return rows;
}

/**
 * Stateful Settings › Models page (`DeskModels`, ADR-0070 / Decision 0132).
 * Groups connected coding plans and API keys per computer, fetches live balances on demand,
 * and opens `AddProviderDialog` for adding, managing, replacing, or disconnecting keys.
 */
export function ModelsSettingsPage() {
  const workbench = useWorkbench();
  const topology = useEnvironmentTopology(workbench.client, workbench.host, true);
  const { computers: rawComputers } = useComputers(topology.projection?.directory);
  const computers: readonly Computer[] =
    rawComputers.length > 0
      ? rawComputers
      : [
          {
            environmentId: workbench.environmentId,
            name: topology.projection?.directory.name || "This computer",
            local: workbench.local,
            current: true,
            status: "online",
            approvalCode: undefined,
            directory: topology.projection?.directory,
          },
        ];

  const onlineComputers = computers.filter((item) => item.status === "online");
  const { bots } = useAccountBots(
    onlineComputers.map((item) => item.environmentId),
    onlineComputers.map((item) => ({
      environmentId: item.environmentId,
      name: item.name,
      offline: false,
      isCloud: item.isCloud,
      cloudState: item.cloudState,
      quotaExhausted: item.quotaExhausted,
    })),
    true,
  );

  const overviewQueries = useQueries({
    queries: onlineComputers.map((computer) => {
      const client = computerClient(workbench, computer.environmentId);
      return modelAccessOverviewQueryOptions(
        environmentKey(client.target),
        createWebModelAccessTransport(client),
        undefined,
        true,
      );
    }),
  });

  const overviewByEnv = new Map<string, ModelAccessOverviewResponse>();
  onlineComputers.forEach((computer, index) => {
    const data = overviewQueries[index]?.data;
    if (data) overviewByEnv.set(computer.environmentId, data);
  });

  // Live on-demand balance queries for OpenRouter, DeepSeek, and Kimi credentials on online computers.
  const balanceTargets: Array<{
    readonly environmentId: string;
    readonly credential: ModelCredentialSummary;
  }> = [];
  for (const computer of onlineComputers) {
    const overview = overviewByEnv.get(computer.environmentId);
    if (!overview) continue;
    for (const credential of overview.credentials) {
      if (
        credential.status !== "invalid_key" &&
        credential.status !== "out_of_credit" &&
        getModelProvider(credential.provider).supportsBalance
      ) {
        balanceTargets.push({ environmentId: computer.environmentId, credential });
      }
    }
  }

  const balanceQueries = useQueries({
    queries: balanceTargets.map(({ environmentId, credential }) => {
      const client = computerClient(workbench, environmentId);
      return credentialBalanceQueryOptions(
        environmentKey(client.target),
        createWebModelAccessTransport(client),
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

  const botNameById = new Map(bots.map((bot) => [bot.id, bot.name]));
  const [dialogRequest, setDialogRequest] = useState<DialogRequest | null>(null);
  const openTerminal = useOpenWorkbenchTerminal();
  const signInMutation = useMutation({
    retry: false,
    networkMode: "always",
    mutationFn: async (input: {
      readonly environmentId: string;
      readonly codingPlan: CliSubscriptionKind;
    }) => {
      const transport = createWebModelAccessTransport(
        computerClient(workbench, input.environmentId),
      );
      const started = await startCodingPlanSignIn(transport, { codingPlan: input.codingPlan });
      return { environmentId: input.environmentId, terminal: started.terminal };
    },
    onSuccess: ({ environmentId, terminal }) => {
      void openTerminal({ environmentId, ...terminal });
    },
    onError: () => {
      toast.error("Could not open a terminal to sign in.");
    },
  });

  const sections: ModelsComputerSectionView[] = computers.map((computer) => {
    const online = computer.status === "online";
    const overview = online ? overviewByEnv.get(computer.environmentId) : undefined;
    const rows = online
      ? buildRowsForComputer({ overview, botNameById, balanceByCredentialId })
      : [];
    const bareMessage = !online
      ? "Offline. Its providers show when it reconnects."
      : computer.isCloud
        ? "Nothing connected yet. Bots on the cloud computer need their own key here."
        : "Nothing connected yet. Coding plans appear here once their agent is installed.";
    return {
      environmentId: computer.environmentId,
      displayName: formatComputerHeaderName(computer),
      online,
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

  const primaryOnline = onlineComputers[0] ?? computers[0];

  function openDialog(
    targetEnvId: string | undefined,
    overrides?: Partial<Omit<DialogRequest, "environmentId" | "computerName">>,
  ) {
    const target = computers.find((item) => item.environmentId === targetEnvId) ?? primaryOnline;
    if (!target) return;
    setDialogRequest({
      environmentId: target.environmentId,
      computerName: target.name,
      ...overrides,
    });
  }

  function handleQuickPick(pick: ModelsPageQuickPick) {
    if (!primaryOnline) return;
    if (pick.kind === "api_key") {
      openDialog(primaryOnline.environmentId, {
        initialStep: "connect",
        initialProviderId: pick.id,
      });
      return;
    }
    const overview = overviewByEnv.get(primaryOnline.environmentId);
    const plan = overview?.codingPlans.find((item) => item.codingPlan === pick.id);
    if (plan?.readiness.state === "sign_in_required") {
      signInMutation.mutate({ environmentId: primaryOnline.environmentId, codingPlan: pick.id });
      return;
    }
    if (plan?.readiness.state === "not_found") {
      window.open(CODING_PLAN_SETUP[pick.id].installGuideUrl, "_blank", "noreferrer");
      return;
    }
    openDialog(primaryOnline.environmentId, { initialStep: "list" });
  }

  function handleSelectRow(environmentId: string, row: ModelsProviderRowView) {
    if (row.kind !== "api_key" || !row.credentialId || !row.providerId) return;
    openDialog(environmentId, {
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
      openDialog(environmentId, {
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

  const activeDialogOverview = dialogRequest
    ? overviewByEnv.get(dialogRequest.environmentId)
    : undefined;
  const activeDialogCodingPlans: readonly CodingPlanReadiness[] =
    activeDialogOverview?.codingPlans ?? [];
  const activeDialogCredentials: readonly ModelCredentialSummary[] =
    activeDialogOverview?.credentials ?? [];
  const activeDialogBots = dialogRequest
    ? bots
        .filter((bot) => bot.environmentId === dialogRequest.environmentId)
        .map((bot) => ({ id: bot.id, name: bot.name }))
    : [];

  return (
    <>
      <ModelsSettingsPageView
        isEmpty={isEmpty}
        computers={sections}
        loading={anyOnlinePending}
        errorMessage={allOnlineFailed ? "Couldn't load models for this computer." : undefined}
        onRetry={() => {
          for (const query of overviewQueries) {
            void query.refetch();
          }
        }}
        onOpenAddProvider={(envId) => openDialog(envId, { initialStep: "list" })}
        onQuickPick={handleQuickPick}
        onSelectRow={handleSelectRow}
        onRowAction={handleRowAction}
      />

      {dialogRequest && (
        <AddProviderDialog
          open
          onOpenChange={(next) => {
            if (!next) setDialogRequest(null);
          }}
          environmentId={dialogRequest.environmentId}
          computerName={dialogRequest.computerName}
          codingPlans={activeDialogCodingPlans}
          credentials={activeDialogCredentials}
          bots={activeDialogBots}
          botModels={activeDialogOverview?.botModels}
          initialStep={dialogRequest.initialStep}
          initialProviderId={dialogRequest.initialProviderId}
          initialCredentialId={dialogRequest.initialCredentialId}
        />
      )}
    </>
  );
}
