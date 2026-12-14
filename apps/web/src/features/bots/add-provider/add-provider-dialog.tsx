import {
  CODING_PLAN_SETUP,
  botIdsUsingCredential,
  codingPlanTarget,
  getCredentialDisplayName,
  getModelProvider,
  type CliSubscriptionKind,
  type CodingPlanReadiness,
  type CredentialBalanceResult,
  type ListedModelProviderId,
  type ModelCredentialSummary,
  type ModelProviderProtocol,
  type ModelSlotConfig,
  type ModelSlotTarget,
  type ProviderProbeErrorCode,
} from "@sigo/model-access/contract";
import {
  addProviderFlowReducer,
  addProviderStepTitle,
  buildAddProviderListGroups,
  buildReplacementModelOptions,
  createInitialAddProviderState,
  effectiveCustomModelId,
  extractCustomEndpointError,
  extractProviderProbeErrorCode,
  type AddProviderFlowState,
  type AddProviderListRow,
  type ReplacementModelOption,
} from "@sigo/model-access/headless";
import { ChevronLeft, X } from "lucide-react";
import { useEffect, useReducer, useRef, useState } from "react";

import { Dialog, DialogContent, DialogTitle, toast } from "../../../ui/index.ts";
import {
  ModelAccessRequestError,
  useCredentialBalance,
  useModelAccessMutations,
} from "../model-access-api.ts";
import { useCodingPlanSignIn } from "../use-coding-plan-sign-in.ts";
import { AddProviderConnectStep } from "./connect-step.tsx";
import { AddProviderConnectedStep } from "./connected-step.tsx";
import { AddProviderCustomStep } from "./custom-step.tsx";
import { AddProviderDisconnectStep } from "./disconnect-step.tsx";
import { AddProviderListStep } from "./list-step.tsx";
import { AddProviderManageStep } from "./manage-step.tsx";
import { ProviderMarkTile } from "./provider-marks.tsx";
import { AddProviderReplaceStep } from "./replace-step.tsx";

export interface AddProviderDialogSurfaceProps {
  readonly state: AddProviderFlowState;
  readonly computerName: string;
  readonly botName?: string | undefined;
  readonly codingPlans: readonly CodingPlanReadiness[];
  readonly credentials: readonly ModelCredentialSummary[];
  readonly updatingModel?: boolean | undefined;
  /** Set false when hosted inside Radix `DialogContent` to avoid nested `role="dialog"`. */
  readonly asDialog?: boolean | undefined;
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
  // Custom endpoint (SIGO-806)
  readonly onCustomBaseUrlChange?: ((baseUrl: string) => void) | undefined;
  readonly onCustomBaseUrlBlur?: (() => void) | undefined;
  readonly onCustomProtocolChange?: ((protocol: ModelProviderProtocol) => void) | undefined;
  readonly onCustomApiKeyChange?: ((apiKey: string) => void) | undefined;
  readonly onCustomPasteApiKeyClick?: (() => void) | undefined;
  readonly onCustomManualModelChange?: ((modelId: string) => void) | undefined;
  readonly onCustomRefreshModels?: (() => void) | undefined;
  readonly onCustomSubmit?: (() => void) | undefined;
  // Credential management props (SIGO-805)
  readonly usedByBotNames?: readonly string[] | undefined;
  readonly balance?: CredentialBalanceResult | undefined;
  readonly balanceLoading?: boolean | undefined;
  readonly rechecking?: boolean | undefined;
  readonly recheckErrorCode?: ProviderProbeErrorCode | null | undefined;
  readonly disconnecting?: boolean | undefined;
  readonly replacementOptions?: readonly ReplacementModelOption[] | undefined;
  readonly now?: number | undefined;
  readonly onOpenDisconnect?: (() => void) | undefined;
  readonly onCheckAgain?: (() => void) | undefined;
  readonly onOpenReplace?: (() => void) | undefined;
  readonly onSelectReplacement?: ((target: ModelSlotTarget) => void) | undefined;
  readonly onConfirmDisconnect?: (() => void) | undefined;
}

