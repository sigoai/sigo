import {
  botIdsUsingCodingPlan,
  botIdsUsingCredential,
  getCredentialDisplayName,
  getModelProvider,
  type CredentialBalanceResult,
  type ModelAccessOverviewResponse,
  type ModelCredentialSummary,
} from "@sigo/model-access/contract";
import {
  ADD_PROVIDER_CODING_PLANS,
  modelAccessOverviewQueryOptions,
  readinessLabel,
  readinessTone,
} from "@sigo/model-access/headless";
import { useQueries } from "@tanstack/react-query";

import type { Computer } from "../account/use-computers.ts";
import { createMobileBotTransport } from "../environment-api.ts";
import { relayConnectionFor } from "../environment/relay.ts";
import type { ModelsProviderRowAction, ModelsProviderRowView } from "./models-screen-surface.tsx";

const CODING_PLAN_META_BY_ID = new Map(ADD_PROVIDER_CODING_PLANS.map((meta) => [meta.id, meta]));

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
      if (credential.status === "invalid_key" || credential.status === "out_of_credit") {
        hasAttention = true;
      } else {
        readyLabels.push(getCredentialDisplayName(credential));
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

export function formatComputerHeaderName(computer: Computer): string {
  if (!computer.online) {
    return `${computer.name} · offline`;
  }
  return computer.name;
}

function maskedKey(credential: ModelCredentialSummary): string {
  return credential.keyLast4 ? `••••${credential.keyLast4}` : "";
}

export function buildRowsForComputer(input: {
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
    const displayName = getCredentialDisplayName(credential);
    const usedIds = botIdsUsingCredential(overview.botModels, credential.id);
    const usedNames = usedIds.map((id) => botNameById.get(id) ?? id);
    const balance = balanceByCredentialId.get(credential.id);
    const masked = maskedKey(credential);

    let statusLabel: string;
    let tone: ModelsProviderRowView["tone"];
    let action: ModelsProviderRowAction | undefined;

    if (credential.status === "invalid_key") {
      statusLabel = masked ? `Key rejected · ${masked}` : "Key rejected";
      tone = "danger";
      action = {
        kind: "replace_key",
        label: "Replace",
        accessibilityLabel: `Replace ${displayName} key`,
        primary: true,
      };
    } else if (credential.status === "out_of_credit") {
      statusLabel = masked ? `Out of credit · ${masked}` : "Out of credit";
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
      const parts = ["Working"];
      if (middle) parts.push(middle);
      if (usedNames.length > 0) parts.push(usedNames.join(", "));
      statusLabel = parts.join(" · ");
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
      providerId: credential.provider,
    });
  }

  return rows;
}
