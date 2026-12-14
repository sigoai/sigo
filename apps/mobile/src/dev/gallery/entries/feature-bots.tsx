// Feature Gallery entries for Mobile Bots & Settings model-access flows
// (`IOSAddProvider`, `IOSModels`, and `IOSBotChat` `sheet=settings`).
// Named `feature-*.tsx` so `gallery-coverage.test.ts` distinguishes feature surfaces from `ui/index.ts` primitives while `design:check` discovers them.
import {
  codingPlanTarget,
  type CodingPlanReadiness,
  type ModelAccessOverviewResponse,
  type ModelCredentialSummary,
  type ModelReadiness,
  type ProviderProbeErrorCode,
} from "@sigo/model-access/contract";
import {
  buildReplacementModelOptions,
  createInitialAddProviderState,
  type AddProviderFlowState,
} from "@sigo/model-access/headless";
import { StyleSheet, View } from "react-native";

import { AddProviderSheetSurface } from "../../../bots/add-provider/index.ts";
import { BotModelSectionSurface } from "../../../bots/bot-model-section.tsx";
import {
  ModelsScreenSurface,
  type ModelsComputerSectionView,
} from "../../../settings/models-screen.tsx";
import { FIXED_NOW, noop } from "../fixtures.ts";
import type { GalleryEntry } from "../gallery-types.ts";

function codingPlan(
  id: CodingPlanReadiness["codingPlan"],
  displayName: string,
  readiness: Omit<ModelReadiness, "checkedAt">,
): CodingPlanReadiness {
  return {
    codingPlan: id,
    displayName,
    readiness: { ...readiness, checkedAt: FIXED_NOW },
  };
}

const DEFAULT_PLANS: readonly CodingPlanReadiness[] = [
  codingPlan("claude-code", "Claude Code", {
    state: "sign_in_required",
    codingPlan: "claude-code",
    fix: { kind: "sign_in", codingPlan: "claude-code", command: "claude auth login" },
  }),
  codingPlan("codex", "Codex", {
    state: "ready",
    codingPlan: "codex",
    fix: null,
  }),
  codingPlan("antigravity", "Antigravity", {
    state: "not_found",
    codingPlan: "antigravity",
    fix: {
      kind: "install",
      codingPlan: "antigravity",
      guideUrl: "https://antigravity.google/download",
    },
  }),
];

const ANTHROPIC_OK_CREDENTIAL: ModelCredentialSummary = {
  id: "cred_anth_1",
  environmentId: "env_local",
  label: "Anthropic",
  provider: "anthropic",
  mode: "byok_api",
  modelId: "claude-sonnet-4-6",
  keyHint: "sk-a...4f2a",
  keyLast4: "4f2a",
  status: "ok",
  checkedAt: Date.UTC(2026, 11, 12),
  protocol: "anthropic-messages",
  verifiedAt: Date.UTC(2026, 11, 12),
  createdAt: Date.UTC(2026, 11, 12),
  updatedAt: Date.UTC(2026, 11, 12),
};

const ANTHROPIC_REJECTED_CREDENTIAL: ModelCredentialSummary = {
  ...ANTHROPIC_OK_CREDENTIAL,
  status: "invalid_key",
  verifiedAt: null,
};

const MANAGE_NOW = Date.UTC(2026, 11, 12) + 120_000;
const DISCONNECT_REPLACEMENTS = buildReplacementModelOptions({
  codingPlans: DEFAULT_PLANS,
  credentials: [ANTHROPIC_OK_CREDENTIAL],
  excludeCredentialId: ANTHROPIC_OK_CREDENTIAL.id,
});

function renderAddProviderState(
  state: AddProviderFlowState,
  credentials: readonly ModelCredentialSummary[] = [ANTHROPIC_OK_CREDENTIAL],
) {
  return (
    <View style={styles.sheetFrame} className="overflow-hidden bg-surface-grouped">
      <AddProviderSheetSurface
        showGrabber
        state={state}
        computerName="leendeMacBook-Pro"
        botName="Iris"
        codingPlans={DEFAULT_PLANS}
        credentials={credentials}
        usedByBotNames={["Iris", "Atlas"]}
        replacementOptions={DISCONNECT_REPLACEMENTS}
        now={MANAGE_NOW}
        onBack={noop}
        onClose={noop}
        onSelectRow={noop}
        onApiKeyChange={noop}
        onPasteClick={noop}
        onClearClick={noop}
        onSwitchProvider={noop}
        onOpenModelPicker={noop}
        onSelectModel={noop}
        onSubmit={noop}
        onChangeConnectedModel={noop}
        onDone={noop}
      />
    </View>
  );
}