function looksLikeHttpsUrl(raw: string): boolean {
  try {
    const parsed = new URL(raw.trim());
    return parsed.protocol === "https:" && parsed.hostname.length > 0;
  } catch {
    return false;
  }
}

const EMPTY_BOT_NAMES: readonly string[] = [];
const EMPTY_BOTS: readonly { readonly id: string; readonly name: string }[] = [];
const EMPTY_REPLACEMENTS: readonly ReplacementModelOption[] = [];
const NOOP = () => undefined;

/**
 * Pure presentation surface of `DeskAddProvider` (520px panel, header, step router).
 * Rendered both inside Radix `<Dialog>` and standalone in the Gallery for visual conformance.
 */
export function AddProviderDialogSurface({
  state,
  computerName,
  botName,
  codingPlans,
  credentials,
  updatingModel,
  asDialog = true,
  onBack,
  onClose,
  onSelectRow,
  onApiKeyChange,
  onPasteClick,
  onClearClick,
  onSwitchProvider,
  onOpenModelPicker,
  onSelectModel,
  onSubmit,
  onChangeConnectedModel,
  onDone,
  onCustomBaseUrlChange = NOOP,
  onCustomBaseUrlBlur = NOOP,
  onCustomProtocolChange = NOOP,
  onCustomApiKeyChange = NOOP,
  onCustomPasteApiKeyClick = NOOP,
  onCustomManualModelChange = NOOP,
  onCustomRefreshModels = NOOP,
  onCustomSubmit = NOOP,
  usedByBotNames = EMPTY_BOT_NAMES,
  balance,
  balanceLoading = false,
  rechecking = false,
  recheckErrorCode = null,
  disconnecting = false,
  replacementOptions = EMPTY_REPLACEMENTS,
  now,
  onOpenDisconnect = NOOP,
  onCheckAgain = NOOP,
  onOpenReplace = NOOP,
  onSelectReplacement = NOOP,
  onConfirmDisconnect = NOOP,
}: AddProviderDialogSurfaceProps) {
  const currentCredential =
    (state.credentialId ? credentials.find((item) => item.id === state.credentialId) : undefined) ??
    (state.connectedCredential?.id === state.credentialId ? state.connectedCredential : undefined);
  const customDisplayName =
    state.connectedCredential?.provider === "custom"
      ? getCredentialDisplayName(state.connectedCredential)
      : currentCredential?.provider === "custom"
        ? getCredentialDisplayName(currentCredential)
        : undefined;
  const title = addProviderStepTitle(state.step, state.providerId, state.mode, customDisplayName);
  const provider = state.providerId ? getModelProvider(state.providerId) : null;
  const isBusy = state.step === "verifying" || state.customVerifying;
  const hasBack = state.step !== "list" && state.step !== "done";
  const hasHeadMark =
    (state.providerId !== null &&
      (state.step === "connect" ||
        state.step === "verifying" ||
        state.step === "failed" ||
        state.step === "done" ||
        state.step === "manage" ||
        state.step === "replace")) ||
    (state.step === "done" && state.connectedCredential?.provider === "custom");
  const groups = buildAddProviderListGroups({ codingPlans, credentials });
  const isReplaceFlow = state.step === "replace" || state.mode === "replace";

  return (
    <section
      {...(asDialog && { role: "dialog", "aria-modal": true, "aria-label": title })}
      data-slot="add-provider-dialog"
      data-step={state.step}
      className="flex max-h-209 w-130 max-w-full flex-col overflow-hidden rounded-panel bg-surface-card text-body text-fg shadow-modal ring-1 ring-line-hair"
    >
      <header className="flex flex-none items-center gap-2 pt-3.5 pr-3.5 pb-1 pl-5">
        {hasBack && (
          <button
            type="button"
            aria-label="Back to providers"
            disabled={isBusy}
            onClick={onBack}
            className="-ml-2 grid size-7 flex-none cursor-pointer place-items-center rounded-capsule border-0 bg-transparent text-fg-muted transition-colors outline-none hover:bg-fill-hover hover:text-fg focus-visible:ring-2 focus-visible:ring-line-focus disabled:cursor-default disabled:opacity-40"
          >
            <ChevronLeft aria-hidden="true" className="size-3.5" />
          </button>
        )}
        {hasHeadMark && state.providerId && provider && (
          <ProviderMarkTile markId={state.providerId} label={provider.displayName} />
        )}
        {hasHeadMark && !state.providerId && state.connectedCredential?.provider === "custom" && (
          <ProviderMarkTile markId="custom" label={customDisplayName ?? "Custom endpoint"} />
        )}
        {asDialog ? (
          <h2 className="m-0 flex-1 text-title font-bold text-fg">{title}</h2>
        ) : (
          <DialogTitle className="m-0 flex-1 text-title font-bold text-fg">{title}</DialogTitle>
        )}
        <button
          type="button"
          aria-label="Close"
          disabled={isBusy}
          onClick={onClose}
          className="grid size-7 flex-none cursor-pointer place-items-center rounded-capsule border-0 bg-transparent text-fg-muted transition-colors outline-none hover:bg-fill-hover hover:text-fg focus-visible:ring-2 focus-visible:ring-line-focus disabled:cursor-default disabled:opacity-40"
        >
          <X aria-hidden="true" className="size-3.5" />
        </button>
      </header>

      <div className="flex min-h-0 flex-1 flex-col gap-3.5 overflow-y-auto px-5 pt-1 pb-5">
        {state.step === "list" && (
          <AddProviderListStep
            computerName={computerName}
            groups={groups}
            onSelectRow={onSelectRow}
          />
        )}

        {(state.step === "connect" ||
          state.step === "verifying" ||
          state.step === "failed" ||
          state.step === "replace") &&
          state.providerId &&
          (isReplaceFlow ? (
            <AddProviderReplaceStep
              state={state}
              providerId={state.providerId}
              computerName={computerName}
              currentKeyLast4={currentCredential?.keyLast4}
              onApiKeyChange={onApiKeyChange}
              onPasteClick={onPasteClick}
              onClearClick={onClearClick}
              onSwitchProvider={onSwitchProvider}
              onOpenModelPicker={onOpenModelPicker}
              onSelectModel={onSelectModel}
              onCancel={onClose}
              onSubmit={onSubmit}
            />
          ) : (
            <AddProviderConnectStep
              state={state}
              providerId={state.providerId}
              computerName={computerName}
              currentKeyLast4={currentCredential?.keyLast4}
              onApiKeyChange={onApiKeyChange}
              onPasteClick={onPasteClick}
              onClearClick={onClearClick}
              onSwitchProvider={onSwitchProvider}
              onOpenModelPicker={onOpenModelPicker}
              onSelectModel={onSelectModel}
              onCancel={onClose}
              onSubmit={onSubmit}
            />
          ))}

        {state.step === "connect-custom" && (
          <AddProviderCustomStep
            state={state}
            computerName={computerName}
            onBaseUrlChange={onCustomBaseUrlChange}
            onBaseUrlBlur={onCustomBaseUrlBlur}
            onProtocolChange={onCustomProtocolChange}
            onApiKeyChange={onCustomApiKeyChange}
            onPasteApiKeyClick={onCustomPasteApiKeyClick}
            onSelectModel={onSelectModel}
            onManualModelChange={onCustomManualModelChange}
            onRefreshModels={onCustomRefreshModels}
            onCancel={onClose}
            onSubmit={onCustomSubmit}
          />
        )}

        {state.step === "done" && (state.providerId || state.connectedCredential) && (
          <AddProviderConnectedStep
            providerId={state.providerId}
            customDisplayName={customDisplayName}
            customModels={state.customDiscoveredModels}
            computerName={computerName}
            botName={botName}
            selectedModelId={
              state.selectedModelId ??
              (state.providerId ? getModelProvider(state.providerId).recommendedModel : "")
            }
            updatingModel={updatingModel}
            onChangeModel={onChangeConnectedModel}
            onDone={onDone}
          />
        )}

        {state.step === "manage" && currentCredential && (
          <AddProviderManageStep
            credential={currentCredential}
            computerName={computerName}
            usedByBotNames={usedByBotNames}
            balance={balance}
            balanceLoading={balanceLoading}
            rechecking={rechecking}
            recheckErrorCode={recheckErrorCode}
            now={now}
            onDisconnect={onOpenDisconnect}
            onCheckAgain={onCheckAgain}
            onReplaceKey={onOpenReplace}
          />
        )}

        {state.step === "disconnect" && state.providerId && provider && (
          <AddProviderDisconnectStep
            providerName={provider.displayName}
            computerName={computerName}
            affectedBotNames={usedByBotNames}
            replacementOptions={replacementOptions}
            selectedTarget={state.replacementTarget}
            disconnecting={disconnecting}
            errorMessage={state.disconnectError}
            onSelectReplacement={onSelectReplacement}
            onCancel={onBack}
            onConfirm={onConfirmDisconnect}
          />
        )}
      </div>
    </section>
  );
}

