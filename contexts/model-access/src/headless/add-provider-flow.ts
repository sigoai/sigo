import { ModelAccessRequestError } from "../client.ts";
import {
  detectProviderFromApiKey,
  getRecommendedModelId,
  providerProbeErrorCodeSchema,
  type ByokProviderId,
  type ListedModelProviderId,
  type ModelCredentialSummary,
  type ModelProviderProtocol,
  type ModelSlotTarget,
  type ProviderProbeErrorCode,
} from "../contract.ts";

/**
 * Canonical Add provider step union shared by Web (`DeskAddProvider`) and Mobile (`IOSAddProvider`).
 * Includes Stage 3 steps (`connect-custom`, `manage`, `replace`, `disconnect`) so follow-up tickets
 * can add step views without breaking the reducer contract (ADR-0070).
 */
export const ADD_PROVIDER_STEPS = [
  "list",
  "connect",
  "connect-custom",
  "verifying",
  "failed",
  "done",
  "manage",
  "replace",
  "disconnect",
] as const;
export type AddProviderStep = (typeof ADD_PROVIDER_STEPS)[number];

export type CustomModelDiscoveryStatus = "idle" | "loading" | "loaded" | "error";

export interface AddProviderFlowState {
  readonly step: AddProviderStep;
  readonly providerId: ByokProviderId | null;
  readonly apiKey: string;
  readonly selectedModelId: string | null;
  readonly detectedOtherProvider: ListedModelProviderId | null;
  readonly errorCode: ProviderProbeErrorCode | null;
  readonly mode: "connect" | "replace";
  readonly credentialId: string | null;
  readonly connectedCredential: ModelCredentialSummary | null;
  readonly pickingFallbackModel: boolean;
  // Custom endpoint (SIGO-806)
  readonly customBaseUrl: string;
  readonly customProtocol: ModelProviderProtocol;
  readonly customApiKey: string;
  readonly customDiscoveredModels: readonly string[];
  readonly customDiscoveryStatus: CustomModelDiscoveryStatus;
  readonly customDiscoveryError: string | null;
  readonly customManualModelId: string;
  readonly customVerifying: boolean;
  readonly customErrorCode: string | null;
  readonly customErrorMessage: string | null;
  // Credential management (SIGO-805)
  readonly replacementTarget: ModelSlotTarget | null;
  readonly disconnectError: string | null;
}

export type AddProviderFlowAction =
  | { readonly type: "reset" }
  | {
      readonly type: "select_provider";
      readonly providerId: ListedModelProviderId;
      readonly existingCredentialId?: string | undefined;
    }
  | { readonly type: "select_custom" }
  | {
      readonly type: "open_manage";
      readonly providerId: ByokProviderId;
      readonly credentialId: string;
    }
  | {
      readonly type: "open_replace";
      readonly providerId: ByokProviderId;
      readonly credentialId: string;
    }
  | {
      readonly type: "open_disconnect";
      readonly providerId: ByokProviderId;
      readonly credentialId: string;
      readonly initialReplacement?: ModelSlotTarget | null | undefined;
    }
  | { readonly type: "set_replacement_target"; readonly target: ModelSlotTarget | null }
  | { readonly type: "disconnect_failure"; readonly message: string }
  | { readonly type: "back" }
  | { readonly type: "set_api_key"; readonly apiKey: string }
  | { readonly type: "clear_api_key" }
  | { readonly type: "switch_to_detected_provider" }
  | { readonly type: "open_model_picker" }
  | { readonly type: "select_model"; readonly modelId: string }
  | { readonly type: "submit_start" }
  | {
      readonly type: "submit_success";
      readonly credential: ModelCredentialSummary;
      readonly modelId?: string | undefined;
    }
  | { readonly type: "submit_failure"; readonly errorCode: ProviderProbeErrorCode }
  // Custom endpoint (SIGO-806)
  | { readonly type: "set_custom_base_url"; readonly baseUrl: string }
  | { readonly type: "set_custom_protocol"; readonly protocol: ModelProviderProtocol }
  | { readonly type: "set_custom_api_key"; readonly apiKey: string }
  | { readonly type: "custom_discovery_start" }
  | { readonly type: "custom_discovery_success"; readonly models: readonly string[] }
  | { readonly type: "custom_discovery_failure"; readonly message: string }
  | { readonly type: "set_custom_manual_model_id"; readonly modelId: string }
  | { readonly type: "custom_submit_start" }
  | {
      readonly type: "custom_submit_failure";
      readonly errorCode: string;
      readonly message?: string | undefined;
    };

