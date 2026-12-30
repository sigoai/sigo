import {
  CODING_PLAN_DEFAULT_MODEL_ID,
  codingPlanModelId,
  getModelProvider,
  getRecommendedModelId,
  type CodingPlanChoice,
  type CodingPlanChoices,
  type CodingPlanReadiness,
  type ModelCredentialSummary,
  type ModelSlotTarget,
} from "../contract.ts";

/** What the Model or Thinking row of Bot settings shows and offers (decision 0137). */
export interface ModelValueRow {
  readonly value: string;
  readonly valueName: string;
  readonly sub?: string | undefined;
  readonly choices: readonly CodingPlanChoice[];
  readonly disabled: boolean;
}

const UNSET: ModelValueRow = { value: "", valueName: "—", choices: [], disabled: true };

function valueRow(value: string, choices: readonly CodingPlanChoice[]): ModelValueRow {
  const chosen = choices.find((choice) => choice.value === value);
  return {
    value,
    valueName: chosen?.name ?? value,
    sub: chosen?.description,
    choices,
    disabled: choices.length < 2,
  };
}

/** The thinking levels a coding plan model offers: its own, else the plan's. */
function effortsOf(choices: CodingPlanChoices | undefined, modelId: string) {
  return (
    choices?.models.find((model) => model.value === modelId)?.efforts ??
    choices?.efforts ??
    []
  ).map(({ value, name, description }) => ({ value, name: levelName(name), description }));
}

/** Codex names its levels by their ids; Claude Code already says `Extra high`. */
function levelName(name: string): string {
  return name === "xhigh" ? "Extra high" : name.charAt(0).toUpperCase() + name.slice(1);
}

/**
 * The Model and Thinking rows for the Bot's provider. Both stay disabled until the provider is
 * ready; `Default` is the coding agent's own setting, and API keys have no thinking level.
 */
export function botModelValueRows(input: {
  readonly brain: ModelSlotTarget | undefined;
  readonly plan: CodingPlanReadiness | undefined;
  readonly credential: ModelCredentialSummary | undefined;
  readonly choices: CodingPlanChoices | undefined;
  readonly ready: boolean;
}): { readonly model: ModelValueRow; readonly thinking: ModelValueRow } {
  const { brain, plan, credential, choices, ready } = input;
  if (!brain || !ready || (!plan && !credential)) {
    return { model: { ...UNSET, sub: "Choose a ready provider first" }, thinking: UNSET };
  }
  if (plan) {
    const own = {
      value: CODING_PLAN_DEFAULT_MODEL_ID,
      name: "Default",
      description: `Whatever ${plan.displayName} is set to`,
    };
    const modelId = codingPlanModelId(brain);
    return {
      model: valueRow(modelId, [own, ...(choices?.models ?? [])]),
      thinking: valueRow(brain.effort ?? own.value, [own, ...effortsOf(choices, modelId)]),
    };
  }
  const provider = credential?.provider ?? "custom";
  const models = getModelProvider(provider).models.map((model) => ({
    value: model.id,
    name: model.displayName,
    description: model.recommended
      ? "Recommended"
      : `${Math.round(model.contextWindow / 1000)}k context`,
  }));
  return {
    model: valueRow(brain.modelId || getRecommendedModelId(provider), models),
    thinking: { ...UNSET, sub: "Not available for API keys" },
  };
}

/** The Bot model after choosing a model; a coding plan keeps its thinking level only where the model offers it. */
export function withModel(
  brain: ModelSlotTarget,
  modelId: string,
  choices: CodingPlanChoices | undefined,
): ModelSlotTarget {
  const { effort, ...rest } = brain;
  const keeps =
    effort !== undefined && effortsOf(choices, modelId).some((level) => level.value === effort);
  return { ...rest, modelId, ...(keeps && { effort }) };
}

/** The Bot model after choosing a thinking level; `Default` leaves it to the coding agent. */
export function withEffort(brain: ModelSlotTarget, effort: string): ModelSlotTarget {
  const { effort: _previous, ...rest } = brain;
  return effort === CODING_PLAN_DEFAULT_MODEL_ID ? rest : { ...rest, effort };
}
