// Feature Gallery entry for `IOSModels`: a page of Settings, without the frame around it.
import { View } from "react-native";

import {
  ModelsScreenSurface,
  type ModelsProviderRowView,
  type ModelsView,
} from "../../../settings/models-screen-surface.tsx";
import { noop } from "../fixtures.ts";
import type { GalleryEntry } from "../gallery-types.ts";

const CODEX: ModelsProviderRowView = {
  id: "plan:codex",
  kind: "coding_plan",
  name: "Codex",
  line: "Used by Juno",
  broken: false,
  opens: false,
  codingPlan: "codex",
};
const CLAUDE: ModelsProviderRowView = {
  id: "plan:claude-code",
  kind: "coding_plan",
  name: "Claude Code",
  line: "Sign in to use your Claude plan",
  broken: false,
  opens: true,
  codingPlan: "claude-code",
};
const ANTHROPIC: ModelsProviderRowView = {
  id: "cred:anthropic",
  kind: "api_key",
  name: "Anthropic",
  line: "Used by Iris, Atlas",
  broken: false,
  opens: true,
  credentialId: "cred_anthropic",
  providerId: "anthropic",
};
const OPENROUTER: ModelsProviderRowView = {
  id: "cred:openrouter",
  kind: "api_key",
  name: "OpenRouter",
  line: "Used by Nova",
  broken: false,
  opens: true,
  credentialId: "cred_openrouter",
  providerId: "openrouter",
};
const DEEPSEEK: ModelsProviderRowView = {
  id: "cred:deepseek",
  kind: "api_key",
  name: "DeepSeek",
  line: "Used by Scout",
  broken: false,
  opens: true,
  credentialId: "cred_deepseek",
  providerId: "deepseek",
};

function list(rows: readonly ModelsProviderRowView[]): ModelsView {
  const computer = { online: true, bare: "Nothing yet" };
  return {
    kind: "list",
    computers: [
      { ...computer, environmentId: "macbook", name: "MacBook Pro", rows },
      { ...computer, environmentId: "cloud", name: "Cloud computer", rows: [DEEPSEEK] },
      {
        environmentId: "mini",
        name: "Mac mini",
        online: false,
        rows: [],
        bare: "Offline",
      },
    ],
  };
}

/** Also the `Models` page of the Settings entry. */
export const MODELS_VIEWS = {
  empty: { kind: "empty" },
  connected: list([CODEX, CLAUDE, ANTHROPIC, OPENROUTER]),
  attention: list([
    {
      ...ANTHROPIC,
      line: "Key rejected. Iris and Atlas can't answer.",
      broken: true,
      fix: { kind: "replace_key" },
    },
    {
      ...OPENROUTER,
      line: "No credit left. Nova can't answer.",
      broken: true,
      fix: { kind: "add_credit", url: "https://openrouter.ai/credits" },
    },
    CODEX,
    CLAUDE,
  ]),
  loading: { kind: "loading" },
  slow: { kind: "slow", computerName: "MacBook Pro" },
  error: { kind: "error" },
} as const satisfies Readonly<Record<string, ModelsView>>;

export function ModelsPageDemo({ view }: { readonly view: ModelsView }) {
  return (
    <ModelsScreenSurface
      view={view}
      onRetry={noop}
      onAddProvider={noop}
      onSelectRow={noop}
      onFix={noop}
    />
  );
}

export const modelsScreenGalleryEntry: GalleryEntry = {
  component: "ModelsScreen",
  states: Object.entries(MODELS_VIEWS).map(([name, view]) => ({
    label: `view=${name}`,
    render: () => (
      <View className="bg-surface-modal pb-4">
        <ModelsPageDemo view={view} />
      </View>
    ),
  })),
};