function modelsSections(view: "connected" | "attention"): readonly ModelsComputerSectionView[] {
  const attention = view === "attention";
  return [
    {
      environmentId: "env_local",
      displayName: "This computer · leendeMacBook-Pro",
      online: true,
      bareMessage: "Nothing connected yet.",
      rows: [
        {
          id: "plan:codex",
          kind: "coding_plan",
          markId: "openai",
          name: "Codex",
          kindLabel: "Plan",
          statusLabel: "Ready · used by Juno",
          tone: "done",
          codingPlan: "codex",
        },
        {
          id: "plan:claude-code",
          kind: "coding_plan",
          markId: "anthropic",
          name: "Claude Code",
          kindLabel: "Plan",
          statusLabel: "Sign in required",
          tone: "attention",
          action: {
            kind: "sign_in",
            label: "Sign in",
            accessibilityLabel: "Sign in to Claude Code",
            primary: false,
          },
          codingPlan: "claude-code",
        },
        attention
          ? {
              id: "cred:anth",
              kind: "api_key",
              markId: "anthropic",
              name: "Anthropic",
              kindLabel: "Key",
              statusLabel: "Key rejected · ••••4f2a",
              tone: "danger",
              action: {
                kind: "replace_key",
                label: "Replace",
                accessibilityLabel: "Replace Anthropic key",
                primary: true,
              },
              credentialId: "cred_anth_1",
              providerId: "anthropic",
            }
          : {
              id: "cred:anth",
              kind: "api_key",
              markId: "anthropic",
              name: "Anthropic",
              kindLabel: "Key",
              statusLabel: "Working · ••••4f2a · Iris, Atlas",
              tone: "done",
              credentialId: "cred_anth_1",
              providerId: "anthropic",
            },
        attention
          ? {
              id: "cred:or",
              kind: "api_key",
              markId: "openrouter",
              name: "OpenRouter",
              kindLabel: "Key",
              statusLabel: "Out of credit · ••••91d0",
              tone: "attention",
              action: {
                kind: "add_credit",
                label: "Add credit",
                accessibilityLabel: "Add credit on OpenRouter",
                primary: false,
                url: "https://openrouter.ai/credits",
              },
              credentialId: "cred_or_1",
              providerId: "openrouter",
            }
          : {
              id: "cred:or",
              kind: "api_key",
              markId: "openrouter",
              name: "OpenRouter",
              kindLabel: "Key",
              statusLabel: "Working · $12.40 left · Nova",
              tone: "done",
              credentialId: "cred_or_1",
              providerId: "openrouter",
            },
      ],
    },
    {
      environmentId: "env_cloud",
      displayName: "Cloud computer",
      online: true,
      bareMessage: "Nothing connected yet. Bots here need their own key.",
      rows: [
        {
          id: "cred:ds",
          kind: "api_key",
          markId: "deepseek",
          name: "DeepSeek",
          kindLabel: "Key",
          statusLabel: "Working · ¥86.20 left · Scout",
          tone: "done",
          credentialId: "cred_ds_1",
          providerId: "deepseek",
        },
      ],
    },
    {
      environmentId: "env_offline",
      displayName: "ziyideMacBook-Pro · offline",
      online: false,
      bareMessage: "Offline. Its providers show when it reconnects.",
      rows: [],
    },
  ];
}

function renderModelsScreenState(view: "empty" | "connected" | "attention") {
  return (
    <View style={styles.screenFrame} className="overflow-hidden bg-surface-grouped">
      <ModelsScreenSurface
        showPreviewHeader
        isEmpty={view === "empty"}
        computers={view === "empty" ? [] : modelsSections(view)}
        onOpenAddProvider={noop}
        onQuickPick={noop}
        onSelectRow={noop}
        onRowAction={noop}
      />
    </View>
  );
}

function failedState(errorCode: ProviderProbeErrorCode): AddProviderFlowState {
  return createInitialAddProviderState({
    step: "failed",
    providerId: "anthropic",
    apiKey: "sk-ant-api03-Qm7x0000000000004f2a",
    selectedModelId: "claude-sonnet-4-6",
    errorCode,
  });
}

function renderBotModelState(overview: ModelAccessOverviewResponse) {
  return (
    <View className="bg-surface-grouped p-4">
      <BotModelSectionSurface
        overview={overview}
        computerLabel="the cloud computer"
        readiness={overview.readiness}
        now={FIXED_NOW}
        onSelectCodingPlan={noop}
        onSignInCodingPlan={noop}
        onSelectCredential={noop}
        onReplaceCredential={noop}
        onAddProvider={noop}
      />
    </View>
  );
}

