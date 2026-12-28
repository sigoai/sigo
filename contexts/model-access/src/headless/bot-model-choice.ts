// The model of a Bot as one value and at most one problem (decision 0220). The Web page and the phone share it.
import {
  getCredentialDisplayName,
  getModelProvider,
  getRecommendedModelId,
  type CodingPlanReadiness,
  type ModelAccessOverviewResponse,
  type ModelCredentialSummary,
  type ModelSlotTarget,
} from "../contract.ts";
import { describeBotModelCredentialStatus } from "./manage-provider-copy.ts";
import { readinessLabel, readinessTone, type ReadinessTone } from "./readiness-copy.ts";

/** A Bot on this key, with the model it uses now, else the usual one, else the one that another Bot uses with it. */
export function credentialTarget(
  { id, mode, provider }: ModelCredentialSummary,
  others: readonly { readonly brain: ModelSlotTarget }[] | undefined,
  brain?: ModelSlotTarget,
): ModelSlotTarget | undefined {
  const modelId =
    (brain?.credentialId === id ? brain.modelId : undefined) ||
    getRecommendedModelId(provider) ||
    others?.find((slot) => slot.brain.credentialId === id && slot.brain.modelId.trim())?.brain
      .modelId;
  return modelId ? { mode, provider, modelId, credentialId: id } : undefined;
}

/** What a key is called in a list: its model, or the provider while no model is known. */
export function keyName(
  credential: ModelCredentialSummary,
  target: ModelSlotTarget | undefined,
): string {
  const model = getModelProvider(credential.provider).models.find(
    ({ id }) => id === target?.modelId,
  );
  return model?.displayName ?? (target?.modelId || getCredentialDisplayName(credential));
}

export interface ProviderLine {
  readonly tone: ReadinessTone;
  readonly text: string;
  /** `ready` for a plan and `ok` for a key can answer; any other cannot. */
  readonly state: string;
}

/** What stands under a coding plan: that it is ready, or why it is not. */
export function planLine(plan: CodingPlanReadiness, computerLabel: string): ProviderLine {
  const { readiness } = plan;
  const text =
    readiness.state === "ready"
      ? "Coding plan · Ready"
      : readiness.state === "not_found"
        ? `Not found on ${computerLabel}`
        : readinessLabel(readiness);
  return { tone: readinessTone(readiness.state), text, state: readiness.state };
}

/** What stands under an API key: that it is ready, or why it is not. */
export function keyLine(credential: ModelCredentialSummary): ProviderLine {
  const status = describeBotModelCredentialStatus(credential);
  const last4 = credential.keyLast4.trim();
  const text =
    status.kind === "ok" ? `${last4 ? `API key ••••${last4} · ` : ""}Ready` : status.text;
  return { tone: status.tone, text, state: status.kind };
}

export interface BotModelChoice {
  readonly plan: CodingPlanReadiness | undefined;
  readonly credential: ModelCredentialSummary | undefined;
  /** The name of what is chosen. */
  readonly value: string;
  /** Why it cannot answer now. */
  readonly problem: string | undefined;
}

export function botModelChoice(
  overview: Pick<
    ModelAccessOverviewResponse,
    "botModel" | "botModels" | "codingPlans" | "credentials"
  >,
  computerLabel: string,
): BotModelChoice {
  const brain = overview.botModel?.brain;
  const usesPlan = brain?.mode === "subscription_cli";
  const plan = overview.codingPlans.find(
    ({ codingPlan }) => usesPlan && codingPlan === brain.cliKind,
  );
  const credential = overview.credentials.find(({ id }) => !usesPlan && id === brain?.credentialId);
  if (plan) {
    const { state, text } = planLine(plan, computerLabel);
    return {
      plan,
      credential: undefined,
      value: plan.displayName,
      problem: state === "ready" ? undefined : text,
    };
  }
  if (credential) {
    const { state, text } = keyLine(credential);
    return {
      plan: undefined,
      credential,
      value: keyName(credential, credentialTarget(credential, overview.botModels, brain)),
      problem: state === "ok" ? undefined : text,
    };
  }
  return {
    plan: undefined,
    credential: undefined,
    value: "Choose…",
    problem: "Nothing chosen yet",
  };
}
