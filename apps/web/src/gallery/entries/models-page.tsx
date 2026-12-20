import {
  ModelsSettingsPageView,
  type ModelsComputerSectionView,
} from "../../features/settings/models-settings-view.tsx";
import type { GalleryGroup } from "../entry.ts";
import { GalleryState } from "../gallery-frame.tsx";

// DeskModels (ADR-0070, decisions 0132, 0143 and 0165, SIGO-805): Settings > Models page states (`empty`, `connected`, `attention`, `loading`, `error`).

const noop = () => undefined;

function buildSampleComputers(attention: boolean): readonly ModelsComputerSectionView[] {
  return [
    {
      environmentId: "env_local",
      name: "leendeMacBook-Pro",
      tag: "This computer",
      isCloud: false,
      online: true,
      bareMessage: "Nothing connected yet. Coding plans show up here once their agent is installed",
      rows: [
        {
          id: "plan:codex",
          kind: "coding_plan",
          markId: "openai",
          name: "Codex",
          detail: "Coding plan",
          usedBy: "Used by Juno",
          codingPlan: "codex",
        },
        {
          id: "plan:claude-code",
          kind: "coding_plan",
          markId: "anthropic",
          name: "Claude Code",
          detail: "Coding plan",
          usedBy: "",
          problem: {
            tone: "attention",
            state: "Signed out",
            short: "Signed out",
            impact: "no Bot uses it yet",
            loud: false,
          },
          action: { kind: "sign_in", label: "Sign in" },
          codingPlan: "claude-code",
        },
        {
          id: "cred:anthropic",
          kind: "api_key",
          markId: "anthropic",
          name: "Anthropic",
          detail: "API key · ••••4f2a",
          usedBy: "Used by Iris, Atlas",
          ...(attention && {
            problem: {
              tone: "danger",
              state: "Key rejected 5 min ago",
              short: "Key rejected",
              impact: "Iris and Atlas can't answer",
              loud: true,
            },
            action: { kind: "replace_key", label: "Replace key" },
          }),
          credentialId: "cred_anth",
          providerId: "anthropic",
        },
        {
          id: "cred:openrouter",
          kind: "api_key",
          markId: "openrouter",
          name: "OpenRouter",
          detail: attention ? "API key · ••••91d0" : "API key · ••••91d0 · $12.40 left",
          usedBy: "Used by Nova",
          ...(attention && {
            problem: {
              tone: "attention",
              state: "Out of credit",
              short: "Out of credit",
              impact: "Nova can't answer",
              loud: true,
            },
            action: {
              kind: "add_credit",
              label: "Add credit",
              url: "https://openrouter.ai/settings/credits",
            },
          }),
          credentialId: "cred_or",
          providerId: "openrouter",
        },
      ],
    },
    {
      environmentId: "env_cloud",
      name: "Cloud computer",
      tag: "",
      isCloud: true,
      online: true,
      bareMessage: "Nothing connected yet. Bots on the cloud computer need a key added here",
      rows: [
        {
          id: "cred:deepseek",
          kind: "api_key",
          markId: "deepseek",
          name: "DeepSeek",
          detail: "API key · ••••7c31 · ¥86.20 left",
          usedBy: "Used by Scout",
          credentialId: "cred_ds",
          providerId: "deepseek",
        },
      ],
    },
    {
      environmentId: "env_offline",
      name: "ziyideMacBook-Pro",
      tag: "Offline",
      isCloud: false,
      online: false,
      bareMessage: "Its providers show up when it's back online",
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
            errorMessage="Couldn't load models for this computer"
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
