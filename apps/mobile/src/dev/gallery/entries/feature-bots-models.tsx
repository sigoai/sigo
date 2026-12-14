// Feature Gallery entry for `IOSModels` (`ModelsScreen`).
import { StyleSheet, View } from "react-native";

import {
  ModelsScreenSurface,
  type ModelsComputerSectionView,
} from "../../../settings/models-screen.tsx";
import { noop } from "../fixtures.ts";
import type { GalleryEntry } from "../gallery-types.ts";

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

export const modelsScreenGalleryEntry: GalleryEntry = {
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
};

const styles = StyleSheet.create({
  screenFrame: {
    height: 844,
  },
});