function botOverview(
  model: "ready" | "keyReady" | "noModel" | "signIn" | "keyRejected",
): ModelAccessOverviewResponse {
  if (model === "noModel") {
    return {
      environmentId: "env_cloud",
      credentials: [],
      detectedClis: [],
      codingPlans: [
        codingPlan("claude-code", "Claude Code", {
          state: "sign_in_required",
          codingPlan: "claude-code",
          fix: { kind: "sign_in", codingPlan: "claude-code", command: "claude auth login" },
        }),
        codingPlan("codex", "Codex", {
          state: "not_found",
          codingPlan: "codex",
          fix: { kind: "install", codingPlan: "codex", guideUrl: "https://example.com/codex" },
        }),
        codingPlan("antigravity", "Antigravity", {
          state: "not_found",
          codingPlan: "antigravity",
          fix: {
            kind: "install",
            codingPlan: "antigravity",
            guideUrl: "https://antigravity.google/download",
          },
        }),
      ],
      readiness: {
        state: "no_model",
        fix: { kind: "open_model_settings" },
        checkedAt: FIXED_NOW,
      },
      quotaWindows: [],
    };
  }

  if (model === "signIn") {
    const codexSignIn = codingPlan("codex", "Codex", {
      state: "sign_in_required",
      codingPlan: "codex",
      fix: { kind: "sign_in", codingPlan: "codex", command: "codex login" },
    });
    const brain = {
      mode: "subscription_cli" as const,
      provider: "codex-app-server" as const,
      modelId: "codex-default",
      cliKind: "codex" as const,
    };
    return {
      environmentId: "env_cloud",
      credentials: [ANTHROPIC_OK_CREDENTIAL],
      detectedClis: [],
      codingPlans: [DEFAULT_PLANS[0]!, codexSignIn, DEFAULT_PLANS[2]!],
      botModel: {
        botId: "bot_iris",
        brain,
        routineCheap: brain,
        updatedAt: FIXED_NOW,
      },
      readiness: codexSignIn.readiness,
      quotaWindows: [],
    };
  }

  if (model === "keyReady") {
    const brain = {
      mode: "byok_api" as const,
      provider: "anthropic" as const,
      modelId: "claude-sonnet-4-6",
      credentialId: ANTHROPIC_OK_CREDENTIAL.id,
    };
    return {
      environmentId: "env_cloud",
      credentials: [ANTHROPIC_OK_CREDENTIAL],
      detectedClis: [],
      codingPlans: DEFAULT_PLANS,
      botModel: {
        botId: "bot_iris",
        brain,
        routineCheap: brain,
        updatedAt: FIXED_NOW,
      },
      readiness: {
        state: "ready",
        credentialId: ANTHROPIC_OK_CREDENTIAL.id,
        fix: null,
        checkedAt: FIXED_NOW,
      },
      quotaWindows: [],
    };
  }

  if (model === "keyRejected") {
    const brain = {
      mode: "byok_api" as const,
      provider: "anthropic" as const,
      modelId: "claude-sonnet-4-6",
      credentialId: ANTHROPIC_REJECTED_CREDENTIAL.id,
    };
    return {
      environmentId: "env_cloud",
      credentials: [ANTHROPIC_REJECTED_CREDENTIAL],
      detectedClis: [],
      codingPlans: DEFAULT_PLANS,
      botModel: {
        botId: "bot_iris",
        brain,
        routineCheap: brain,
        updatedAt: FIXED_NOW,
      },
      readiness: {
        state: "credential_rejected",
        credentialId: ANTHROPIC_REJECTED_CREDENTIAL.id,
        fix: { kind: "replace_key" },
        checkedAt: FIXED_NOW,
      },
      quotaWindows: [],
    };
  }

  const defaultBrain = {
    mode: "subscription_cli" as const,
    provider: "codex-app-server" as const,
    modelId: "codex-default",
    cliKind: "codex" as const,
  };
  return {
    environmentId: "env_cloud",
    credentials: [ANTHROPIC_OK_CREDENTIAL],
    detectedClis: [],
    codingPlans: DEFAULT_PLANS,
    botModel: {
      botId: "bot_iris",
      brain: defaultBrain,
      routineCheap: defaultBrain,
      updatedAt: FIXED_NOW,
    },
    readiness: {
      state: "ready",
      codingPlan: "codex",
      fix: null,
      checkedAt: FIXED_NOW,
    },
    quotaWindows: [],
  };
}

