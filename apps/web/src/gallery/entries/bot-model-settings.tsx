import {
  codingPlanTarget,
  type CodingPlanChoices,
  type CodingPlanReadiness,
  type ModelCredentialSummary,
  type ModelReadiness,
  type ModelSlotTarget,
} from "@sigo/model-access/contract";

import { BotModelSettingsSurface } from "../../features/bots/bot-model-settings.tsx";
import type { GalleryGroup } from "../entry.ts";
import { GALLERY_NOW } from "../fixtures.ts";
import { GalleryState } from "../gallery-frame.tsx";

// DeskBotChat panel=settings (ADR-0070, decision 0137, SIGO-804): Provider, Model and Thinking rows
// in all 7 model states (ready, keyReady, noModel, notFound, signIn, limitReached, keyRejected).

const noop = () => undefined;
const NOW = GALLERY_NOW.getTime();
const VERIFIED_DEC_12 = Date.UTC(2026, 11, 12, 12, 0);
const RESET_AT = Date.UTC(2026, 10, 20, 14, 30);

function plan(
  codingPlan: CodingPlanReadiness["codingPlan"],
  displayName: string,
  readiness: Omit<ModelReadiness, "checkedAt">,
): CodingPlanReadiness {
  return { codingPlan, displayName, readiness: { ...readiness, checkedAt: NOW } };
}

const CLAUDE_SIGN_IN = plan("claude-code", "Claude Code", {
  state: "sign_in_required",
  codingPlan: "claude-code",
  fix: { kind: "sign_in", codingPlan: "claude-code", command: "claude auth login" },
});
const CODEX_READY = plan("codex", "Codex", { state: "ready", codingPlan: "codex", fix: null });
const CODEX_NOT_FOUND = plan("codex", "Codex", {
  state: "not_found",
  codingPlan: "codex",
  fix: {
    kind: "install",
    codingPlan: "codex",
    command: "npm install -g @openai/codex",
    guideUrl: "https://developers.openai.com/codex/cli",
  },
});
const CODEX_SIGN_IN = plan("codex", "Codex", {
  state: "sign_in_required",
  codingPlan: "codex",
  fix: { kind: "sign_in", codingPlan: "codex", command: "codex login" },
});
const CODEX_LIMIT = plan("codex", "Codex", {
  state: "limit_reached",
  codingPlan: "codex",
  fix: { kind: "wait_for_reset", resetsAt: RESET_AT },
});
const AGY_NOT_FOUND = plan("antigravity", "Antigravity", {
  state: "not_found",
  codingPlan: "antigravity",
  fix: {
    kind: "install",
    codingPlan: "antigravity",
    guideUrl: "https://antigravity.google/download",
  },
});

const ANTHROPIC_OK: ModelCredentialSummary = {
  id: "cred_anth_gallery",
  environmentId: "env_cloud",
  provider: "anthropic",
  mode: "byok_api",
  keyLast4: "4f2a",
  status: "ok",
  checkedAt: VERIFIED_DEC_12,
  protocol: "anthropic-messages",
  createdAt: 1,
  updatedAt: 1,
};

const ANTHROPIC_REJECTED: ModelCredentialSummary = {
  ...ANTHROPIC_OK,
  status: "invalid_key",
  checkedAt: null,
};

const CODEX_CHOICES: readonly CodingPlanChoices[] = [
  {
    codingPlan: "codex",
    models: [{ value: "gpt-5.5-codex", name: "GPT-5.5 Codex", description: "Latest Codex model" }],
    efforts: [
      { value: "low", name: "Low", description: "Fast answers for simple work" },
      { value: "medium", name: "Medium", description: "Balanced speed and care" },
      { value: "high", name: "High", description: "Deeper reasoning for hard problems" },
    ],
  },
];

const CODEX_MEDIUM: ModelSlotTarget = { ...codingPlanTarget("codex"), effort: "medium" };

const ANTHROPIC_TARGET: ModelSlotTarget = {
  mode: "byok_api",
  provider: "anthropic",
  modelId: "claude-sonnet-4-6",
  credentialId: ANTHROPIC_OK.id,
};

