import { describe, expect, test } from "vitest";

import type { CodingPlanReadiness, ModelCredentialSummary, ModelSlotTarget } from "../contract.ts";
import { botModelChoice, credentialTarget, keyLine, keyName, planLine } from "./index.ts";

const codex = (state: CodingPlanReadiness["readiness"]["state"]): CodingPlanReadiness => ({
  codingPlan: "codex",
  displayName: "Codex",
  readiness: { state, fix: null, checkedAt: 1 },
});

const key = (overrides: Partial<ModelCredentialSummary> = {}): ModelCredentialSummary => ({
  id: "cred_1",
  environmentId: "env_1",
  provider: "anthropic",
  mode: "byok_api",
  keyLast4: "4821",
  status: "ok",
  checkedAt: null,
  createdAt: 1,
  updatedAt: 1,
  ...overrides,
});

const endpoint = key({
  id: "cred_2",
  provider: "custom",
  mode: "custom_https",
  baseUrl: "https://llm.acme.dev/v1",
});

const onKey = (modelId: string, credentialId = "cred_1"): ModelSlotTarget => ({
  mode: "byok_api",
  provider: "anthropic",
  modelId,
  credentialId,
});

describe("one line for each thing a Bot can work with", () => {
  test("a coding plan is ready, or says why not", () => {
    expect(planLine(codex("ready"), "MacBook Pro")).toEqual({
      tone: "done",
      text: "Coding plan · Ready",
      state: "ready",
    });
    expect(planLine(codex("not_found"), "MacBook Pro").text).toBe("Not found on MacBook Pro");
    expect(planLine(codex("sign_in_required"), "MacBook Pro").text).toBe("Sign in required");
  });

  test("a key is ready, or says why not", () => {
    expect(keyLine(key())).toEqual({
      tone: "done",
      text: "API key ••••4821 · Ready",
      state: "ok",
    });
    expect(keyLine(key({ keyLast4: "" })).text).toBe("Ready");
    expect(keyLine(key({ status: "invalid_key" }))).toEqual({
      tone: "danger",
      text: "Key rejected · ••••4821",
      state: "invalid_key",
    });
  });
});

describe("the model a key is used with", () => {
  test("is the one the Bot has now, else the usual one of the provider", () => {
    expect(credentialTarget(key(), [], onKey("claude-opus-4-8"))?.modelId).toBe("claude-opus-4-8");
    expect(credentialTarget(key(), [], onKey("claude-opus-4-8", "cred_9"))).toEqual({
      mode: "byok_api",
      provider: "anthropic",
      modelId: "claude-sonnet-4-6",
      credentialId: "cred_1",
    });
  });

  test("of an own endpoint comes from another Bot, and is not made up", () => {
    const other = { brain: { ...onKey("llama-4", "cred_2"), provider: "custom" } };
    expect(credentialTarget(endpoint, [other])?.modelId).toBe("llama-4");
    expect(credentialTarget(endpoint, [])).toBeUndefined();
    expect(keyName(endpoint, undefined)).toBe("llm.acme.dev");
  });
});

describe("Works with, as one value and at most one problem", () => {
  const overview = (
    brain: ModelSlotTarget | undefined,
    plan = codex("ready"),
    credential = key(),
  ) => ({
    botModel: brain && { botId: "bot_1", brain, routineCheap: brain, updatedAt: 1 },
    botModels: [],
    codingPlans: [plan],
    credentials: [credential],
  });
  const onCodex: ModelSlotTarget = {
    mode: "subscription_cli",
    provider: "openai",
    modelId: "default",
    cliKind: "codex",
  };

  test("names the plan or the model of the key", () => {
    expect(botModelChoice(overview(onCodex), "MacBook Pro")).toMatchObject({
      value: "Codex",
      problem: undefined,
    });
    expect(botModelChoice(overview(onKey("claude-sonnet-4-6")), "MacBook Pro")).toMatchObject({
      plan: undefined,
      value: "Claude Sonnet 4.6",
      problem: undefined,
    });
  });

  test("says why the chosen one cannot answer, and when nothing is chosen", () => {
    expect(botModelChoice(overview(onCodex, codex("not_found")), "MacBook Pro").problem).toBe(
      "Not found on MacBook Pro",
    );
    const rejected = overview(
      onKey("claude-sonnet-4-6"),
      codex("ready"),
      key({ status: "invalid_key" }),
    );
    expect(botModelChoice(rejected, "MacBook Pro").problem).toBe("Key rejected · ••••4821");
    expect(botModelChoice(overview(undefined), "MacBook Pro")).toEqual({
      plan: undefined,
      credential: undefined,
      value: "Choose…",
      problem: "Nothing chosen yet",
    });
  });
});
