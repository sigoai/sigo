// Feature Gallery entry for `IOSAddProvider` (`AddProviderSheet`).
import {
  codingPlanTarget,
  type ModelCredentialSummary,
  type ProviderProbeErrorCode,
} from "@sigo/model-access/contract";
import {
  buildReplacementModelOptions,
  createInitialAddProviderState,
  type AddProviderFlowState,
} from "@sigo/model-access/headless";
import { StyleSheet, View } from "react-native";

import { AddProviderSheetSurface } from "../../../bots/add-provider/index.ts";
import { noop } from "../fixtures.ts";
import type { GalleryEntry } from "../gallery-types.ts";
import { ANTHROPIC_OK_CREDENTIAL, DEFAULT_PLANS } from "./feature-bots-fixtures.ts";

const MANAGE_NOW = Date.UTC(2026, 11, 12) + 120_000;
const DISCONNECT_REPLACEMENTS = buildReplacementModelOptions({
  codingPlans: DEFAULT_PLANS,
  credentials: [ANTHROPIC_OK_CREDENTIAL],
  excludeCredentialId: ANTHROPIC_OK_CREDENTIAL.id,
});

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
        manage={{
          usedByBotNames: ["Iris", "Atlas"],
          replacementOptions: DISCONNECT_REPLACEMENTS,
          now: MANAGE_NOW,
        }}
        actions={{
          onBack: noop,
          onClose: noop,
          onSelectRow: noop,
          onApiKeyChange: noop,
          onPasteClick: noop,
          onClearClick: noop,
          onSwitchProvider: noop,
          onOpenModelPicker: noop,
          onSelectModel: noop,
          onSubmit: noop,
          onChangeConnectedModel: noop,
          onDone: noop,
        }}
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

export const addProviderGalleryEntry: GalleryEntry = {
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
    {
      label: "step=custom",
      render: () =>
        renderAddProviderState(
          createInitialAddProviderState({
            step: "connect-custom",
            customBaseUrl: "https://llm.internal.example.com/v1",
            customProtocol: "openai-completions",
            customApiKey: "sk-custom-internal-token",
            customDiscoveredModels: ["qwen2.5-coder:32b", "llama3.3:70b", "deepseek-r1:32b"],
            customDiscoveryStatus: "loaded",
            selectedModelId: "qwen2.5-coder:32b",
          }),
        ),
    },
    {
      label: "step=manage",
      render: () =>
        renderAddProviderState(
          createInitialAddProviderState({
            step: "manage",
            providerId: "anthropic",
            credentialId: ANTHROPIC_OK_CREDENTIAL.id,
          }),
        ),
    },
    {
      label: "step=replace",
      render: () =>
        renderAddProviderState(
          createInitialAddProviderState({
            step: "replace",
            mode: "replace",
            providerId: "anthropic",
            credentialId: ANTHROPIC_OK_CREDENTIAL.id,
            selectedModelId: "claude-sonnet-4-6",
          }),
        ),
    },
    {
      label: "step=disconnect",
      render: () =>
        renderAddProviderState(
          createInitialAddProviderState({
            step: "disconnect",
            providerId: "anthropic",
            credentialId: ANTHROPIC_OK_CREDENTIAL.id,
            replacementTarget: codingPlanTarget("codex"),
          }),
        ),
    },
  ],
};

const styles = StyleSheet.create({
  sheetFrame: {
    height: 782,
    borderTopLeftRadius: 38,
    borderTopRightRadius: 38,
  },
});
