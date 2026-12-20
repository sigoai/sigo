import { startCodingPlanSignIn } from "@sigo/model-access/client";
import {
  CODING_PLAN_SETUP,
  botIdsUsingCodingPlan,
  botIdsUsingCredential,
  getCredentialDisplayName,
  getModelProvider,
  type ByokProviderId,
  type CliSubscriptionKind,
  type CodingPlanReadiness,
  type CredentialBalanceResult,
  type ModelAccessOverviewResponse,
  type ModelCredentialSummary,
} from "@sigo/model-access/contract";
import {
  ADD_PROVIDER_CODING_PLANS,
  formatBotNameListAnd,
  formatRelativeCheckTime,
  readinessLabel,
  readinessTone,
  useComputerModelsOverviews,
  type ModelsPageQuickPick,
} from "@sigo/model-access/headless";
import { useMutation } from "@tanstack/react-query";
import { useState } from "react";

import { toast } from "../../ui/index.ts";
import { AddProviderDialog } from "../bots/add-provider/index.ts";
import { useAccountBots } from "../bots/bots-api.ts";
import { useComputers, type Computer } from "../environment/computer-list.ts";
import { computerClient, environmentKey } from "../environment/environment-api.ts";
import { useEnvironmentContext } from "../environment/environment-context.ts";
import { useEnvironmentTopology } from "../environment/environment-projection.ts";
import { useOpenTerminalPane as useOpenWorkbenchTerminal } from "../environment/use-open-terminal-pane.ts";
import {
  ModelsSettingsPageView,
  type ModelsComputerSectionView,
  type ModelsProviderProblem,
  type ModelsProviderRowAction,
  type ModelsProviderRowView,
} from "./models-settings-view.tsx";

export {
  ModelsSettingsPageView,
  type ModelsComputerSectionView,
  type ModelsProviderProblem,
  type ModelsProviderRowAction,
  type ModelsProviderRowView,
  type ModelsSettingsPageViewProps,
} from "./models-settings-view.tsx";

interface DialogRequest {
  readonly environmentId: string;
  readonly computerName: string;
  readonly initialStep?: "list" | "connect" | "manage" | "replace" | "disconnect" | undefined;
  readonly initialProviderId?: ByokProviderId | undefined;
  readonly initialCredentialId?: string | undefined;
}

const CODING_PLAN_META_BY_ID = new Map(ADD_PROVIDER_CODING_PLANS.map((meta) => [meta.id, meta]));

/** Who a problem affects (decision 0165): the Bots that can't answer, or that none uses it yet. */
function impactOf(botNames: readonly string[]): string {
  return botNames.length > 0
    ? `${formatBotNameListAnd(botNames)} can't answer`
    : "no Bot uses it yet";
}

function usedByOf(names: readonly string[]): string {
  return names.length > 0 ? `Used by ${names.join(", ")}` : "";
}

