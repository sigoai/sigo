import { describe, expect, test } from "vitest";

import type {
  CliSubscriptionKind,
  DetectedCliAgent,
  HostRuntimeStatus,
  ModelCredentialSummary,
  ModelSlotConfig,
  ModelSlotTarget,
} from "../contract.ts";
import { resolveBotModel, type BotModelResolutionInput } from "./bot-model-resolution.ts";
import { ModelAccessError } from "./model-access-error.ts";

const CLI_BINARIES: Readonly<Record<CliSubscriptionKind, string>> = {
  "claude-code": "claude",
  codex: "codex",
  antigravity: "agy",
};

const CLI_ADAPTERS = {
  "claude-code": "claude-agent-sdk",
  codex: "codex-app-server",
  antigravity: "antigravity-acp",
} as const;

function discovered(id: CliSubscriptionKind, status: HostRuntimeStatus): DetectedCliAgent {
  return {
    id,
    binary: CLI_BINARIES[id],
    displayName: id,
    detected: status !== "not_found",
    status,
    ...(status !== "not_found" && { executablePath: `/opt/agents/bin/${CLI_BINARIES[id]}` }),
    brainAdapterKind: CLI_ADAPTERS[id],
    codingRunCommand: CLI_BINARIES[id],
    updatedAt: 1,
  };
}

function credential(
  id: string,
  mode: "byok_api" | "custom_https",
  provider: "anthropic" | "openai" | "custom",
  overrides: Partial<ModelCredentialSummary> = {},
): ModelCredentialSummary {
  return {
    id,
    environmentId: "env-1",
    provider,
    mode,
    keyLast4: "1234",
    status: "ok",
    checkedAt: 1,
    createdAt: 1,
    updatedAt: 1,
    ...overrides,
  };
}

function selectionOf(
  brain: ModelSlotTarget,
  routineCheap: ModelSlotTarget = brain,
): ModelSlotConfig {
  return { botId: "bot-1", brain, routineCheap, updatedAt: 1 };
}

const ALL_CLI_PROVIDERS = new Set(["claude-agent-sdk", "codex-app-server", "antigravity-acp"]);

function input(overrides: Partial<BotModelResolutionInput>): BotModelResolutionInput {
  return {
    selection: undefined,
    slot: "brain",
    discovery: [],
    credentials: [],
    exhaustedSubscriptions: new Set(),
    registeredProviders: ALL_CLI_PROVIDERS,
    ...overrides,
  };
}

function expectError(result: ReturnType<typeof resolveBotModel>) {
  if (result.ok) throw new Error(`Expected an error, got model ${JSON.stringify(result.model)}`);
  expect(result.error).toBeInstanceOf(ModelAccessError);
  return result.error.error;
}

