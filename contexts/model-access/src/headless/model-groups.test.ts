import { describe, expect, test } from "vitest";

import type { CodingPlanReadiness, ModelCredentialSummary, ModelSlotTarget } from "../contract.ts";
import {
  chooseModel,
  chosenModel,
  modelGroups,
  newBotModelGroups,
  thinkingLevels,
  type ModelOverview,
} from "./index.ts";

const plan = (
  codingPlan: CodingPlanReadiness["codingPlan"],
  displayName: string,
  state: CodingPlanReadiness["readiness"]["state"],
): CodingPlanReadiness => ({
  codingPlan,
  displayName,
  readiness: { state, fix: null, checkedAt: 1 },
});
const key = (id: string, overrides: Partial<ModelCredentialSummary> = {}) =>
  ({
    id,
    environmentId: "env_1",
    provider: "anthropic",
    mode: "byok_api",
    keyLast4: "4821",
    status: "ok",
    checkedAt: null,
    createdAt: 1,
    updatedAt: 1,
    ...overrides,
  }) as ModelCredentialSummary;
const level = (value: string, name: string) => ({ value, name, description: `${name} depth` });

const overview: ModelOverview = {
  codingPlans: [
    plan("claude-code", "Claude Code", "sign_in_required"),
    plan("codex", "Codex", "ready"),
    plan("antigravity", "Antigravity", "not_found"),
  ],
  codingPlanChoices: [
    {
      codingPlan: "codex",
      models: [
        {
          value: "sol",
          name: "Sol",
          description: "Fast",
          efforts: [level("low", "low"), level("xhigh", "xhigh")],
        },
        { value: "luna", name: "Luna", description: "Small", efforts: [level("low", "Low")] },
      ],
      efforts: [level("medium", "Medium")],
    },
  ],
  credentials: [key("k1"), key("k2", { status: "invalid_key" })],
  botModels: [],
};
const codex: ModelSlotTarget = {
  mode: "subscription_cli",
  provider: "codex-app-server",
  modelId: "default",
  cliKind: "codex",
};
const entry = (value: string, brain?: ModelSlotTarget) => {
  const found = modelGroups(overview, brain)
    .flatMap(({ entries }) => entries)
    .find((item) => item.value === value);
  if (!found) throw new Error(`No entry ${value}`);
  return found;
};

describe("the models a Bot can work with", () => {
  test("New Bot lists the models of what is ready, then a plan to sign in to", () => {
    const groups = newBotModelGroups(overview, codex);
    expect(groups.map(({ name, note, ready }) => [name, note, ready])).toEqual([
      ["Codex", "Your plan", true],
      ["Anthropic", "API key \u2022\u2022\u2022\u20224821", true],
      ["Claude Code", "Sign in required", false],
    ]);
    expect(groups[0]?.entries.map(({ name, note, on }) => [name, note, on])).toEqual([
      ["Default", "Whatever Codex is set to", true],
      ["Sol", undefined, false],
      ["Luna", undefined, false],
    ]);
    expect(chosenModel(groups)).toMatchObject({
      label: "Codex \u00b7 Default",
      means: "on your Codex plan",
    });
  });

  test("a model that is on no list any more stays visible", () => {
    const groups = modelGroups(overview, { ...codex, modelId: "retired" });
    expect(chosenModel(groups)?.label).toBe("retired");
    expect(chosenModel(modelGroups(undefined, codex))).toBeUndefined();
  });

  test("a rejected key has no models, and a key in use says which one it runs", () => {
    const brain = { ...entry("key:k1/claude-opus-4-6").target };
    expect(chosenModel(modelGroups(overview, brain))).toMatchObject({
      means: "with your Anthropic key",
      entry: { target: { credentialId: "k1", modelId: "claude-opus-4-6" } },
    });
    expect(modelGroups(overview, brain).find(({ id }) => id === "key:k2")?.entries).toEqual([]);
  });

  test("levels are those of the model, and a key has none", () => {
    const names = (brain: ModelSlotTarget | undefined) =>
      thinkingLevels(overview, brain)?.choices.map(({ name }) => name);
    expect(names(codex)).toEqual(["Default", "Medium"]);
    expect(names({ ...codex, modelId: "sol" })).toEqual(["Default", "Low", "Extra high"]);
    expect(names(entry("key:k1/claude-opus-4-6").target)).toBeUndefined();
    expect(names(entry("plan:claude-code").target)).toBeUndefined();
    expect(names(undefined)).toBeUndefined();
  });

  test("the level stays only where the new model has it", () => {
    const sol = { ...codex, modelId: "sol" };
    const luna = entry("plan:codex/luna", sol);
    expect(chooseModel(overview, { ...sol, effort: "low" }, luna)).toMatchObject({
      modelId: "luna",
      effort: "low",
    });
    expect(chooseModel(overview, { ...sol, effort: "xhigh" }, luna)).not.toHaveProperty("effort");
    const claude = entry("plan:claude-code", sol);
    expect(chooseModel(overview, { ...sol, effort: "low" }, claude)).toEqual(claude.target);
  });
});
