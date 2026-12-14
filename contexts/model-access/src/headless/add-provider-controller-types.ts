import type {
  ByokProviderId,
  CliSubscriptionKind,
  CodingPlanReadiness,
  CredentialBalanceResult,
  ModelCredentialSummary,
  ModelProviderProtocol,
  ModelSlotConfig,
  ModelSlotTarget,
  ProviderProbeErrorCode,
} from "../contract.ts";
import type { AddProviderListRow } from "./add-provider-copy.ts";
import {
  addProviderFlowReducer,
  createInitialAddProviderState,
  type AddProviderFlowState,
} from "./add-provider-flow.ts";
import type { ReplacementModelOption } from "./manage-provider-copy.ts";
import type { ModelAccessMutations } from "./queries.ts";

export type AddProviderInitialStep =
  | "list"
  | "connect"
  | "connect-custom"
  | "manage"
  | "replace"
  | "disconnect";

export interface AddProviderSurfaceActions {
  readonly onBack: () => void;
  readonly onClose: () => void;
  readonly onSelectRow: (row: AddProviderListRow) => void;
  readonly onApiKeyChange: (apiKey: string) => void;
  readonly onPasteClick: () => void;
  readonly onClearClick: () => void;
  readonly onSwitchProvider: () => void;
  readonly onOpenModelPicker: () => void;
  readonly onSelectModel: (modelId: string) => void;
  readonly onSubmit: () => void;
  readonly onChangeConnectedModel: (modelId: string) => void;
  readonly onDone: () => void;
}

export interface AddProviderCustomActions {
  readonly onBaseUrlChange: (baseUrl: string) => void;
  readonly onBaseUrlBlur: () => void;
  readonly onProtocolChange: (protocol: ModelProviderProtocol) => void;
  readonly onApiKeyChange: (apiKey: string) => void;
  readonly onPasteApiKeyClick: () => void;
  readonly onManualModelChange: (modelId: string) => void;
  readonly onRefreshModels: () => void;
  readonly onSubmit: () => void;
}

export interface AddProviderManageState {
  readonly usedByBotNames: readonly string[];
  readonly balance?: CredentialBalanceResult | undefined;
  readonly balanceLoading: boolean;
  readonly rechecking: boolean;
  readonly recheckErrorCode: ProviderProbeErrorCode | null;
  readonly disconnecting: boolean;
  readonly replacementOptions: readonly ReplacementModelOption[];
  readonly now?: number | undefined;
}

export interface AddProviderManageActions {
  readonly onOpenDisconnect: () => void;
  readonly onCheckAgain: () => void;
  readonly onOpenReplace: () => void;
  readonly onSelectReplacement: (target: ModelSlotTarget) => void;
  readonly onConfirmDisconnect: () => void;
}

export type AddProviderFlowMutations = Pick<
  ModelAccessMutations,
  | "connectCredential"
  | "discoverCustomModels"
  | "connectCustomEndpoint"
  | "replaceCredential"
  | "recheckCredential"
  | "disconnectCredential"
  | "updateSlots"
>;

export interface UseAddProviderFlowOptions {
  /** True while the dialog/sheet is open; gates balance queries and resets state when opened. */
  readonly open: boolean;
  readonly mutations: AddProviderFlowMutations;
  readonly botId?: string | undefined;
  readonly codingPlans: readonly CodingPlanReadiness[];
  readonly credentials: readonly ModelCredentialSummary[];
  readonly bots?: readonly { readonly id: string; readonly name: string }[] | undefined;
  readonly botModels?: readonly ModelSlotConfig[] | undefined;
  readonly initialStep?: AddProviderInitialStep | undefined;
  readonly initialProviderId?: ByokProviderId | undefined;
  readonly initialCredentialId?: string | undefined;
  readonly requestKey?: number | string | undefined;
  readonly readClipboardText: () => Promise<string | null | undefined>;
  readonly onClose: () => void;
  readonly onOpenExternalUrl: (url: string) => void;
  readonly onStartCodingPlanSignIn: (codingPlan: CliSubscriptionKind) => void;
  readonly onNotifyError: (message: string) => void;
  readonly onManageCredential?: ((credential: ModelCredentialSummary) => void) | undefined;
}

export interface AddProviderBalanceTarget {
  readonly credentialId: string;
  readonly enabled: boolean;
  readonly supportsBalance: boolean;
}

export interface AddProviderFlowController {
  readonly state: AddProviderFlowState;
  readonly isBusy: boolean;
  readonly updatingModel: boolean;
  readonly balanceTarget: AddProviderBalanceTarget;
  readonly manage: Omit<AddProviderManageState, "balance" | "balanceLoading">;
  readonly actions: AddProviderSurfaceActions;
  readonly customActions: AddProviderCustomActions;
  readonly manageActions: AddProviderManageActions;
}

export function looksLikeHttpsUrl(raw: string): boolean {
  try {
    const parsed = new URL(raw.trim());
    return parsed.protocol === "https:" && parsed.hostname.length > 0;
  } catch {
    // Incomplete or invalid URL drafts simply skip automatic model discovery.
    return false;
  }
}

export function initialActionForAddProviderFlow(input: {
  readonly initialStep?: AddProviderInitialStep | undefined;
  readonly initialProviderId?: ByokProviderId | undefined;
  readonly initialCredentialId?: string | undefined;
}): Parameters<typeof addProviderFlowReducer>[1] {
  if (input.initialStep === "connect-custom") {
    return { type: "select_custom" };
  }
  if (input.initialProviderId && input.initialCredentialId) {
    if (input.initialStep === "replace") {
      return {
        type: "open_replace",
        providerId: input.initialProviderId,
        credentialId: input.initialCredentialId,
      };
    }
    if (input.initialStep === "disconnect") {
      return {
        type: "open_disconnect",
        providerId: input.initialProviderId,
        credentialId: input.initialCredentialId,
      };
    }
    if (input.initialStep === "manage") {
      return {
        type: "open_manage",
        providerId: input.initialProviderId,
        credentialId: input.initialCredentialId,
      };
    }
  }
  if (input.initialProviderId && input.initialProviderId !== "custom") {
    return {
      type: "select_provider",
      providerId: input.initialProviderId,
    };
  }
  return { type: "reset" };
}

export function buildInitialAddProviderFlowState(input: {
  readonly initialStep?: AddProviderInitialStep | undefined;
  readonly initialProviderId?: ByokProviderId | undefined;
  readonly initialCredentialId?: string | undefined;
}): AddProviderFlowState {
  return addProviderFlowReducer(
    createInitialAddProviderState(),
    initialActionForAddProviderFlow(input),
  );
}
