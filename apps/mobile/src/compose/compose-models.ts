// Model and effort choices for New on the phone (board IOSCompose, decision 0253).
import type { ChatChoice } from "@sigo/daemon-protocol";
import type { CliSubscriptionKind } from "@sigo/model-access/contract";
import type { ModelOverview } from "@sigo/model-access/headless";

import type { ComposeAgent } from "./start-terminal.ts";

/** Sentinel value for the agent's own default model or effort in native menus. */
export const COMPOSE_DEFAULT = "default" as const;

export interface ComposeChoice {
  readonly value: string;
  readonly name: string;
}

export interface ComposeModelOptions {
  /** Whether this agent can report model or effort choices on an online computer. */
  readonly supported: boolean;
  readonly models: readonly ComposeChoice[];
  readonly efforts: readonly ComposeChoice[];
}

export function codingPlanOfAgent(agent: ComposeAgent): CliSubscriptionKind | undefined {
  switch (agent) {
    case "claude":
      return "claude-code";
    case "codex":
      return "codex";
    case "antigravity":
      return "antigravity";
    case "opencode":
    case "pi":
    case "shell":
      return undefined;
  }
}

function formatEffortName(name: string): string {
  if (name === "xhigh") return "Extra high";
  return name.length > 0 ? name.charAt(0).toUpperCase() + name.slice(1) : name;
}

/** Resolves the Model and Effort choices of `agent` from the computer's model overview. */
export function composeModelOptions(
  agent: ComposeAgent,
  overview: ModelOverview | undefined,
  selectedModel: string | undefined,
): ComposeModelOptions {
  const plan = codingPlanOfAgent(agent);
  if (!plan) return { supported: false, models: [], efforts: [] };
  if (!overview) return { supported: true, models: [], efforts: [] };
  const choices = overview.codingPlanChoices?.find((entry) => entry.codingPlan === plan);
  if (!choices) return { supported: false, models: [], efforts: [] };
  const models: ComposeChoice[] = choices.models.map(({ value, name }) => ({ value, name }));
  const modelEfforts =
    selectedModel !== undefined
      ? choices.models.find((model) => model.value === selectedModel)?.efforts
      : undefined;
  const efforts: ComposeChoice[] = (modelEfforts ?? choices.efforts).map(({ value, name }) => ({
    value,
    name: formatEffortName(name),
  }));
  return {
    supported: models.length > 0 || efforts.length > 0,
    models,
    efforts,
  };
}

/** Keeps an effort value only when the active model or agent still supports it. */
export function reconcileComposeEffort(
  effort: string | undefined,
  efforts: readonly ComposeChoice[],
): string | undefined {
  if (effort === undefined) return undefined;
  return efforts.some((choice) => choice.value === effort) ? effort : undefined;
}

/** Label on the single-row agent chip: chosen model name once selected, else the agent's short name. */
export function composeChipLabel({
  bare,
  away,
  short,
  modelName,
}: {
  readonly bare: boolean;
  readonly away: boolean;
  readonly short: string;
  readonly modelName: string | undefined;
}): string {
  if (bare) return "No agent";
  if (away) return "";
  return modelName ?? short;
}

/** Matches a pre-selected model or effort against the live choices reported by an agent session. */
export function matchChatChoice(
  choices: readonly ChatChoice[],
  wanted: ComposeChoice,
): ChatChoice | undefined {
  const exact = choices.find((choice) => choice.id === wanted.value);
  if (exact) return exact;
  const wantedValue = wanted.value.toLowerCase();
  const wantedName = wanted.name.toLowerCase();
  const byName = choices.find((choice) => {
    const id = choice.id.toLowerCase();
    const label = choice.label.toLowerCase();
    return id === wantedValue || id === wantedName || label === wantedValue || label === wantedName;
  });
  if (byName) return byName;
  return choices.find((choice) => {
    const label = choice.label.toLowerCase();
    return label.startsWith(`${wantedName} `) || label.startsWith(`${wantedValue} `);
  });
}
