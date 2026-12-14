// Feature Gallery entry for `IOSBotChat` `sheet=settings` (`BotModelSection`).
import type { ModelAccessOverviewResponse } from "@sigo/model-access/contract";
import { View } from "react-native";

import { BotModelSectionSurface } from "../../../bots/bot-model-section.tsx";
import { FIXED_NOW, noop } from "../fixtures.ts";
import type { GalleryEntry } from "../gallery-types.ts";
import {
  ANTHROPIC_OK_CREDENTIAL,
  ANTHROPIC_REJECTED_CREDENTIAL,
  DEFAULT_PLANS,
  codingPlan,
} from "./feature-bots-fixtures.ts";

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

export const botModelSectionGalleryEntry: GalleryEntry = {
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
};
