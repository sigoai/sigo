import { useEffect, useReducer, useRef, useState } from "react";

import {
  CODING_PLAN_SETUP,
  codingPlanTarget,
  type CliSubscriptionKind,
  type CodingPlanReadiness,
  type ModelProviderProtocol,
} from "../contract.ts";
import {
  buildInitialAddProviderFlowState,
  initialActionForAddProviderFlow,
  looksLikeHttpsUrl,
  type AddProviderFlowController,
  type UseAddProviderFlowOptions,
} from "./add-provider-controller-types.ts";
import type { AddProviderListRow } from "./add-provider-copy.ts";
import {
  deriveAddProviderView,
  submitCustomEndpointFlow,
  submitDisconnectCredentialFlow,
  submitProviderKeyFlow,
  submitRecheckCredentialFlow,
  type RecheckErrorState,
} from "./add-provider-flow-actions.ts";
import { addProviderFlowReducer, extractCustomEndpointError } from "./add-provider-flow.ts";

export type {
  AddProviderBalanceTarget,
  AddProviderCustomActions,
  AddProviderFlowController,
  AddProviderFlowMutations,
  AddProviderInitialStep,
  AddProviderManageActions,
  AddProviderManageState,
  AddProviderSurfaceActions,
  UseAddProviderFlowOptions,
} from "./add-provider-controller-types.ts";

const EMPTY_BOTS: readonly { readonly id: string; readonly name: string }[] = [];

/**
 * Shared stateful controller hook for `DeskAddProvider` (Web/Desktop) and `IOSAddProvider` (Mobile).
 * Owns reducer state, custom-endpoint discovery sequencing, live balance queries, and mutations.
 */
