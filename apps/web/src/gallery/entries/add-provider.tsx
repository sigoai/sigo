import {
  codingPlanTarget,
  type CodingPlanReadiness,
  type ModelCredentialSummary,
  type ModelReadiness,
  type ProviderProbeErrorCode,
} from "@sigo/model-access/contract";
import {
  createInitialAddProviderState,
  type AddProviderFlowState,
  type ReplacementModelOption,
} from "@sigo/model-access/headless";

import { AddProviderDialogSurface } from "../../features/bots/add-provider/index.ts";
import type { GalleryGroup } from "../entry.ts";
import { GalleryState } from "../gallery-frame.tsx";

// DeskAddProvider (ADR-0070, Decision 0132, SIGO-803 / SIGO-805 / SIGO-806): covers list, connect, filled,
// wrongProvider, verifying, failed (x6 normalized errors), connected, custom, manage, replace, and disconnect states.

const noop = () => undefined;

const SAMPLE_COMPUTER = "leendeMacBook-Pro";
const SAMPLE_BOT = "Iris";
const SAMPLE_FILLED_KEY = "•".repeat(38);
const SAMPLE_NOW = 1_750_000_120_000;
const SAMPLE_CHECKED_AT = SAMPLE_NOW - 2 * 60_000;
const SAMPLE_USED_BY_BOTS = ["Iris", "Atlas"] as const;
const SAMPLE_REPLACEMENT_OPTIONS: readonly ReplacementModelOption[] = [
  {
    key: "plan:codex",
    label: "Codex · coding plan",
    tone: "done",
    target: codingPlanTarget("codex"),
  },
];

function plan(
  codingPlan: CodingPlanReadiness["codingPlan"],
  displayName: string,
  readiness: Omit<ModelReadiness, "checkedAt">,
): CodingPlanReadiness {
  return { codingPlan, displayName, readiness: { ...readiness, checkedAt: 1 } };
}

const SAMPLE_PLANS: readonly CodingPlanReadiness[] = [
  plan("claude-code", "Claude Code", {
    state: "sign_in_required",
    codingPlan: "claude-code",
    fix: { kind: "sign_in", codingPlan: "claude-code", command: "claude auth login" },
  }),
  plan("codex", "Codex", { state: "ready", codingPlan: "codex", fix: null }),
  plan("antigravity", "Antigravity", {
    state: "not_found",
    codingPlan: "antigravity",
    fix: {
      kind: "install",
      codingPlan: "antigravity",
      guideUrl: "https://antigravity.google/download",
    },
  }),
];

const SAMPLE_CONNECTED_CREDENTIAL: ModelCredentialSummary = {
  id: "cred_anth_gallery",
  environmentId: "env_local",
  label: "Anthropic",
  provider: "anthropic",
  mode: "byok_api",
  modelId: "claude-sonnet-4-6",
  keyHint: "••••4f2a",
  keyLast4: "4f2a",
  status: "ok",
  checkedAt: SAMPLE_CHECKED_AT,
  protocol: "anthropic-messages",
  verifiedAt: SAMPLE_CHECKED_AT,
  createdAt: SAMPLE_CHECKED_AT,
  updatedAt: SAMPLE_CHECKED_AT,
};

const EMPTY_CREDENTIALS: readonly ModelCredentialSummary[] = [];

function SurfaceDemo({
  state,
  credentials = EMPTY_CREDENTIALS,
}: {
  readonly state: AddProviderFlowState;
  readonly credentials?: readonly ModelCredentialSummary[];
}) {
  return (
    <AddProviderDialogSurface
      state={state}
      computerName={SAMPLE_COMPUTER}
      botName={SAMPLE_BOT}
      codingPlans={SAMPLE_PLANS}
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
      usedByBotNames={SAMPLE_USED_BY_BOTS}
      replacementOptions={SAMPLE_REPLACEMENT_OPTIONS}
      now={SAMPLE_NOW}
    />
  );
}

const FAILED_STATES: readonly {
  readonly boardError: string;
  readonly title: string;
  readonly errorCode: ProviderProbeErrorCode;
}[] = [
  { boardError: "invalidKey", title: "Failed: Invalid key", errorCode: "invalid_key" },
  { boardError: "outOfCredit", title: "Failed: Out of credit", errorCode: "out_of_credit" },
  { boardError: "rateLimited", title: "Failed: Rate limited", errorCode: "rate_limited" },
  {
    boardError: "modelUnavailable",
    title: "Failed: Model unavailable",
    errorCode: "model_unavailable",
  },
  {
    boardError: "toolUnsupported",
    title: "Failed: Tool unsupported",
    errorCode: "tool_unsupported",
  },
  { boardError: "network", title: "Failed: Network error", errorCode: "network_error" },
];