export interface AddProviderDialogProps {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly environmentId: string;
  readonly computerName: string;
  readonly botId?: string | undefined;
  readonly botName?: string | undefined;
  readonly codingPlans: readonly CodingPlanReadiness[];
  readonly credentials: readonly ModelCredentialSummary[];
  /** Optional initial provider to open directly on the `connect`, `manage`, `replace`, or `disconnect` step. */
  readonly initialProviderId?: ListedModelProviderId | undefined;
  /** Optional initial step when opening the dialog directly on a specific credential flow. */
  readonly initialStep?: "list" | "connect" | "manage" | "replace" | "disconnect" | undefined;
  /** Optional credential ID when opening directly on `manage`, `replace`, or `disconnect`. */
  readonly initialCredentialId?: string | undefined;
  /** Bots on this computer, used to display human Bot names on Manage and Disconnect steps. */
  readonly bots?: readonly { readonly id: string; readonly name: string }[] | undefined;
  /** Saved Bot model selections on this computer, used to compute which Bots use each credential. */
  readonly botModels?: readonly ModelSlotConfig[] | undefined;
  /** Deprecated temporary hook from SIGO-803; `Custom endpoint` now runs inline inside the dialog (SIGO-806). */
  readonly onSelectCustomEndpoint?: (() => void) | undefined;
  /** Optional hook when clicking an already-connected provider. */
  readonly onManageCredential?: ((credential: ModelCredentialSummary) => void) | undefined;
}

