// Feature Gallery entry for `IOSBotChat` `state=model|modelProblem` (`BotModelSection`).
import type { ModelAccessOverviewResponse } from "@sigo/model-access/contract";
import { View } from "react-native";

import { BotModelSectionSurface } from "../../../bots/bot-model-section.tsx";
import { FIXED_NOW, noop } from "../fixtures.ts";
import type { GalleryEntry } from "../gallery-types.ts";
import {
  ANTHROPIC_OK_CREDENTIAL,
  ANTHROPIC_REJECTED_CREDENTIAL,
  CODEX_CHOICES,
  DEFAULT_PLANS,
  codingPlan,
} from "./feature-bots-fixtures.ts";

function renderBotModelState(overview: ModelAccessOverviewResponse, saving?: "model") {
  return (
    <View className="bg-surface-modal p-4">
      <BotModelSectionSurface
        overview={overview}
        computerLabel="the cloud computer"
        readiness={overview.readiness}
        saving={saving}
        onChange={noop}
        onSignInCodingPlan={noop}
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
      modelId: "default",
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
      codingPlanChoices: [CODEX_CHOICES],
      botModel: {
        botId: "bot_iris",
        brain,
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
      codingPlanChoices: [CODEX_CHOICES],
      botModel: {
        botId: "bot_iris",
        brain,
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
    modelId: "default",
    cliKind: "codex" as const,
  };
  return {
    environmentId: "env_cloud",
    credentials: [ANTHROPIC_OK_CREDENTIAL],
    detectedClis: [],
    codingPlans: DEFAULT_PLANS,
    codingPlanChoices: [CODEX_CHOICES],
    botModel: {
      botId: "bot_iris",
      brain: defaultBrain,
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

export const botModelSectionGalleryEntry: GalleryEntry = {
  component: "BotModelSection",
  states: [
    {
      label: "page=model, model=ready",
      render: () => renderBotModelState(botOverview("ready")),
    },
    {
      label: "page=model, model=saving",
      render: () => renderBotModelState(botOverview("ready"), "model"),
    },
    {
      label: "page=model, model=keyReady",
      render: () => renderBotModelState(botOverview("keyReady")),
    },
    {
      label: "page=model, model=noModel",
      render: () => renderBotModelState(botOverview("noModel")),
    },
    {
      label: "page=model, model=signIn",
      render: () => renderBotModelState(botOverview("signIn")),
    },
    {
      label: "page=model, model=keyRejected",
      render: () => renderBotModelState(botOverview("keyRejected")),
    },
  ],
};
