import {
  CLI_SUBSCRIPTION_KINDS,
  type CliBrainAdapterKind,
  type CliSubscriptionKind,
  type CodingCliChoice,
  type DetectedCliAgent,
  type ModelCredentialSummary,
  type ModelSlotConfig,
  type ModelSlotTarget,
} from "./contract-core.ts";
import type { CodingPlanReadiness } from "./contract-readiness.ts";
import type { CredentialBalanceCurrency } from "./contract-wire.ts";
import { getModelProviderLabel } from "./provider-registry.ts";

/** Derive the user-facing display name for a stored credential (provider name, or host for custom endpoints). */
export function getCredentialDisplayName(
  credential: Pick<ModelCredentialSummary, "provider" | "baseUrl">,
): string {
  if (credential.provider !== "custom") {
    return getModelProviderLabel(credential.provider);
  }
  if (credential.baseUrl) {
    try {
      const host = new URL(credential.baseUrl).host;
      if (host.length > 0) return host;
    } catch {
      // Fall back to the canonical provider label when a custom base URL cannot be parsed.
    }
  }
  return getModelProviderLabel("custom");
}

/** Return the last four characters of an API key (or the full trimmed value when shorter). */
export function extractKeyLast4(rawKey: string): string {
  const trimmed = rawKey.trim();
  return trimmed.length <= 4 ? trimmed : trimmed.slice(-4);
}

/** Format a live remaining balance as shown in `DeskModels` and `DeskAddProvider` (`$12.40 left`, `¥86.20 left`). */
export function formatCredentialBalance(
  amount: number,
  currency: CredentialBalanceCurrency,
): string {
  const symbol = currency === "CNY" ? "¥" : "$";
  const clamped = Number.isFinite(amount) ? Math.max(0, amount) : 0;
  return `${symbol}${clamped.toFixed(2)} left`;
}

/** Return sorted Bot IDs whose `brain` or `routineCheap` slot references the given credential ID. */
export function botIdsUsingCredential(
  botModels: readonly ModelSlotConfig[] | undefined,
  credentialId: string,
): readonly string[] {
  if (!botModels || botModels.length === 0) return [];
  return botModels
    .filter(
      (slot) =>
        slot.brain.credentialId === credentialId || slot.routineCheap.credentialId === credentialId,
    )
    .map((slot) => slot.botId)
    .sort();
}

/** Return sorted Bot IDs whose `brain` or `routineCheap` slot uses the given coding plan. */
export function botIdsUsingCodingPlan(
  botModels: readonly ModelSlotConfig[] | undefined,
  codingPlan: CliSubscriptionKind,
): readonly string[] {
  if (!botModels || botModels.length === 0) return [];
  return botModels
    .filter(
      (slot) =>
        (slot.brain.mode === "subscription_cli" && slot.brain.cliKind === codingPlan) ||
        (slot.routineCheap.mode === "subscription_cli" && slot.routineCheap.cliKind === codingPlan),
    )
    .map((slot) => slot.botId)
    .sort();
}

/** Build the canonical environment-scoped subscription quota key for a personal CLI subscription. */
export function subscriptionKeyForCli(cliKind: CliSubscriptionKind): string {
  return `cli:${cliKind}`;
}

/** Map a personal subscription CLI kind to its quarantined brain adapter identifier. */
export function brainAdapterForCliKind(cliKind: CliSubscriptionKind): CliBrainAdapterKind {
  switch (cliKind) {
    case "claude-code":
      return "claude-agent-sdk";
    case "codex":
      return "codex-app-server";
    case "antigravity":
      return "antigravity-acp";
  }
}

/** Model ID a coding plan Bot model records; the coding agent runs its own default model. */
export const CODING_PLAN_MODEL_IDS: Readonly<Record<CliSubscriptionKind, string>> = {
  "claude-code": "claude-sonnet-4-5",
  codex: "gpt-5-codex",
  antigravity: "antigravity-pro",
};

/** The Bot model target that selects a coding plan. */
export function codingPlanTarget(codingPlan: CliSubscriptionKind): ModelSlotTarget {
  return {
    mode: "subscription_cli",
    provider: brainAdapterForCliKind(codingPlan),
    modelId: CODING_PLAN_MODEL_IDS[codingPlan],
    cliKind: codingPlan,
  };
}

/**
 * The coding plan a new Bot gets (ADR-0057, decision 0122): the first `Ready` one in the order
 * Claude Code, Codex, Antigravity, or `undefined` when none is ready (the Bot has `No model`).
 */
export function autoPickedCodingPlan(
  codingPlans: readonly CodingPlanReadiness[],
): CodingPlanReadiness | undefined {
  return CLI_SUBSCRIPTION_KINDS.map((kind) =>
    codingPlans.find((plan) => plan.codingPlan === kind),
  ).find((plan) => plan?.readiness.state === "ready");
}

/** Map a brain adapter identifier back to its canonical CLI subscription kind. */
export function cliKindForBrainAdapter(adapter: CliBrainAdapterKind): CliSubscriptionKind {
  switch (adapter) {
    case "claude-agent-sdk":
      return "claude-code";
    case "codex-app-server":
      return "codex";
    case "antigravity-acp":
      return "antigravity";
  }
}

/** Build a human-readable relative quota reset label for Bot settings and banners. */
export function formatQuotaResetSummary(resetsAt: number | null, now: number = Date.now()): string {
  if (resetsAt === null) return "Resuming automatically when quota resets";
  const remainingMs = resetsAt - now;
  if (remainingMs <= 0) return "Resetting now";
  const minutes = Math.ceil(remainingMs / 60_000);
  if (minutes < 60) return `Resumes in ${minutes} min`;
  const hours = Math.floor(minutes / 60);
  const remMin = minutes % 60;
  return remMin > 0 ? `Resumes in ${hours} h ${remMin} min` : `Resumes in ${hours} h`;
}

/** Pick the highest-priority locally detected coding CLI for `DeskBotNew` defaults. */
export function pickRecommendedCodingCli(
  detectedClis: readonly DetectedCliAgent[],
): CodingCliChoice {
  const detected = detectedClis.find((agent) => agent.detected);
  if (detected) return detected.id;
  return "claude-code";
}
