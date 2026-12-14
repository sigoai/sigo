// Feature Gallery entries for Mobile Bots model-access flows (`IOSAddProvider` and `IOSBotChat` `sheet=settings`).
// Named `feature-*.tsx` so `gallery-coverage.test.ts` distinguishes feature surfaces from `ui/index.ts` primitives while `design:check` discovers them.
import type {
  CodingPlanReadiness,
  ModelAccessOverviewResponse,
  ModelCredentialSummary,
  ModelReadiness,
  ProviderProbeErrorCode,
} from "@sigo/model-access/contract";
import {
  createInitialAddProviderState,
  type AddProviderFlowState,
} from "@sigo/model-access/headless";
import { StyleSheet, View } from "react-native";

import { AddProviderSheetSurface } from "../../../bots/add-provider/index.ts";
import { BotModelSectionSurface } from "../../../bots/bot-model-section.tsx";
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
});