function AddProviderGallery() {
  return (
    <div className="flex flex-col gap-6">
      <GalleryState title="Provider list" code="step=list">
        <SurfaceDemo
          state={createInitialAddProviderState({ step: "list" })}
          credentials={[SAMPLE_CONNECTED_CREDENTIAL]}
        />
      </GalleryState>

      <GalleryState title="Connect provider (empty)" code="step=connect">
        <SurfaceDemo
          state={createInitialAddProviderState({
            step: "connect",
            providerId: "anthropic",
            selectedModelId: "claude-sonnet-4-6",
          })}
        />
      </GalleryState>

      <GalleryState title="Connect provider (filled)" code="step=filled">
        <SurfaceDemo
          state={createInitialAddProviderState({
            step: "connect",
            providerId: "anthropic",
            apiKey: SAMPLE_FILLED_KEY,
            selectedModelId: "claude-sonnet-4-6",
          })}
        />
      </GalleryState>

      <GalleryState title="Wrong provider prefix detected" code="step=wrongProvider">
        <SurfaceDemo
          state={createInitialAddProviderState({
            step: "connect",
            providerId: "anthropic",
            apiKey: SAMPLE_FILLED_KEY,
            detectedOtherProvider: "openrouter",
            selectedModelId: "claude-sonnet-4-6",
          })}
        />
      </GalleryState>

      <GalleryState title="Verifying API key" code="step=verifying">
        <SurfaceDemo
          state={createInitialAddProviderState({
            step: "verifying",
            providerId: "anthropic",
            apiKey: SAMPLE_FILLED_KEY,
            selectedModelId: "claude-sonnet-4-6",
          })}
        />
      </GalleryState>

      {FAILED_STATES.map((item) => (
        <GalleryState
          key={item.boardError}
          title={item.title}
          code={`step=failed error=${item.boardError}`}
        >
          <SurfaceDemo
            state={createInitialAddProviderState({
              step: "failed",
              providerId: "anthropic",
              apiKey: SAMPLE_FILLED_KEY,
              selectedModelId: "claude-sonnet-4-6",
              errorCode: item.errorCode,
            })}
          />
        </GalleryState>
      ))}

      <GalleryState title="Connected confirmation" code="step=connected">
        <SurfaceDemo
          state={createInitialAddProviderState({
            step: "done",
            providerId: "anthropic",
            selectedModelId: "claude-sonnet-4-6",
            credentialId: SAMPLE_CONNECTED_CREDENTIAL.id,
            connectedCredential: SAMPLE_CONNECTED_CREDENTIAL,
          })}
        />
      </GalleryState>

      <GalleryState title="Custom endpoint" code="step=custom">
        <SurfaceDemo
          state={createInitialAddProviderState({
            step: "connect-custom",
            customBaseUrl: "https://llm.internal.example.com/v1",
            customProtocol: "openai-completions",
            customApiKey: "•".repeat(16),
            customDiscoveredModels: ["qwen2.5-coder:32b", "llama3.3:70b", "deepseek-r1:32b"],
            customDiscoveryStatus: "loaded",
            selectedModelId: "qwen2.5-coder:32b",
          })}
        />
      </GalleryState>

      <GalleryState title="Manage connected provider" code="step=manage">
        <SurfaceDemo
          state={createInitialAddProviderState({
            step: "manage",
            providerId: "anthropic",
            credentialId: SAMPLE_CONNECTED_CREDENTIAL.id,
          })}
          credentials={[SAMPLE_CONNECTED_CREDENTIAL]}
        />
      </GalleryState>

      <GalleryState title="Replace API key" code="step=replace">
        <SurfaceDemo
          state={createInitialAddProviderState({
            step: "replace",
            mode: "replace",
            providerId: "anthropic",
            credentialId: SAMPLE_CONNECTED_CREDENTIAL.id,
          })}
          credentials={[SAMPLE_CONNECTED_CREDENTIAL]}
        />
      </GalleryState>

      <GalleryState title="Disconnect provider" code="step=disconnect">
        <SurfaceDemo
          state={createInitialAddProviderState({
            step: "disconnect",
            providerId: "anthropic",
            credentialId: SAMPLE_CONNECTED_CREDENTIAL.id,
            replacementTarget: codingPlanTarget("codex"),
          })}
          credentials={[SAMPLE_CONNECTED_CREDENTIAL]}
        />
      </GalleryState>
    </div>
  );
}

export const addProviderEntries = {
  "add-provider": { covers: [], render: AddProviderGallery },
} satisfies GalleryGroup;
