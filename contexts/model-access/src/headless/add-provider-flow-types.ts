import { ModelAccessRequestError } from "../client.ts";
import {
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