describe("resolveBotModel", () => {
  test("no Bot model selected yields a typed no_model error", () => {
    expect(expectError(resolveBotModel(input({})))).toMatchObject({
      kind: "no_model",
      code: "no_model",
    });
  });

  describe.each(["claude-code", "codex", "antigravity"] as const)("coding plan %s", (cliKind) => {
    const target: ModelSlotTarget = {
      mode: "subscription_cli",
      provider: CLI_ADAPTERS[cliKind],
      modelId: "plan-model",
      cliKind,
    };

    test("discovered and registered resolves to the coding plan adapter", () => {
      const result = resolveBotModel(
        input({ selection: selectionOf(target), discovery: [discovered(cliKind, "ready")] }),
      );
      expect(result).toEqual({
        ok: true,
        model: { provider: CLI_ADAPTERS[cliKind], modelId: "plan-model" },
      });
    });

    test("passes the thinking level, and an old placeholder model ID runs Default", () => {
      const legacy = { claude: "claude-sonnet-4-5", codex: "gpt-5-codex", agy: "antigravity-pro" };
      for (const modelId of Object.values(legacy)) {
        const result = resolveBotModel(
          input({
            selection: selectionOf({ ...target, modelId, effort: "high" }),
            discovery: [discovered(cliKind, "ready")],
          }),
        );
        expect(result).toEqual({
          ok: true,
          model: { provider: CLI_ADAPTERS[cliKind], modelId: "default", effort: "high" },
        });
      }
    });

    test.each([
      ["not detected", [discovered(cliKind, "not_found")]],
      ["absent from discovery", []],
    ])("%s yields cli_unavailable", (_label, discovery) => {
      expect(
        expectError(resolveBotModel(input({ selection: selectionOf(target), discovery }))),
      ).toMatchObject({ kind: "cli_unavailable", billingMode: "subscription_cli" });
    });

    test("installed but signed out yields sign_in_required", () => {
      const result = resolveBotModel(
        input({
          selection: selectionOf(target),
          discovery: [discovered(cliKind, "sign_in_required")],
        }),
      );
      expect(expectError(result)).toMatchObject({
        kind: "sign_in_required",
        code: "sign_in_required",
        billingMode: "subscription_cli",
      });
    });

    test("quota exhausted yields quota_exhausted even when an API key exists", () => {
      const result = resolveBotModel(
        input({
          selection: selectionOf(target),
          discovery: [discovered(cliKind, "ready")],
          credentials: [credential("cred-1", "byok_api", "anthropic")],
          exhaustedSubscriptions: new Set([`cli:${cliKind}`]),
        }),
      );
      expect(expectError(result)).toMatchObject({
        kind: "quota_exhausted",
        billingMode: "subscription_cli",
      });
    });

    test("adapter missing from the provider registry yields cli_unavailable", () => {
      const result = resolveBotModel(
        input({
          selection: selectionOf(target),
          discovery: [discovered(cliKind, "ready")],
          registeredProviders: new Set(),
        }),
      );
      expect(expectError(result)).toMatchObject({
        kind: "cli_unavailable",
        code: "cli_runner_unavailable",
      });
    });
  });

  describe.each([
    ["byok_api", "anthropic"],
    ["custom_https", "custom"],
  ] as const)("%s credential", (mode, provider) => {
    const target: ModelSlotTarget = {
      mode,
      provider,
      modelId: "slot-model",
      credentialId: "cred-1",
    };

    test("saved and registered resolves to the credential provider and slot model", () => {
      const result = resolveBotModel(
        input({
          selection: selectionOf(target),
          credentials: [credential("cred-1", mode, provider)],
          registeredProviders: new Set(["cred:cred-1"]),
        }),
      );
      expect(result).toEqual({
        ok: true,
        model: { provider: "cred:cred-1", modelId: "slot-model" },
      });
    });

    test("two Bots sharing one credential resolve to their own distinct slot models", () => {
      const shared = credential("cred-shared", mode, provider);
      const botA = resolveBotModel(
        input({
          selection: selectionOf({
            mode,
            provider,
            modelId: "model-alpha",
            credentialId: shared.id,
          }),
          credentials: [shared],
          registeredProviders: new Set([`cred:${shared.id}`]),
        }),
      );
      const botB = resolveBotModel(
        input({
          selection: selectionOf({
            mode,
            provider,
            modelId: "model-beta",
            credentialId: shared.id,
          }),
          credentials: [shared],
          registeredProviders: new Set([`cred:${shared.id}`]),
        }),
      );
      expect(botA).toEqual({
        ok: true,
        model: { provider: `cred:${shared.id}`, modelId: "model-alpha" },
      });
      expect(botB).toEqual({
        ok: true,
        model: { provider: `cred:${shared.id}`, modelId: "model-beta" },
      });
    });

    test("migrated unverified credential remains usable while invalid_key is rejected", () => {
      const migrated = credential("cred-migrated", mode, provider, {
        status: "unverified",
        checkedAt: 100,
      });
      expect(
        resolveBotModel(
          input({
            selection: selectionOf({
              mode,
              provider,
              modelId: "slot-model",
              credentialId: migrated.id,
            }),
            credentials: [migrated],
            registeredProviders: new Set([`cred:${migrated.id}`]),
          }),
        ),
      ).toEqual({
        ok: true,
        model: { provider: `cred:${migrated.id}`, modelId: "slot-model" },
      });

      const rejected = credential("cred-rejected", mode, provider, {
        status: "invalid_key",
        checkedAt: 100,
      });
      expect(
        expectError(
          resolveBotModel(
            input({
              selection: selectionOf({
                mode,
                provider,
                modelId: "slot-model",
                credentialId: rejected.id,
              }),
              credentials: [rejected],
              registeredProviders: new Set([`cred:${rejected.id}`]),
            }),
          ),
        ),
      ).toMatchObject({ kind: "auth_failed", code: "credential_rejected" });
    });

    test("missing credential yields credential_missing without falling back to a coding plan", () => {
      const result = resolveBotModel(
        input({
          selection: selectionOf(target),
          discovery: [discovered("codex", "ready")],
        }),
      );
      expect(expectError(result)).toMatchObject({ kind: "credential_missing", billingMode: mode });
    });

    test("saved but unregistered credential yields credential_provider_missing", () => {
      const result = resolveBotModel(
        input({
          selection: selectionOf(target),
          credentials: [credential("cred-1", mode, provider)],
        }),
      );
      expect(expectError(result)).toMatchObject({
        kind: "credential_missing",
        code: "credential_provider_missing",
      });
    });
  });

  test("routineCheap slot resolves the routine target, not the brain target", () => {
    const brain: ModelSlotTarget = {
      mode: "subscription_cli",
      provider: "claude-agent-sdk",
      modelId: "brain-model",
      cliKind: "claude-code",
    };
    const routine: ModelSlotTarget = {
      mode: "subscription_cli",
      provider: "codex-app-server",
      modelId: "routine-model",
      cliKind: "codex",
    };
    const result = resolveBotModel(
      input({
        selection: selectionOf(brain, routine),
        slot: "routineCheap",
        discovery: [discovered("claude-code", "not_found"), discovered("codex", "ready")],
      }),
    );
    expect(result).toEqual({
      ok: true,
      model: { provider: "codex-app-server", modelId: "routine-model" },
    });
  });
});
