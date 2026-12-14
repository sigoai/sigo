import { describe, expect, test } from "vitest";

import type {
  CliSubscriptionKind,
  DetectedCliAgent,
  HostRuntimeStatus,
  ModelCredentialSummary,
  ModelSlotConfig,
  ModelSlotTarget,
  QuotaWindowState,
} from "../contract.ts";
import {
  botModelReadiness,
  codingPlanReadiness,
  type ModelReadinessInput,
} from "./model-readiness.ts";

const BINARIES: Readonly<Record<CliSubscriptionKind, string>> = {
  "claude-code": "claude",
  codex: "codex",
  antigravity: "agy",
};
const ADAPTERS = {
  "claude-code": "claude-agent-sdk",
  codex: "codex-app-server",
  antigravity: "antigravity-acp",
} as const;

function agent(id: CliSubscriptionKind, status: HostRuntimeStatus): DetectedCliAgent {
  return {
    id,
    binary: BINARIES[id],
    displayName: id,
    detected: status !== "not_found",
    status,
    brainAdapterKind: ADAPTERS[id],
    codingRunCommand: BINARIES[id],
    updatedAt: 5_000,
  };
}

function codingPlan(cliKind: CliSubscriptionKind): ModelSlotTarget {
  return { mode: "subscription_cli", provider: ADAPTERS[cliKind], modelId: "m", cliKind };
}

function selected(brain: ModelSlotTarget): ModelSlotConfig {
  return { botId: "bot-1", brain, routineCheap: brain, updatedAt: 1 };
}

const anthropicKey: ModelCredentialSummary = {
  id: "cred-1",
  environmentId: "env-1",
  label: "Work key",
  provider: "anthropic",
  mode: "byok_api",
  modelId: "claude-sonnet-4-5",
  keyHint: "sk-a...1234",
  keyLast4: "1234",
  status: "ok",
  checkedAt: 10,
  verifiedAt: 10,
  createdAt: 1,
  updatedAt: 1,
};

function exhausted(subscriptionKey: string, resetsAt: number | null): QuotaWindowState {
  return {
    subscriptionKey,
    environmentId: "env-1",
    status: "exhausted",
    exhaustedAt: 1,
    resetsAt,
    probeCount: 0,
    reason: "5-hour usage limit reached",
    affectedBotIds: [],
    queuedCount: 0,
    updatedAt: 1,
  };
}

function input(overrides: Partial<ModelReadinessInput>): ModelReadinessInput {
  return {
    selection: undefined,
    discovery: [
      agent("claude-code", "ready"),
      agent("codex", "ready"),
      agent("antigravity", "ready"),
    ],
    credentials: [],
    quotaWindows: [],
    ...overrides,
  };
}

