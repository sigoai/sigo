// Feature Gallery entry for `IOSBotNew` (`NewBotForm`).
import { resolveNewBotRuntimeChoice } from "@sigo/cloud-environments/headless";
import { codingPlanTarget, type ModelSlotTarget } from "@sigo/model-access/contract";
import type { ModelOverview } from "@sigo/model-access/headless";
import { View } from "react-native";

import { NewBotForm } from "../../../bots/new-bot-form.tsx";
import { noop } from "../fixtures.ts";
import type { GalleryEntry } from "../gallery-types.ts";
import { ANTHROPIC_OK_CREDENTIAL, CODEX_CHOICES, DEFAULT_PLANS } from "./feature-bots-fixtures.ts";

const COMPUTERS = [
  { id: "macbook", name: "MacBook Pro", online: true },
  { id: "mini", name: "Mac mini", online: true },
];
const OVERVIEW: ModelOverview = {
  codingPlans: DEFAULT_PLANS,
  codingPlanChoices: [CODEX_CHOICES],
  credentials: [ANTHROPIC_OK_CREDENTIAL],
  botModels: [],
};
const CODEX = codingPlanTarget("codex");
const KEY: ModelSlotTarget = {
  mode: "byok_api",
  provider: "anthropic",
  modelId: "claude-sonnet-4-6",
  credentialId: ANTHROPIC_OK_CREDENTIAL.id,
};

function form(
  brain: ModelSlotTarget | undefined = CODEX,
  {
    cloud = false,
    failed = false,
    overview = OVERVIEW,
  }: { cloud?: boolean; failed?: boolean; overview?: ModelOverview | null } = {},
) {
  return (
    <View className="bg-surface-modal">
      <NewBotForm
        draft={{
          name: "Nova",
          avatar: { seed: 5, tone: 5 },
          onNameChange: noop,
          onSwapAvatar: noop,
        }}
        place={{
          runtime: cloud ? "cloud" : "local",
          computers: COMPUTERS,
          computer: COMPUTERS[0],
          choice: resolveNewBotRuntimeChoice({
            hasOnlineLocal: true,
            cloudUsage: {
              accountId: "acct_1",
              day: "2026-12-12",
              plan: "pro",
              limitSeconds: 18_000,
              usedSeconds: 2_880,
              remainingSeconds: 15_120,
              usageRatio: 0.16,
              warning80: false,
              exhausted: false,
              resetsAt: "2026-12-13T00:00:00.000Z",
              environments: [],
            },
          }),
          onComputer: noop,
          onCloud: noop,
        }}
        models={
          cloud
            ? undefined
            : { overview: overview ?? undefined, failed, onRetry: noop, brain, onChange: noop }
        }
        submit={{ enabled: true, pending: false, error: undefined, onSubmit: noop }}
        onClose={noop}
      />
    </View>
  );
}

export const newBotGalleryEntry: GalleryEntry = {
  component: "NewBotForm",
  states: [
    { label: "state=ready", render: () => form() },
    { label: "state=looking", render: () => form(CODEX, { overview: null }) },
    { label: "state=unread", render: () => form(CODEX, { overview: null, failed: true }) },
    {
      label: "state=chosen",
      render: () => form({ ...CODEX, modelId: "gpt-6.2-sol", effort: "high" }),
    },
    { label: "state=key", render: () => form(KEY) },
    { label: "state=cloud", render: () => form(CODEX, { cloud: true }) },
    {
      label: "state=noModel",
      render: () =>
        form(undefined, {
          overview: { codingPlans: [], codingPlanChoices: [], credentials: [], botModels: [] },
        }),
    },
  ],
};
