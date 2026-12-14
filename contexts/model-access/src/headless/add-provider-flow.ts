import {
  detectProviderFromApiKey,
  getRecommendedModelId,
  type ByokProviderId,
  type ListedModelProviderId,
} from "../contract.ts";
import {
  ADD_PROVIDER_STEPS,
  canSubmitAddProviderKey,
  canSubmitCustomEndpoint,
  canSubmitDisconnect,
  createInitialAddProviderState,
  effectiveCustomModelId,
  extractCustomEndpointError,
  extractProviderProbeErrorCode,
  type AddProviderFlowAction,
  type AddProviderFlowState,
  type AddProviderStep,
  type CustomModelDiscoveryStatus,
} from "./add-provider-flow-types.ts";

export {
  ADD_PROVIDER_STEPS,
  canSubmitAddProviderKey,
  canSubmitCustomEndpoint,
  canSubmitDisconnect,
  createInitialAddProviderState,
  effectiveCustomModelId,
  extractCustomEndpointError,
  extractProviderProbeErrorCode,
  type AddProviderFlowAction,
  type AddProviderFlowState,
  type AddProviderStep,
  type CustomModelDiscoveryStatus,
};

function detectMismatchedProvider(
  apiKey: string,
  currentProviderId: ByokProviderId | null,
): ListedModelProviderId | null {
  if (!currentProviderId || currentProviderId === "custom") return null;
  const detected = detectProviderFromApiKey(apiKey);
  if (!detected || detected === "custom" || detected === currentProviderId) return null;
  return detected;
}

