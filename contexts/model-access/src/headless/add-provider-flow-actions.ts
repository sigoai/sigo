import { ModelAccessRequestError } from "../client.ts";
import {
  botIdsUsingCredential,
  getModelProvider,
  type CodingPlanReadiness,
  type ModelCredentialSummary,
  type ModelSlotConfig,
  type ProviderProbeErrorCode,
} from "../contract.ts";
import type {
  AddProviderBalanceTarget,
  AddProviderFlowMutations,
} from "./add-provider-controller-types.ts";
import {
  effectiveCustomModelId,
  extractCustomEndpointError,
  extractProviderProbeErrorCode,
  type AddProviderFlowAction,
  type AddProviderFlowState,
} from "./add-provider-flow.ts";
import {
  buildReplacementModelOptions,
  type ReplacementModelOption,
} from "./manage-provider-copy.ts";

export interface RecheckErrorState {
  readonly credentialId: string;
  readonly errorCode: ProviderProbeErrorCode;
}

export interface AddProviderDerivedView {
  readonly balanceTarget: AddProviderBalanceTarget;
  readonly usedByBotNames: readonly string[];
  readonly replacementOptions: readonly ReplacementModelOption[];
  readonly recheckErrorCode: ProviderProbeErrorCode | null;
}

export function deriveAddProviderView(input: {
  readonly open: boolean;
  readonly state: AddProviderFlowState;
  readonly credentials: readonly ModelCredentialSummary[];
  readonly codingPlans: readonly CodingPlanReadiness[];
  readonly bots: readonly { readonly id: string; readonly name: string }[];
  readonly botModels?: readonly ModelSlotConfig[] | undefined;
  readonly recheckError: RecheckErrorState | null;
}): AddProviderDerivedView {
  const { open, state, credentials, codingPlans, bots, botModels, recheckError } = input;
  const currentCredential =
    (state.connectedCredential?.id === state.credentialId
      ? state.connectedCredential
      : undefined) ??
    (state.credentialId ? credentials.find((item) => item.id === state.credentialId) : undefined);

  const supportsBalance =
    currentCredential !== undefined && getModelProvider(currentCredential.provider).supportsBalance;

  const balanceTarget: AddProviderBalanceTarget = {
    credentialId: currentCredential?.id ?? "",
    enabled: open && state.step === "manage" && supportsBalance && Boolean(currentCredential?.id),
    supportsBalance,
  };

  const botNameById = new Map(bots.map((item) => [item.id, item.name]));
  const usedByBotIds = currentCredential
    ? botIdsUsingCredential(botModels, currentCredential.id)
    : [];
  const usedByBotNames = usedByBotIds.map((id) => botNameById.get(id) ?? id);
  const replacementOptions = currentCredential
    ? buildReplacementModelOptions({
        codingPlans,
        credentials,
        excludeCredentialId: currentCredential.id,
        botModels,
      })
    : [];

  const recheckErrorCode =
    open && state.step === "manage" && recheckError?.credentialId === state.credentialId
      ? recheckError.errorCode
      : null;

  return {
    balanceTarget,
    usedByBotNames,
    replacementOptions,
    recheckErrorCode,
  };
}

export function submitCustomEndpointFlow(input: {
  readonly state: AddProviderFlowState;
  readonly botId?: string | undefined;
  readonly mutations: Pick<AddProviderFlowMutations, "connectCustomEndpoint">;
  readonly dispatch: (action: AddProviderFlowAction) => void;
}): void {
  const { state, botId, mutations, dispatch } = input;
  const baseUrl = state.customBaseUrl.trim();
  const modelId = effectiveCustomModelId(state);
  if (!baseUrl || !modelId) return;
  const apiKey = state.customApiKey.trim();
  dispatch({ type: "custom_submit_start" });
  mutations.connectCustomEndpoint.mutate(
    {
      baseUrl,
      protocol: state.customProtocol,
      ...(apiKey.length > 0 && { apiKey }),
      modelId,
      ...(botId !== undefined && { botId }),
    },
    {
      onSuccess(response) {
        dispatch({
          type: "submit_success",
          credential: response.credential,
          modelId: response.slots?.brain.modelId ?? modelId,
        });
      },
      onError(error) {
        const extracted = extractCustomEndpointError(error);
        dispatch({
          type: "custom_submit_failure",
          errorCode: extracted.code,
          message: extracted.message,
        });
      },
    },
  );
}