function buildInitialDialogState(input: {
  readonly initialProviderId?: ListedModelProviderId | undefined;
  readonly initialStep?: "list" | "connect" | "manage" | "replace" | "disconnect" | undefined;
  readonly initialCredentialId?: string | undefined;
  readonly initialReplacement?: ModelSlotTarget | null | undefined;
}): AddProviderFlowState {
  const base = createInitialAddProviderState();
  if (input.initialProviderId && input.initialCredentialId) {
    if (input.initialStep === "replace") {
      return addProviderFlowReducer(base, {
        type: "open_replace",
        providerId: input.initialProviderId,
        credentialId: input.initialCredentialId,
      });
    }
    if (input.initialStep === "disconnect") {
      return addProviderFlowReducer(base, {
        type: "open_disconnect",
        providerId: input.initialProviderId,
        credentialId: input.initialCredentialId,
        initialReplacement: input.initialReplacement ?? null,
      });
    }
    if (input.initialStep === "manage") {
      return addProviderFlowReducer(base, {
        type: "open_manage",
        providerId: input.initialProviderId,
        credentialId: input.initialCredentialId,
      });
    }
  }
  if (input.initialProviderId) {
    return addProviderFlowReducer(base, {
      type: "select_provider",
      providerId: input.initialProviderId,
    });
  }
  return base;
}

