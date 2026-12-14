import { ModelAccessRequestError } from "../client.ts";
import {
  detectProviderFromApiKey,
  getRecommendedModelId,
  providerProbeErrorCodeSchema,
  type ListedModelProviderId,
  type ModelCredentialSummary,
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

export interface AddProviderFlowState {
  readonly step: AddProviderStep;
  readonly providerId: ListedModelProviderId | null;
  readonly apiKey: string;
  readonly selectedModelId: string | null;
  readonly detectedOtherProvider: ListedModelProviderId | null;
  readonly errorCode: ProviderProbeErrorCode | null;
  readonly mode: "connect" | "replace";
  readonly credentialId: string | null;
  readonly connectedCredential: ModelCredentialSummary | null;
  readonly pickingFallbackModel: boolean;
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
      readonly providerId: ListedModelProviderId;
      readonly credentialId: string;
    }
  | {
      readonly type: "open_replace";
      readonly providerId: ListedModelProviderId;
      readonly credentialId: string;
    }
  | {
      readonly type: "open_disconnect";
      readonly providerId: ListedModelProviderId;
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
  | { readonly type: "submit_failure"; readonly errorCode: ProviderProbeErrorCode };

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
    replacementTarget: null,
    disconnectError: null,
    ...initial,
  };
}

function detectMismatchedProvider(
  apiKey: string,
  currentProviderId: ListedModelProviderId | null,
): ListedModelProviderId | null {
  if (!currentProviderId) return null;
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
        selectedModelId: getRecommendedModelId(action.providerId),
      });

    case "open_replace":
      return createInitialAddProviderState({
        step: "replace",
        providerId: action.providerId,
        credentialId: action.credentialId,
        selectedModelId: getRecommendedModelId(action.providerId),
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
      if (state.step === "verifying" || state.step === "done" || state.step === "list") {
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
          selectedModelId: action.modelId ?? state.selectedModelId ?? action.credential.modelId,
          pickingFallbackModel: false,
        };
      }
      return {
        ...state,
        step: "done",
        apiKey: "",
        detectedOtherProvider: null,
        errorCode: null,
        credentialId: action.credential.id,
        connectedCredential: action.credential,
        selectedModelId: action.modelId ?? state.selectedModelId ?? action.credential.modelId,
        pickingFallbackModel: false,
      };

    case "submit_failure":
      return {
        ...state,
        step: "failed",
        errorCode: action.errorCode,
      };
  }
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