export function submitProviderKeyFlow(input: {
  readonly state: AddProviderFlowState;
  readonly botId?: string | undefined;
  readonly mutations: Pick<AddProviderFlowMutations, "connectCredential" | "replaceCredential">;
  readonly dispatch: (action: AddProviderFlowAction) => void;
  readonly onClearRecheckError: () => void;
}): void {
  const { state, botId, mutations, dispatch, onClearRecheckError } = input;
  if (!state.providerId) return;
  const providerId = state.providerId;
  const apiKey = state.apiKey.trim();
  const recommendedModel =
    providerId === "custom" ? undefined : getModelProvider(providerId).recommendedModel;
  const modelId = state.selectedModelId ?? recommendedModel;
  dispatch({ type: "submit_start" });

  if (state.mode === "replace" && state.credentialId) {
    mutations.replaceCredential.mutate(
      {
        credentialId: state.credentialId,
        apiKey,
        ...(modelId !== undefined && modelId.trim().length > 0 && { modelId }),
      },
      {
        onSuccess(response) {
          onClearRecheckError();
          dispatch({ type: "submit_success", credential: response.credential });
        },
        onError(error) {
          dispatch({ type: "submit_failure", errorCode: extractProviderProbeErrorCode(error) });
        },
      },
    );
    return;
  }

  if (providerId === "custom") return;

  mutations.connectCredential.mutate(
    {
      provider: providerId,
      apiKey,
      ...(modelId !== undefined && { modelId }),
      ...(botId !== undefined && { botId }),
    },
    {
      onSuccess(response) {
        dispatch({
          type: "submit_success",
          credential: response.credential,
          modelId: response.slots?.brain.modelId ?? modelId,
        });
      },
      onError(error) {
        dispatch({ type: "submit_failure", errorCode: extractProviderProbeErrorCode(error) });
      },
    },
  );
}

export function submitRecheckCredentialFlow(input: {
  readonly credentialId: string | null;
  readonly mutations: Pick<AddProviderFlowMutations, "recheckCredential">;
  readonly setRecheckError: (error: RecheckErrorState | null) => void;
}): void {
  const { credentialId, mutations, setRecheckError } = input;
  if (!credentialId) return;
  setRecheckError(null);
  mutations.recheckCredential.mutate(
    { credentialId },
    {
      onSuccess(response) {
        setRecheckError(
          response.ok
            ? null
            : {
                credentialId,
                errorCode: response.errorCode ?? "network_error",
              },
        );
      },
      onError(error) {
        setRecheckError({
          credentialId,
          errorCode: extractProviderProbeErrorCode(error),
        });
      },
    },
  );
}

export function submitDisconnectCredentialFlow(input: {
  readonly state: AddProviderFlowState;
  readonly usedByBotCount: number;
  readonly mutations: Pick<AddProviderFlowMutations, "disconnectCredential">;
  readonly dispatch: (action: AddProviderFlowAction) => void;
  readonly onClose: () => void;
}): void {
  const { state, usedByBotCount, mutations, dispatch, onClose } = input;
  if (!state.credentialId) return;
  const replacement = usedByBotCount > 0 ? state.replacementTarget : null;
  mutations.disconnectCredential.mutate(
    {
      credentialId: state.credentialId,
      ...(replacement !== null && { replacement }),
    },
    {
      onSuccess: () => onClose(),
      onError(error) {
        const message =
          error instanceof ModelAccessRequestError
            ? error.message
            : "Could not disconnect this provider.";
        dispatch({ type: "disconnect_failure", message });
      },
    },
  );
}