function PanelDemo({
  codingPlans,
  credentials,
  brain,
  readiness,
}: {
  readonly codingPlans: readonly CodingPlanReadiness[];
  readonly credentials: readonly ModelCredentialSummary[];
  readonly brain?: ModelSlotTarget | undefined;
  readonly readiness: ModelReadiness;
}) {
  return (
    <div className="w-85 rounded-panel bg-surface-card p-4 ring-1 ring-line-hair">
      <BotModelSettingsSurface
        computerLabel="the cloud computer"
        codingPlans={codingPlans}
        codingPlanChoices={CODEX_CHOICES}
        credentials={credentials}
        brain={brain}
        readiness={readiness}
        onSelectCodingPlan={noop}
        onSignInCodingPlan={noop}
        onSelectCredential={noop}
        onChangeBrain={noop}
        onReplaceCredential={noop}
        onOpenAddProvider={noop}
      />
    </div>
  );
}

function BotModelSettingsGallery() {
  return (
    <div className="flex flex-col gap-6">
      <GalleryState title="Coding plan ready" code="panel=settings model=ready">
        <PanelDemo
          codingPlans={[CLAUDE_SIGN_IN, CODEX_READY, AGY_NOT_FOUND]}
          credentials={[ANTHROPIC_OK]}
          brain={CODEX_MEDIUM}
          readiness={CODEX_READY.readiness}
        />
      </GalleryState>

      <GalleryState title="API key ready" code="panel=settings model=keyReady">
        <PanelDemo
          codingPlans={[CLAUDE_SIGN_IN, CODEX_READY, AGY_NOT_FOUND]}
          credentials={[ANTHROPIC_OK]}
          brain={ANTHROPIC_TARGET}
          readiness={{ state: "ready", credentialId: ANTHROPIC_OK.id, fix: null, checkedAt: NOW }}
        />
      </GalleryState>

      <GalleryState title="No model ready" code="panel=settings model=noModel">
        <PanelDemo
          codingPlans={[CLAUDE_SIGN_IN, CODEX_NOT_FOUND, AGY_NOT_FOUND]}
          credentials={[]}
          readiness={{
            state: "no_model",
            fix: { kind: "open_model_settings" },
            checkedAt: NOW,
          }}
        />
      </GalleryState>

      <GalleryState title="Selected coding plan not found" code="panel=settings model=notFound">
        <PanelDemo
          codingPlans={[CLAUDE_SIGN_IN, CODEX_NOT_FOUND, AGY_NOT_FOUND]}
          credentials={[ANTHROPIC_OK]}
          brain={CODEX_MEDIUM}
          readiness={CODEX_NOT_FOUND.readiness}
        />
      </GalleryState>

      <GalleryState title="Selected coding plan needs sign-in" code="panel=settings model=signIn">
        <PanelDemo
          codingPlans={[CLAUDE_SIGN_IN, CODEX_SIGN_IN, AGY_NOT_FOUND]}
          credentials={[ANTHROPIC_OK]}
          brain={CODEX_MEDIUM}
          readiness={CODEX_SIGN_IN.readiness}
        />
      </GalleryState>

      <GalleryState
        title="Selected coding plan limit reached"
        code="panel=settings model=limitReached"
      >
        <PanelDemo
          codingPlans={[CLAUDE_SIGN_IN, CODEX_LIMIT, AGY_NOT_FOUND]}
          credentials={[ANTHROPIC_OK]}
          brain={CODEX_MEDIUM}
          readiness={CODEX_LIMIT.readiness}
        />
      </GalleryState>

      <GalleryState title="Selected API key rejected" code="panel=settings model=keyRejected">
        <PanelDemo
          codingPlans={[CLAUDE_SIGN_IN, CODEX_READY, AGY_NOT_FOUND]}
          credentials={[ANTHROPIC_REJECTED]}
          brain={ANTHROPIC_TARGET}
          readiness={{
            state: "credential_rejected",
            credentialId: ANTHROPIC_REJECTED.id,
            fix: { kind: "replace_key", credentialId: ANTHROPIC_REJECTED.id },
            checkedAt: NOW,
          }}
        />
      </GalleryState>
    </div>
  );
}

export const botModelSettingsEntries = {
  "bot-model-settings": { covers: [], render: BotModelSettingsGallery },
} satisfies GalleryGroup;
