import {
  ModelsSettingsPageView,
  type ModelsComputerSectionView,
} from "../../features/settings/models-settings-view.tsx";
import type { GalleryGroup } from "../entry.ts";
import { GalleryState } from "../gallery-frame.tsx";

// DeskModels (ADR-0070, decisions 0132 and 0143, SIGO-805): Settings > Models page states (`empty`, `connected`, `attention`, `loading`, `error`).

const noop = () => undefined;

function buildSampleComputers(attention: boolean): readonly ModelsComputerSectionView[] {
  return [
    {
      environmentId: "env_local",
      displayName: "This computer · leendeMacBook-Pro",
      online: true,
      bareMessage: "Nothing connected yet. Coding plans appear here once their agent is installed.",
      rows: [
        {
          id: "plan:codex",
          kind: "coding_plan",
          markId: "openai",
          name: "Codex",
          kindLabel: "Coding plan",
          statusLabel: "Ready · signed in as ChatGPT Plus",
          tone: "done",
          meta: "Used by Juno",
          codingPlan: "codex",
        },
        {
          id: "plan:claude-code",
          kind: "coding_plan",
          markId: "anthropic",
          name: "Claude Code",
          kindLabel: "Coding plan",
          statusLabel: "Sign in required",
          tone: "attention",
          meta: "",
          action: { kind: "sign_in", label: "Sign in" },
          codingPlan: "claude-code",
        },
        attention
          ? {
              id: "cred:anthropic",
              kind: "api_key",
              markId: "anthropic",
              name: "Anthropic",
              kindLabel: "API key",
              statusLabel: "Key rejected 5 min ago · ••••4f2a",
              tone: "danger",
              meta: "Used by Iris, Atlas",
              action: { kind: "replace_key", label: "Replace key" },
              credentialId: "cred_anth",
              providerId: "anthropic",
            }
          : {
              id: "cred:anthropic",
              kind: "api_key",
              markId: "anthropic",
              name: "Anthropic",
              kindLabel: "API key",
              statusLabel: "Working · ••••4f2a · checked 2 min ago",
              tone: "done",
              meta: "Used by Iris, Atlas",
              credentialId: "cred_anth",
              providerId: "anthropic",
            },
        attention
          ? {
              id: "cred:openrouter",
              kind: "api_key",
              markId: "openrouter",
              name: "OpenRouter",
              kindLabel: "API key",
              statusLabel: "Out of credit · ••••91d0",
              tone: "attention",
              meta: "Used by Nova",
              action: {
                kind: "add_credit",
                label: "Add credit",
                url: "https://openrouter.ai/settings/credits",
              },
              credentialId: "cred_or",
              providerId: "openrouter",
            }
          : {
              id: "cred:openrouter",
              kind: "api_key",
              markId: "openrouter",
              name: "OpenRouter",
              kindLabel: "API key",
              statusLabel: "Working · ••••91d0 · $12.40 left",
              tone: "done",
              meta: "Used by Nova",
              credentialId: "cred_or",
              providerId: "openrouter",
            },
      ],
    },
    {
      environmentId: "env_cloud",
      displayName: "Cloud computer",
      online: true,
      bareMessage: "Nothing connected yet. Bots on the cloud computer need their own key here.",
      rows: [
        {
          id: "cred:deepseek",
          kind: "api_key",
          markId: "deepseek",
          name: "DeepSeek",
          kindLabel: "API key",
          statusLabel: "Working · ••••7c31 · ¥86.20 left",
          tone: "done",
          meta: "Used by Scout",
          credentialId: "cred_ds",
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

function ModelsPageGallery() {
  return (
    <div className="flex flex-col gap-6">
      <GalleryState title="Models page: empty" code="view=empty">
        <div className="w-180 max-w-full rounded-panel bg-surface-card p-8 ring-1 ring-line-hair">
          <ModelsSettingsPageView
            isEmpty
            computers={[]}
            onOpenAddProvider={noop}
            onQuickPick={noop}
            onSelectRow={noop}
            onRowAction={noop}
          />
        </div>
      </GalleryState>

      <GalleryState title="Models page: connected" code="view=connected">
        <div className="w-180 max-w-full rounded-panel bg-surface-card p-8 ring-1 ring-line-hair">
          <ModelsSettingsPageView
            isEmpty={false}
            computers={buildSampleComputers(false)}
            onOpenAddProvider={noop}
            onQuickPick={noop}
            onSelectRow={noop}
            onRowAction={noop}
          />
        </div>
      </GalleryState>

      <GalleryState title="Models page: attention" code="view=attention">
        <div className="w-180 max-w-full rounded-panel bg-surface-card p-8 ring-1 ring-line-hair">
          <ModelsSettingsPageView
            isEmpty={false}
            computers={buildSampleComputers(true)}
            onOpenAddProvider={noop}
            onQuickPick={noop}
            onSelectRow={noop}
            onRowAction={noop}
          />
        </div>
      </GalleryState>

      <GalleryState title="Models page: loading" code="view=loading">
        <div className="w-180 max-w-full rounded-panel bg-surface-card p-8 ring-1 ring-line-hair">
          <ModelsSettingsPageView
            isEmpty={false}
            computers={[]}
            loading
            onOpenAddProvider={noop}
            onQuickPick={noop}
            onSelectRow={noop}
            onRowAction={noop}
          />
        </div>
      </GalleryState>

      <GalleryState title="Models page: error" code="view=error">
        <div className="w-180 max-w-full rounded-panel bg-surface-card p-8 ring-1 ring-line-hair">
          <ModelsSettingsPageView
            isEmpty={false}
            computers={[]}
            errorMessage="Couldn't load models for this computer."
            onRetry={noop}
            onOpenAddProvider={noop}
            onQuickPick={noop}
            onSelectRow={noop}
            onRowAction={noop}
          />
        </div>
      </GalleryState>
    </div>
  );
}

export const modelsPageEntries = {
  "models-page": { covers: [], render: ModelsPageGallery },
} satisfies GalleryGroup;