export const botFeatureEntries: readonly GalleryEntry[] = [
  {
    component: "AddProviderSheet",
    states: [
      {
        label: "step=list",
        render: () => renderAddProviderState(createInitialAddProviderState()),
      },
      {
        label: "step=connect",
        render: () =>
          renderAddProviderState(
            createInitialAddProviderState({
              step: "connect",
              providerId: "anthropic",
              selectedModelId: "claude-sonnet-4-6",
            }),
            [],
          ),
      },
      {
        label: "step=filled",
        render: () =>
          renderAddProviderState(
            createInitialAddProviderState({
              step: "connect",
              providerId: "anthropic",
              apiKey: "sk-ant-api03-Qm7x0000000000004f2a",
              selectedModelId: "claude-sonnet-4-6",
            }),
            [],
          ),
      },
      {
        label: "step=wrongProvider",
        render: () =>
          renderAddProviderState(
            createInitialAddProviderState({
              step: "connect",
              providerId: "anthropic",
              apiKey: "sk-or-v1-8f2c00000000000091d0",
              selectedModelId: "claude-sonnet-4-6",
              detectedOtherProvider: "openrouter",
            }),
            [],
          ),
      },
      {
        label: "step=verifying",
        render: () =>
          renderAddProviderState(
            createInitialAddProviderState({
              step: "verifying",
              providerId: "anthropic",
              apiKey: "sk-ant-api03-Qm7x0000000000004f2a",
              selectedModelId: "claude-sonnet-4-6",
            }),
            [],
          ),
      },
      {
        label: "step=failed, error=invalidKey",
        render: () => renderAddProviderState(failedState("invalid_key"), []),
      },
      {
        label: "step=failed, error=outOfCredit",
        render: () => renderAddProviderState(failedState("out_of_credit"), []),
      },
      {
        label: "step=failed, error=rateLimited",
        render: () => renderAddProviderState(failedState("rate_limited"), []),
      },
      {
        label: "step=failed, error=modelUnavailable",
        render: () => renderAddProviderState(failedState("model_unavailable"), []),
      },
      {
        label: "step=failed, error=toolUnsupported",
        render: () => renderAddProviderState(failedState("tool_unsupported"), []),
      },
      {
        label: "step=failed, error=network",
        render: () => renderAddProviderState(failedState("network_error"), []),
      },
      {
        label: "step=connected",
        render: () =>
          renderAddProviderState(
            createInitialAddProviderState({
              step: "done",
              providerId: "anthropic",
              selectedModelId: "claude-sonnet-4-6",
              credentialId: ANTHROPIC_OK_CREDENTIAL.id,
              connectedCredential: ANTHROPIC_OK_CREDENTIAL,
            }),
          ),
      },
      {
        label: "step=custom",
        render: () =>
          renderAddProviderState(
            createInitialAddProviderState({
              step: "connect-custom",
              customBaseUrl: "https://llm.internal.example.com/v1",
              customProtocol: "openai-completions",
              customApiKey: "sk-custom-internal-token",
              customDiscoveredModels: ["qwen2.5-coder:32b", "llama3.3:70b", "deepseek-r1:32b"],
              customDiscoveryStatus: "loaded",
              selectedModelId: "qwen2.5-coder:32b",
            }),
          ),
      },
      {
        label: "step=manage",
        render: () =>
          renderAddProviderState(
            createInitialAddProviderState({
              step: "manage",
              providerId: "anthropic",
              credentialId: ANTHROPIC_OK_CREDENTIAL.id,
            }),
          ),
      },
      {
        label: "step=replace",
        render: () =>
          renderAddProviderState(
            createInitialAddProviderState({
              step: "replace",
              mode: "replace",
              providerId: "anthropic",
              credentialId: ANTHROPIC_OK_CREDENTIAL.id,
              selectedModelId: "claude-sonnet-4-6",
            }),
          ),
      },
      {
        label: "step=disconnect",
        render: () =>
          renderAddProviderState(
            createInitialAddProviderState({
              step: "disconnect",
              providerId: "anthropic",
              credentialId: ANTHROPIC_OK_CREDENTIAL.id,
              replacementTarget: codingPlanTarget("codex"),
            }),
          ),
      },
    ],
  },
  {
    component: "ModelsScreen",
    states: [
      {
        label: "view=empty",
        render: () => renderModelsScreenState("empty"),
      },
      {
        label: "view=connected",
        render: () => renderModelsScreenState("connected"),
      },
      {
        label: "view=attention",
        render: () => renderModelsScreenState("attention"),
      },
    ],
  },
  {
    component: "BotModelSection",
    states: [
      {
        label: "sheet=settings, model=ready",
        render: () => renderBotModelState(botOverview("ready")),
      },
      {
        label: "sheet=settings, model=keyReady",
        render: () => renderBotModelState(botOverview("keyReady")),
      },
      {
        label: "sheet=settings, model=noModel",
        render: () => renderBotModelState(botOverview("noModel")),
      },
      {
        label: "sheet=settings, model=signIn",
        render: () => renderBotModelState(botOverview("signIn")),
      },
      {
        label: "sheet=settings, model=keyRejected",
        render: () => renderBotModelState(botOverview("keyRejected")),
      },
    ],
  },
];

const styles = StyleSheet.create({
  sheetFrame: {
    height: 782,
    borderTopLeftRadius: 38,
    borderTopRightRadius: 38,
  },
  screenFrame: {
    height: 844,
  },
});