/** Rows for one computer: fine providers say only their detail; a problem says what is wrong and who it affects. */
export function buildRowsForComputer(input: {
  readonly overview: ModelAccessOverviewResponse | undefined;
  readonly botNameById: ReadonlyMap<string, string>;
  readonly balanceByCredentialId: ReadonlyMap<string, CredentialBalanceResult>;
  readonly now?: number | undefined;
}): readonly ModelsProviderRowView[] {
  const { overview, botNameById, balanceByCredentialId, now } = input;
  if (!overview) return [];
  const rows: ModelsProviderRowView[] = [];
  const namesOf = (ids: readonly string[]) => ids.map((id) => botNameById.get(id) ?? id);

  for (const plan of overview.codingPlans) {
    const { readiness } = plan;
    if (readiness.state === "not_found") continue;
    const meta = CODING_PLAN_META_BY_ID.get(plan.codingPlan);
    const usedNames = namesOf(botIdsUsingCodingPlan(overview.botModels, plan.codingPlan));
    const signedOut = readiness.state === "sign_in_required";
    const label = signedOut ? "Signed out" : readinessLabel(readiness);
    const problem: ModelsProviderProblem | undefined =
      readiness.state === "ready"
        ? undefined
        : {
            tone: readinessTone(readiness.state) === "danger" ? "danger" : "attention",
            state: label,
            short: label.split(" · ")[0] ?? label,
            impact: impactOf(usedNames),
            // A signed-out coding plan no Bot uses is not a warning (decision 0165).
            loud: !signedOut || usedNames.length > 0,
          };
    rows.push({
      id: `plan:${plan.codingPlan}`,
      kind: "coding_plan",
      markId: meta?.markId ?? "anthropic",
      name: plan.displayName,
      detail: "Coding plan",
      usedBy: usedByOf(usedNames),
      ...(problem !== undefined && { problem }),
      ...(signedOut && { action: { kind: "sign_in", label: "Sign in" } as const }),
      codingPlan: plan.codingPlan,
    });
  }

  for (const cred of overview.credentials) {
    const providerDef = getModelProvider(cred.provider);
    const usedNames = namesOf(botIdsUsingCredential(overview.botModels, cred.id));
    const balance = balanceByCredentialId.get(cred.id);
    const masked = cred.keyLast4 ? `••••${cred.keyLast4}` : "";
    const detail = [
      "API key",
      masked,
      balance?.status === "available" ? balance.formatted : undefined,
    ]
      .filter(Boolean)
      .join(" · ");

    let problem: ModelsProviderProblem | undefined;
    let action: ModelsProviderRowAction | undefined;
    if (cred.status === "invalid_key") {
      const when =
        cred.checkedAt === null ? "" : ` ${formatRelativeCheckTime(cred.checkedAt, now)}`;
      problem = {
        tone: "danger",
        state: `Key rejected${when}`,
        short: "Key rejected",
        impact: impactOf(usedNames),
        loud: true,
      };
      action = { kind: "replace_key", label: "Replace key" };
    } else if (cred.status === "out_of_credit") {
      problem = {
        tone: "attention",
        state: "Out of credit",
        short: "Out of credit",
        impact: impactOf(usedNames),
        loud: true,
      };
      if (providerDef.usageUrl)
        action = { kind: "add_credit", label: "Add credit", url: providerDef.usageUrl };
    }

    rows.push({
      id: `cred:${cred.id}`,
      kind: "api_key",
      markId: cred.provider,
      name: getCredentialDisplayName(cred),
      detail,
      usedBy: usedByOf(usedNames),
      ...(problem !== undefined && { problem }),
      ...(action !== undefined && { action }),
      credentialId: cred.id,
      providerId: cred.provider,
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
  const workbench = useEnvironmentContext();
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

  const { overviewByEnv, balanceByCredentialId, anyOnlinePending, allOnlineFailed, retryAll } =
    useComputerModelsOverviews(
      onlineComputers.map((computer) => {
        const client = computerClient(workbench, computer.environmentId);
        return {
          environmentId: computer.environmentId,
          queryKey: environmentKey(client.target),
          rpc: client.rpc,
        };
      }),
    );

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
      const { rpc } = computerClient(workbench, input.environmentId);
      const started = await startCodingPlanSignIn(rpc, { codingPlan: input.codingPlan });
      return { environmentId: input.environmentId, terminal: started.terminal };
    },
    onSuccess: ({ environmentId, terminal }) => {
      openTerminal({ environmentId, ...terminal });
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
      ? "Its providers show up when it's back online"
      : computer.isCloud
        ? "Nothing connected yet. Bots on the cloud computer need a key added here"
        : "Nothing connected yet. Coding plans show up here once their agent is installed";
    return {
      environmentId: computer.environmentId,
      name: computer.name,
      tag: !online
        ? "Offline"
        : computer.local && computer.name !== "This computer"
          ? "This computer"
          : "",
      isCloud: computer.isCloud === true,
      online,
      rows,
      bareMessage,
    };
  });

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
        errorMessage={allOnlineFailed ? "Couldn't load models for this computer" : undefined}
        onRetry={retryAll}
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