/** Pure step reducer for the shared Add provider flow (Web, Desktop, Mobile). */
export function addProviderFlowReducer(
  state: AddProviderFlowState,
  action: AddProviderFlowAction,
): AddProviderFlowState {
  switch (action.type) {
    case "reset":
      return createInitialAddProviderState();

    case "select_provider": {
      if (action.existingCredentialId !== undefined) {
        return createInitialAddProviderState({
          step: "manage",
          providerId: action.providerId,
          credentialId: action.existingCredentialId,
          selectedModelId: getRecommendedModelId(action.providerId),
        });
      }
      return createInitialAddProviderState({
        step: "connect",
        providerId: action.providerId,
        selectedModelId: getRecommendedModelId(action.providerId),
        mode: "connect",
      });
    }

    case "select_custom":
      return createInitialAddProviderState({ step: "connect-custom" });

    case "open_manage":
      return createInitialAddProviderState({
        step: "manage",
        providerId: action.providerId,
        credentialId: action.credentialId,
        selectedModelId:
          action.providerId === "custom" ? null : getRecommendedModelId(action.providerId),
      });

    case "open_replace":
      return createInitialAddProviderState({
        step: "replace",
        providerId: action.providerId,
        credentialId: action.credentialId,
        selectedModelId:
          action.providerId === "custom" ? null : getRecommendedModelId(action.providerId),
        mode: "replace",
      });

    case "open_disconnect":
      return createInitialAddProviderState({
        step: "disconnect",
        providerId: action.providerId,
        credentialId: action.credentialId,
        replacementTarget: action.initialReplacement ?? null,
      });

    case "set_replacement_target":
      if (state.step !== "disconnect") return state;
      return {
        ...state,
        replacementTarget: action.target,
        disconnectError: null,
      };

    case "disconnect_failure":
      if (state.step !== "disconnect") return state;
      return {
        ...state,
        disconnectError: action.message,
      };

    case "back": {
      if (
        state.step === "verifying" ||
        state.step === "done" ||
        state.step === "list" ||
        state.customVerifying
      ) {
        return state;
      }
      if (
        (state.step === "replace" ||
          state.step === "disconnect" ||
          (state.step === "failed" && state.mode === "replace")) &&
        state.providerId !== null &&
        state.credentialId !== null
      ) {
        return createInitialAddProviderState({
          step: "manage",
          providerId: state.providerId,
          credentialId: state.credentialId,
        });
      }
      return createInitialAddProviderState();
    }

    case "set_api_key": {
      if (state.step === "verifying") return state;
      const detectedOtherProvider = detectMismatchedProvider(action.apiKey, state.providerId);
      const nextStep: AddProviderStep =
        state.step === "failed" ? (state.mode === "replace" ? "replace" : "connect") : state.step;
      return {
        ...state,
        step: nextStep,
        apiKey: action.apiKey,
        detectedOtherProvider,
        errorCode: null,
      };
    }

    case "clear_api_key": {
      if (state.step === "verifying") return state;
      return {
        ...state,
        step: state.mode === "replace" ? "replace" : "connect",
        apiKey: "",
        detectedOtherProvider: null,
        errorCode: null,
        pickingFallbackModel: false,
      };
    }

    case "switch_to_detected_provider": {
      if (!state.detectedOtherProvider || state.step === "verifying") return state;
      const nextProvider = state.detectedOtherProvider;
      return {
        ...state,
        step: "connect",
        mode: "connect",
        providerId: nextProvider,
        selectedModelId: getRecommendedModelId(nextProvider),
        detectedOtherProvider: null,
        errorCode: null,
        pickingFallbackModel: false,
      };
    }

    case "open_model_picker":
      return { ...state, pickingFallbackModel: true };

    case "select_model": {
      const nextStep: AddProviderStep =
        state.step === "failed" && state.errorCode === "model_unavailable"
          ? state.mode === "replace"
            ? "replace"
            : "connect"
          : state.step;
      return {
        ...state,
        step: nextStep,
        selectedModelId: action.modelId,
        errorCode:
          state.step === "failed" && state.errorCode === "model_unavailable"
            ? null
            : state.errorCode,
        pickingFallbackModel: false,
      };
    }

    case "submit_start": {
      if (!canSubmitAddProviderKey(state)) return state;
      return {
        ...state,
        step: "verifying",
        errorCode: null,
        pickingFallbackModel: false,
      };
    }

    case "submit_success":
      if (state.mode === "replace") {
        return {
          ...state,
          step: "manage",
          mode: "connect",
          apiKey: "",
          detectedOtherProvider: null,
          errorCode: null,
          credentialId: action.credential.id,
          connectedCredential: action.credential,
          selectedModelId: action.modelId ?? state.selectedModelId,
          pickingFallbackModel: false,
        };
      }
      return {
        ...state,
        step: "done",
        apiKey: "",
        customApiKey: "",
        customVerifying: false,
        customErrorCode: null,
        customErrorMessage: null,
        detectedOtherProvider: null,
        errorCode: null,
        credentialId: action.credential.id,
        connectedCredential: action.credential,
        selectedModelId: action.modelId ?? state.selectedModelId,
        pickingFallbackModel: false,
      };

    case "submit_failure":
      return {
        ...state,
        step: "failed",
        errorCode: action.errorCode,
      };

    // Custom endpoint (SIGO-806)
    case "set_custom_base_url": {
      if (state.customVerifying) return state;
      return {
        ...state,
        customBaseUrl: action.baseUrl,
        customErrorCode: null,
        customErrorMessage: null,
      };
    }

    case "set_custom_protocol": {
      if (state.customVerifying) return state;
      return {
        ...state,
        customProtocol: action.protocol,
        customErrorCode: null,
        customErrorMessage: null,
      };
    }

    case "set_custom_api_key": {
      if (state.customVerifying) return state;
      return {
        ...state,
        customApiKey: action.apiKey,
        customErrorCode: null,
        customErrorMessage: null,
      };
    }

    case "custom_discovery_start":
      return {
        ...state,
        customDiscoveryStatus: "loading",
        customDiscoveryError: null,
      };

    case "custom_discovery_success": {
      const nextModelId =
        state.selectedModelId !== null && action.models.includes(state.selectedModelId)
          ? state.selectedModelId
          : (action.models[0] ?? null);
      return {
        ...state,
        customDiscoveredModels: action.models,
        customDiscoveryStatus: "loaded",
        customDiscoveryError: null,
        selectedModelId: nextModelId,
      };
    }

    case "custom_discovery_failure":
      return {
        ...state,
        customDiscoveredModels: [],
        customDiscoveryStatus: "error",
        customDiscoveryError: action.message,
        selectedModelId: null,
      };

    case "set_custom_manual_model_id": {
      if (state.customVerifying) return state;
      return {
        ...state,
        customManualModelId: action.modelId,
        customErrorCode: null,
        customErrorMessage: null,
      };
    }

    case "custom_submit_start": {
      if (!canSubmitCustomEndpoint(state)) return state;
      return {
        ...state,
        customVerifying: true,
        customErrorCode: null,
        customErrorMessage: null,
      };
    }

    case "custom_submit_failure":
      return {
        ...state,
        step: "connect-custom",
        customVerifying: false,
        customErrorCode: action.errorCode,
        customErrorMessage: action.message ?? null,
      };
  }
}