export function useAddProviderFlow(options: UseAddProviderFlowOptions): AddProviderFlowController {
  const {
    open,
    mutations,
    botId,
    codingPlans,
    credentials,
    bots = EMPTY_BOTS,
    botModels,
    initialStep,
    initialProviderId,
    initialCredentialId,
    requestKey,
    readClipboardText,
    onClose,
    onOpenExternalUrl,
    onStartCodingPlanSignIn,
    onNotifyError,
    onManageCredential,
  } = options;

  const { discoverCustomModels, recheckCredential, disconnectCredential, updateSlots } = mutations;

  const discoverySeqRef = useRef(0);
  const [recheckError, setRecheckError] = useState<RecheckErrorState | null>(null);

  const [state, dispatch] = useReducer(addProviderFlowReducer, undefined, () =>
    buildInitialAddProviderFlowState({ initialStep, initialProviderId, initialCredentialId }),
  );

  useEffect(() => {
    if (!open) return;
    discoverySeqRef.current += 1;
    dispatch(
      initialActionForAddProviderFlow({ initialStep, initialProviderId, initialCredentialId }),
    );
  }, [open, initialStep, initialProviderId, initialCredentialId, requestKey]);

  const { balanceTarget, usedByBotNames, replacementOptions, recheckErrorCode } =
    deriveAddProviderView({
      open,
      state,
      credentials,
      codingPlans,
      bots,
      botModels,
      recheckError,
    });

  const isBusy = state.step === "verifying" || state.customVerifying;

  function handleClose() {
    if (isBusy) return;
    onClose();
  }

  function runCustomDiscovery(
    baseUrl: string,
    protocol: ModelProviderProtocol,
    apiKey: string,
  ): void {
    const trimmedUrl = baseUrl.trim();
    if (!looksLikeHttpsUrl(trimmedUrl)) return;
    const seq = discoverySeqRef.current + 1;
    discoverySeqRef.current = seq;
    const trimmedKey = apiKey.trim();
    dispatch({ type: "custom_discovery_start" });
    discoverCustomModels.mutate(
      {
        baseUrl: trimmedUrl,
        protocol,
        ...(trimmedKey.length > 0 && { apiKey: trimmedKey }),
      },
      {
        onSuccess(response) {
          if (discoverySeqRef.current !== seq) return;
          dispatch({ type: "custom_discovery_success", models: response.models });
        },
        onError(error) {
          if (discoverySeqRef.current !== seq) return;
          const extracted = extractCustomEndpointError(error);
          dispatch({ type: "custom_discovery_failure", message: extracted.message });
        },
      },
    );
  }

  function handleSelectCodingPlan(codingPlan: CliSubscriptionKind, plan?: CodingPlanReadiness) {
    if (plan?.readiness.state === "sign_in_required") {
      onStartCodingPlanSignIn(codingPlan);
      return;
    }
    if (plan?.readiness.state === "not_found") {
      onOpenExternalUrl(CODING_PLAN_SETUP[codingPlan].installGuideUrl);
      return;
    }
    if (botId) {
      updateSlots.mutate(
        { botId, brain: codingPlanTarget(codingPlan) },
        {
          onSuccess: () => onClose(),
          onError: () => onNotifyError("Could not switch the Bot model."),
        },
      );
      return;
    }
    onClose();
  }

  function handleSelectRow(row: AddProviderListRow) {
    if (row.kind === "coding_plan") {
      handleSelectCodingPlan(row.id, row.plan);
      return;
    }
    if (row.kind === "custom") {
      dispatch({ type: "select_custom" });
      return;
    }
    if (row.credential) {
      if (onManageCredential) {
        onManageCredential(row.credential);
        return;
      }
      setRecheckError(null);
      dispatch({
        type: "select_provider",
        providerId: row.id,
        existingCredentialId: row.credential.id,
      });
      return;
    }
    dispatch({ type: "select_provider", providerId: row.id });
  }

  async function handlePaste(custom: boolean) {
    try {
      const text = await readClipboardText();
      if (!text || text.trim().length === 0) return;
      const trimmed = text.trim();
      if (custom) {
        dispatch({ type: "set_custom_api_key", apiKey: trimmed });
        runCustomDiscovery(state.customBaseUrl, state.customProtocol, trimmed);
      } else {
        dispatch({ type: "set_api_key", apiKey: trimmed });
      }
    } catch {
      // Clipboard access can be denied by the OS or browser; users can paste directly into the field.
    }
  }

  function handleChangeConnectedModel(modelId: string) {
    dispatch({ type: "select_model", modelId });
    const cred = state.connectedCredential;
    if (!botId || !cred) return;
    updateSlots.mutate(
      {
        botId,
        brain: { mode: cred.mode, provider: cred.provider, modelId, credentialId: cred.id },
      },
      { onError: () => onNotifyError("Could not change the Bot model.") },
    );
  }

  return {
    state,
    isBusy,
    updatingModel: updateSlots.isPending,
    balanceTarget,
    manage: {
      usedByBotNames,
      rechecking: recheckCredential.isPending,
      recheckErrorCode,
      disconnecting: disconnectCredential.isPending,
      replacementOptions,
    },
    actions: {
      onBack: () => dispatch({ type: "back" }),
      onClose: handleClose,
      onSelectRow: handleSelectRow,
      onApiKeyChange: (apiKey) => dispatch({ type: "set_api_key", apiKey }),
      onPasteClick: () => void handlePaste(false),
      onClearClick: () => dispatch({ type: "clear_api_key" }),
      onSwitchProvider: () => dispatch({ type: "switch_to_detected_provider" }),
      onOpenModelPicker: () => dispatch({ type: "open_model_picker" }),
      onSelectModel: (modelId) => dispatch({ type: "select_model", modelId }),
      onSubmit: () =>
        submitProviderKeyFlow({
          state,
          botId,
          mutations,
          dispatch,
          onClearRecheckError: () => setRecheckError(null),
        }),
      onChangeConnectedModel: handleChangeConnectedModel,
      onDone: onClose,
    },
    customActions: {
      onBaseUrlChange: (baseUrl) => dispatch({ type: "set_custom_base_url", baseUrl }),
      onBaseUrlBlur: () =>
        runCustomDiscovery(state.customBaseUrl, state.customProtocol, state.customApiKey),
      onProtocolChange: (protocol) => {
        dispatch({ type: "set_custom_protocol", protocol });
        runCustomDiscovery(state.customBaseUrl, protocol, state.customApiKey);
      },
      onApiKeyChange: (apiKey) => dispatch({ type: "set_custom_api_key", apiKey }),
      onPasteApiKeyClick: () => void handlePaste(true),
      onManualModelChange: (modelId) => dispatch({ type: "set_custom_manual_model_id", modelId }),
      onRefreshModels: () =>
        runCustomDiscovery(state.customBaseUrl, state.customProtocol, state.customApiKey),
      onSubmit: () => submitCustomEndpointFlow({ state, botId, mutations, dispatch }),
    },
    manageActions: {
      onOpenDisconnect: () => {
        if (!state.providerId || !state.credentialId) return;
        dispatch({
          type: "open_disconnect",
          providerId: state.providerId,
          credentialId: state.credentialId,
          initialReplacement: replacementOptions[0]?.target ?? null,
        });
      },
      onCheckAgain: () =>
        submitRecheckCredentialFlow({
          credentialId: state.credentialId,
          mutations,
          setRecheckError,
        }),
      onOpenReplace: () => {
        if (!state.providerId || !state.credentialId) return;
        setRecheckError(null);
        dispatch({
          type: "open_replace",
          providerId: state.providerId,
          credentialId: state.credentialId,
        });
      },
      onSelectReplacement: (target) => dispatch({ type: "set_replacement_target", target }),
      onConfirmDisconnect: () =>
        submitDisconnectCredentialFlow({
          state,
          usedByBotCount: usedByBotNames.length,
          mutations,
          dispatch,
          onClose,
        }),
    },
  };
}