/**
 * Stateful Web/Desktop `Add provider` modal (`DeskAddProvider`, ADR-0070 / Decision 0132).
 * Driven by the shared `@sigo/model-access/headless` step machine and real probe-before-save API.
 */
export function AddProviderDialog({
  open,
  onOpenChange,
  environmentId,
  computerName,
  botId,
  botName,
  codingPlans,
  credentials,
  initialProviderId,
  initialStep,
  initialCredentialId,
  bots = EMPTY_BOTS,
  botModels,
  onManageCredential,
}: AddProviderDialogProps) {
  const {
    connectCredential,
    discoverCustomModels,
    connectCustomEndpoint,
    replaceCredential,
    recheckCredential,
    disconnectCredential,
    updateSlots,
  } = useModelAccessMutations(environmentId);
  const signIn = useCodingPlanSignIn(environmentId);
  const discoverySeqRef = useRef(0);
  const [recheckError, setRecheckError] = useState<{
    readonly credentialId: string;
    readonly errorCode: ProviderProbeErrorCode;
  } | null>(null);

  const [state, dispatch] = useReducer(addProviderFlowReducer, undefined, () =>
    buildInitialDialogState({ initialProviderId, initialStep, initialCredentialId }),
  );

  useEffect(() => {
    if (!open) return;
    discoverySeqRef.current += 1;
    if (initialProviderId && initialCredentialId && initialStep === "replace") {
      dispatch({
        type: "open_replace",
        providerId: initialProviderId,
        credentialId: initialCredentialId,
      });
    } else if (initialProviderId && initialCredentialId && initialStep === "disconnect") {
      dispatch({
        type: "open_disconnect",
        providerId: initialProviderId,
        credentialId: initialCredentialId,
      });
    } else if (initialProviderId && initialCredentialId && initialStep === "manage") {
      dispatch({
        type: "open_manage",
        providerId: initialProviderId,
        credentialId: initialCredentialId,
      });
    } else if (initialProviderId) {
      dispatch({ type: "select_provider", providerId: initialProviderId });
    } else {
      dispatch({ type: "reset" });
    }
  }, [open, initialProviderId, initialStep, initialCredentialId]);

  const recheckErrorCode =
    open && state.step === "manage" && recheckError?.credentialId === state.credentialId
      ? recheckError.errorCode
      : null;

  const currentCredential =
    (state.credentialId ? credentials.find((item) => item.id === state.credentialId) : undefined) ??
    (state.connectedCredential?.id === state.credentialId ? state.connectedCredential : undefined);
  const supportsBalance =
    currentCredential !== undefined && getModelProvider(currentCredential.provider).supportsBalance;
  const balanceQuery = useCredentialBalance(
    environmentId,
    currentCredential?.id ?? "",
    open && state.step === "manage" && supportsBalance && Boolean(currentCredential?.id),
  );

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

  const isBusy = state.step === "verifying" || state.customVerifying;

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

  function handleClose() {
    if (isBusy) return;
    onOpenChange(false);
  }

  function handleSelectCodingPlan(codingPlan: CliSubscriptionKind, plan?: CodingPlanReadiness) {
    if (plan?.readiness.state === "sign_in_required") {
      signIn.start(codingPlan);
      onOpenChange(false);
      return;
    }
    if (plan?.readiness.state === "not_found") {
      window.open(CODING_PLAN_SETUP[codingPlan].installGuideUrl, "_blank", "noreferrer");
      return;
    }
    if (botId) {
      updateSlots.mutate(
        { botId, brain: codingPlanTarget(codingPlan) },
        {
          onSuccess: () => onOpenChange(false),
          onError: () => toast.error("Could not switch the Bot model."),
        },
      );
      return;
    }
    onOpenChange(false);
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

  async function handlePasteClick() {
    try {
      const text = await navigator.clipboard?.readText();
      if (text && text.trim().length > 0) {
        dispatch({ type: "set_api_key", apiKey: text.trim() });
      }
    } catch {
      // Clipboard read can be denied in non-secure contexts; user can paste directly into the field.
    }
  }

  async function handleCustomPasteClick() {
    try {
      const text = await navigator.clipboard?.readText();
      if (text && text.trim().length > 0) {
        const nextKey = text.trim();
        dispatch({ type: "set_custom_api_key", apiKey: nextKey });
        runCustomDiscovery(state.customBaseUrl, state.customProtocol, nextKey);
      }
    } catch {
      // Clipboard read can be denied in non-secure contexts; user can paste directly into the field.
    }
  }

  function handleCustomSubmit() {
    const baseUrl = state.customBaseUrl.trim();
    const modelId = effectiveCustomModelId(state);
    if (!baseUrl || !modelId) return;
    const apiKey = state.customApiKey.trim();
    dispatch({ type: "custom_submit_start" });
    connectCustomEndpoint.mutate(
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

  function handleSubmit() {
    if (!state.providerId) return;
    const providerId = state.providerId;
    const apiKey = state.apiKey.trim();
    const modelId = state.selectedModelId ?? getModelProvider(providerId).recommendedModel;
    dispatch({ type: "submit_start" });

    if (state.mode === "replace" && state.credentialId) {
      replaceCredential.mutate(
        {
          credentialId: state.credentialId,
          apiKey,
          modelId,
        },
        {
          onSuccess(response) {
            setRecheckError(null);
            dispatch({
              type: "submit_success",
              credential: response.credential,
            });
          },
          onError(error) {
            dispatch({
              type: "submit_failure",
              errorCode: extractProviderProbeErrorCode(error),
            });
          },
        },
      );
      return;
    }

    connectCredential.mutate(
      {
        provider: providerId,
        apiKey,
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
          dispatch({
            type: "submit_failure",
            errorCode: extractProviderProbeErrorCode(error),
          });
        },
      },
    );
  }

  function handleCheckAgain() {
    if (!state.credentialId) return;
    const targetCredentialId = state.credentialId;
    setRecheckError(null);
    recheckCredential.mutate(
      { credentialId: targetCredentialId },
      {
        onSuccess(response) {
          if (response.ok) {
            setRecheckError(null);
          } else {
            setRecheckError({
              credentialId: targetCredentialId,
              errorCode: response.errorCode ?? "network_error",
            });
          }
        },
        onError(error) {
          setRecheckError({
            credentialId: targetCredentialId,
            errorCode: extractProviderProbeErrorCode(error),
          });
        },
      },
    );
  }

  function handleOpenReplace() {
    if (!state.providerId || !state.credentialId) return;
    setRecheckError(null);
    dispatch({
      type: "open_replace",
      providerId: state.providerId,
      credentialId: state.credentialId,
    });
  }

  function handleOpenDisconnect() {
    if (!state.providerId || !state.credentialId) return;
    const defaultReplacement = replacementOptions[0]?.target ?? null;
    dispatch({
      type: "open_disconnect",
      providerId: state.providerId,
      credentialId: state.credentialId,
      initialReplacement: defaultReplacement,
    });
  }

  function handleConfirmDisconnect() {
    if (!state.credentialId) return;
    const replacement = usedByBotNames.length > 0 ? state.replacementTarget : null;
    disconnectCredential.mutate(
      {
        credentialId: state.credentialId,
        ...(replacement !== null && { replacement }),
      },
      {
        onSuccess() {
          onOpenChange(false);
        },
        onError(error) {
          const message =
            error instanceof ModelAccessRequestError
              ? error.message
              : "Could not disconnect this credential.";
          dispatch({ type: "disconnect_failure", message });
        },
      },
    );
  }

  function handleChangeConnectedModel(modelId: string) {
    dispatch({ type: "select_model", modelId });
    const cred = state.connectedCredential;
    if (!botId || !cred) return;
    updateSlots.mutate(
      {
        botId,
        brain: {
          mode: cred.mode,
          provider: cred.provider,
          modelId,
          credentialId: cred.id,
        },
      },
      { onError: () => toast.error("Could not change the Bot model.") },
    );
  }

  return (
    <Dialog open={open} onOpenChange={(next) => (next ? onOpenChange(true) : handleClose())}>
      <DialogContent
        showCloseButton={false}
        aria-describedby={undefined}
        onEscapeKeyDown={(event) => {
          if (isBusy) event.preventDefault();
        }}
        onInteractOutside={(event) => {
          if (isBusy) event.preventDefault();
        }}
        className="gap-0 overflow-hidden bg-transparent p-0 shadow-none sm:max-w-130"
      >
        <AddProviderDialogSurface
          asDialog={false}
          state={state}
          computerName={computerName}
          botName={botName}
          codingPlans={codingPlans}
          credentials={credentials}
          updatingModel={updateSlots.isPending}
          onBack={() => dispatch({ type: "back" })}
          onClose={handleClose}
          onSelectRow={handleSelectRow}
          onApiKeyChange={(apiKey) => dispatch({ type: "set_api_key", apiKey })}
          onPasteClick={() => void handlePasteClick()}
          onClearClick={() => dispatch({ type: "clear_api_key" })}
          onSwitchProvider={() => dispatch({ type: "switch_to_detected_provider" })}
          onOpenModelPicker={() => dispatch({ type: "open_model_picker" })}
          onSelectModel={(modelId) => dispatch({ type: "select_model", modelId })}
          onSubmit={handleSubmit}
          onChangeConnectedModel={handleChangeConnectedModel}
          onDone={() => onOpenChange(false)}
          onCustomBaseUrlChange={(baseUrl) => dispatch({ type: "set_custom_base_url", baseUrl })}
          onCustomBaseUrlBlur={() =>
            runCustomDiscovery(state.customBaseUrl, state.customProtocol, state.customApiKey)
          }
          onCustomProtocolChange={(protocol) => {
            dispatch({ type: "set_custom_protocol", protocol });
            runCustomDiscovery(state.customBaseUrl, protocol, state.customApiKey);
          }}
          onCustomApiKeyChange={(apiKey) => dispatch({ type: "set_custom_api_key", apiKey })}
          onCustomPasteApiKeyClick={() => void handleCustomPasteClick()}
          onCustomManualModelChange={(modelId) =>
            dispatch({ type: "set_custom_manual_model_id", modelId })
          }
          onCustomRefreshModels={() =>
            runCustomDiscovery(state.customBaseUrl, state.customProtocol, state.customApiKey)
          }
          onCustomSubmit={handleCustomSubmit}
          usedByBotNames={usedByBotNames}
          balance={balanceQuery.data}
          balanceLoading={balanceQuery.isPending && supportsBalance}
          rechecking={recheckCredential.isPending}
          recheckErrorCode={recheckErrorCode}
          disconnecting={disconnectCredential.isPending}
          replacementOptions={replacementOptions}
          onOpenDisconnect={handleOpenDisconnect}
          onCheckAgain={handleCheckAgain}
          onOpenReplace={handleOpenReplace}
          onSelectReplacement={(target) => dispatch({ type: "set_replacement_target", target })}
          onConfirmDisconnect={handleConfirmDisconnect}
        />
      </DialogContent>
    </Dialog>
  );
}