describe("Model readiness of a Bot model (ADR-0057, decision 0122)", () => {
  test("a Bot without a selection has No model and is sent to model settings", () => {
    expect(botModelReadiness(input({}))).toEqual({
      state: "no_model",
      fix: { kind: "open_model_settings" },
      checkedAt: 5_000,
    });
  });

  test("a coding plan that is installed and signed in is Ready", () => {
    expect(botModelReadiness(input({ selection: selected(codingPlan("codex")) }))).toEqual({
      state: "ready",
      codingPlan: "codex",
      fix: null,
      checkedAt: 5_000,
    });
  });

  test("a coding plan whose agent is not found offers the install command and guide", () => {
    const readiness = botModelReadiness(
      input({ selection: selected(codingPlan("codex")), discovery: [agent("codex", "not_found")] }),
    );
    expect(readiness).toMatchObject({
      state: "not_found",
      codingPlan: "codex",
      fix: {
        kind: "install",
        codingPlan: "codex",
        command: "npm install -g @openai/codex",
        guideUrl: "https://developers.openai.com/codex/cli",
      },
    });
  });

  test("a coding plan whose agent is signed out offers the agent's own login command", () => {
    const readiness = botModelReadiness(
      input({
        selection: selected(codingPlan("claude-code")),
        discovery: [agent("claude-code", "sign_in_required")],
      }),
    );
    expect(readiness).toMatchObject({
      state: "sign_in_required",
      fix: { kind: "sign_in", codingPlan: "claude-code", command: "claude auth login" },
    });
  });

  test("a coding plan whose Agent limit is used up is Limit reached with its reset time", () => {
    const readiness = botModelReadiness(
      input({
        selection: selected(codingPlan("codex")),
        quotaWindows: [exhausted("cli:codex", 1_800_000)],
      }),
    );
    expect(readiness).toMatchObject({
      state: "limit_reached",
      codingPlan: "codex",
      fix: { kind: "wait_for_reset", resetsAt: 1_800_000 },
    });
  });

  test("a used-up limit on another coding plan leaves this one Ready", () => {
    const readiness = botModelReadiness(
      input({
        selection: selected(codingPlan("codex")),
        quotaWindows: [exhausted("cli:claude-code", 1_800_000)],
      }),
    );
    expect(readiness.state).toBe("ready");
  });

  test("an API key the provider rejected asks to replace that key", () => {
    const target: ModelSlotTarget = {
      mode: "byok_api",
      provider: "anthropic",
      modelId: "claude-sonnet-4-5",
      credentialId: "cred-1",
    };
    const readiness = botModelReadiness(
      input({ selection: selected(target), credentials: [{ ...anthropicKey, verifiedAt: null }] }),
    );
    expect(readiness).toEqual({
      state: "credential_rejected",
      credentialId: "cred-1",
      fix: { kind: "replace_key", credentialId: "cred-1" },
      checkedAt: 5_000,
    });
  });

  test("an API key marked out_of_credit uses limit_reached with an add_credit fix and provider billing URL", () => {
    const target: ModelSlotTarget = {
      mode: "byok_api",
      provider: "anthropic",
      modelId: "claude-sonnet-4-6",
      credentialId: "cred-1",
    };
    const readiness = botModelReadiness(
      input({
        selection: selected(target),
        credentials: [{ ...anthropicKey, status: "out_of_credit" }],
      }),
    );
    expect(readiness).toEqual({
      state: "limit_reached",
      credentialId: "cred-1",
      fix: {
        kind: "add_credit",
        credentialId: "cred-1",
        providerName: "Anthropic",
        billingUrl: "https://console.anthropic.com/settings/billing",
      },
      checkedAt: 5_000,
    });
  });

  test("a custom endpoint marked out_of_credit omits billingUrl in its add_credit fix", () => {
    const customCred: ModelCredentialSummary = {
      ...anthropicKey,
      id: "cred-custom",
      provider: "custom",
      mode: "custom_https",
      baseUrl: "https://llm.internal.example/v1",
      status: "out_of_credit",
    };
    const target: ModelSlotTarget = {
      mode: "custom_https",
      provider: "custom",
      modelId: "llama-3",
      credentialId: "cred-custom",
    };
    const readiness = botModelReadiness(
      input({ selection: selected(target), credentials: [customCred] }),
    );
    expect(readiness).toEqual({
      state: "limit_reached",
      credentialId: "cred-custom",
      fix: {
        kind: "add_credit",
        credentialId: "cred-custom",
        providerName: "Custom endpoint",
      },
      checkedAt: 5_000,
    });
  });

  test("a deleted API key is a rejected credential too, and a saved one is Ready", () => {
    const target: ModelSlotTarget = {
      mode: "byok_api",
      provider: "anthropic",
      modelId: "claude-sonnet-4-5",
      credentialId: "cred-1",
    };
    expect(botModelReadiness(input({ selection: selected(target) })).state).toBe(
      "credential_rejected",
    );
    expect(
      botModelReadiness(input({ selection: selected(target), credentials: [anthropicKey] })),
    ).toMatchObject({ state: "ready", credentialId: "cred-1", fix: null });
  });

  test("before discovery has run, checkedAt is null and coding plans are not found", () => {
    const readiness = botModelReadiness(
      input({ selection: selected(codingPlan("codex")), discovery: [] }),
    );
    expect(readiness).toMatchObject({ state: "not_found", checkedAt: null });
  });
});

describe("Readiness of each coding plan for Bot settings", () => {
  test("lists Claude Code, Codex, and Antigravity in order with their own readiness", () => {
    const plans = codingPlanReadiness(
      input({
        discovery: [
          agent("claude-code", "sign_in_required"),
          agent("codex", "ready"),
          agent("antigravity", "not_found"),
        ],
        quotaWindows: [exhausted("cli:codex", 2_000_000)],
      }),
    );
    expect(plans.map((plan) => [plan.displayName, plan.readiness.state])).toEqual([
      ["Claude Code", "sign_in_required"],
      ["Codex", "limit_reached"],
      ["Antigravity", "not_found"],
    ]);
    expect(plans[2]?.readiness.fix).toEqual({
      kind: "install",
      codingPlan: "antigravity",
      guideUrl: "https://antigravity.google/download",
    });
  });
});