export function createInitialAddProviderState(
  initial?: Partial<AddProviderFlowState>,
): AddProviderFlowState {
  return {
    step: "list",
    providerId: null,
    apiKey: "",
    selectedModelId: null,
    detectedOtherProvider: null,
    errorCode: null,
    mode: "connect",
    credentialId: null,
    connectedCredential: null,
    pickingFallbackModel: false,
    customBaseUrl: "",
    customProtocol: "openai-completions",
    customApiKey: "",
    customDiscoveredModels: [],
    customDiscoveryStatus: "idle",
    customDiscoveryError: null,
    customManualModelId: "",
    customVerifying: false,
    customErrorCode: null,
    customErrorMessage: null,
    replacementTarget: null,
    disconnectError: null,
    ...initial,
  };
}

function detectMismatchedProvider(
  apiKey: string,
  currentProviderId: ByokProviderId | null,
): ListedModelProviderId | null {
  if (!currentProviderId || currentProviderId === "custom") return null;
  const detected = detectProviderFromApiKey(apiKey);
  if (!detected || detected === "custom" || detected === currentProviderId) return null;
  return detected;
}

/** Whether the key-entry form may submit a verification request right now. */
export function canSubmitAddProviderKey(state: AddProviderFlowState): boolean {
  if (state.providerId === null) return false;
  if (state.step !== "connect" && state.step !== "replace" && state.step !== "failed") {
    return false;
  }
  if (state.apiKey.trim().length === 0) return false;
  if (state.detectedOtherProvider !== null) return false;
  return true;
}

/** Return the active model ID for the custom endpoint step (discovered selection or manual fallback). */
export function effectiveCustomModelId(state: AddProviderFlowState): string {
  if (
    state.customDiscoveredModels.length > 0 &&
    state.selectedModelId !== null &&
    state.customDiscoveredModels.includes(state.selectedModelId)
  ) {
    return state.selectedModelId;
  }
  return state.customManualModelId.trim();
}

/** Whether the custom endpoint form may submit a tool-call verification request right now. */
export function canSubmitCustomEndpoint(state: AddProviderFlowState): boolean {
  if (state.step !== "connect-custom") return false;
  if (state.customVerifying) return false;
  if (state.customBaseUrl.trim().length === 0) return false;
  return effectiveCustomModelId(state).length > 0;
}

/** Whether the disconnect confirmation button may submit right now. */
export function canSubmitDisconnect(
  state: AddProviderFlowState,
  affectedBotCount: number,
): boolean {
  if (state.step !== "disconnect" || state.credentialId === null) return false;
  return affectedBotCount === 0 || state.replacementTarget !== null;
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

/** Extract structured code and message for custom endpoint discovery or verification errors. */
export function extractCustomEndpointError(error: unknown): {
  readonly code: string;
  readonly message: string;
} {
  if (error instanceof ModelAccessRequestError) {
    return {
      code: error.normalizedError?.code ?? error.code,
      message: error.normalizedError?.message ?? error.message,
    };
  }
  if (error instanceof Error) {
    return { code: "network_error", message: error.message };
  }
  return { code: "network_error", message: "Could not reach the endpoint." };
}

/** Extract a normalized `ProviderProbeErrorCode` from a client mutation error; defaults to `network_error`. */
export function extractProviderProbeErrorCode(error: unknown): ProviderProbeErrorCode {
  if (error instanceof ModelAccessRequestError) {
    const direct = providerProbeErrorCodeSchema.safeParse(error.code);
    if (direct.success) return direct.data;
    const nested = providerProbeErrorCodeSchema.safeParse(error.normalizedError?.code);
    if (nested.success) return nested.data;
  }
  if (error && typeof error === "object") {
    const code = Reflect.get(error, "code");
    const parsed = providerProbeErrorCodeSchema.safeParse(code);
    if (parsed.success) return parsed.data;
  }
  return "network_error";
}
