import {
  CODING_PLAN_SETUP,
  codingPlanTarget,
  getModelProvider,
  type CliSubscriptionKind,
  type CodingPlanReadiness,
  type ListedModelProviderId,
  type ModelCredentialSummary,
  type ModelProviderProtocol,
} from "@sigo/model-access/contract";
import {
  addProviderFlowReducer,
  addProviderStepTitle,
  buildAddProviderListGroups,
  createInitialAddProviderState,
  effectiveCustomModelId,
  extractCustomEndpointError,
  extractProviderProbeErrorCode,
  type AddProviderFlowState,
  type AddProviderListRow,
} from "@sigo/model-access/headless";
import { ChevronLeft, X } from "lucide-react";
import { useEffect, useReducer, useRef } from "react";

import { Dialog, DialogContent, DialogTitle, toast } from "../../../ui/index.ts";
import { useModelAccessMutations } from "../model-access-api.ts";
import { useCodingPlanSignIn } from "../use-coding-plan-sign-in.ts";
import { AddProviderConnectStep } from "./connect-step.tsx";
import { AddProviderConnectedStep } from "./connected-step.tsx";
import { AddProviderCustomStep } from "./custom-step.tsx";
import { AddProviderListStep } from "./list-step.tsx";
import { ProviderMarkTile } from "./provider-marks.tsx";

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
}

const noop = () => undefined;

function looksLikeHttpsUrl(raw: string): boolean {
  try {
    const parsed = new URL(raw.trim());
    return parsed.protocol === "https:" && parsed.hostname.length > 0;
  } catch {
    return false;
  }
}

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
  onCustomBaseUrlChange = noop,
  onCustomBaseUrlBlur = noop,
  onCustomProtocolChange = noop,
  onCustomApiKeyChange = noop,
  onCustomPasteApiKeyClick = noop,
  onCustomManualModelChange = noop,
  onCustomRefreshModels = noop,
  onCustomSubmit = noop,
}: AddProviderDialogSurfaceProps) {
  const customDisplayName =
    state.connectedCredential?.provider === "custom" ? state.connectedCredential.label : undefined;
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
  const currentCredential = state.credentialId
    ? credentials.find((item) => item.id === state.credentialId)
    : undefined;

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
          state.providerId && (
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
          )}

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
              (state.providerId
                ? getModelProvider(state.providerId).recommendedModel
                : (state.connectedCredential?.modelId ?? ""))
            }
            updatingModel={updatingModel}
            onChangeModel={onChangeConnectedModel}
            onDone={onDone}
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
  /** Optional initial provider to open directly on the `connect` step. */
  readonly initialProviderId?: ListedModelProviderId | undefined;
  /** Deprecated temporary hook from SIGO-803; `Custom endpoint` now runs inline inside the dialog (SIGO-806). */
  readonly onSelectCustomEndpoint?: (() => void) | undefined;
  /** Optional hook when clicking an already-connected provider (for SIGO-805 `manage` step). */
  readonly onManageCredential?: ((credential: ModelCredentialSummary) => void) | undefined;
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
  onManageCredential,
}: AddProviderDialogProps) {
  const { connectCredential, discoverCustomModels, connectCustomEndpoint, updateSlots } =
    useModelAccessMutations(environmentId);
  const signIn = useCodingPlanSignIn(environmentId);
  const discoverySeqRef = useRef(0);

  const [state, dispatch] = useReducer(addProviderFlowReducer, undefined, () =>
    initialProviderId
      ? addProviderFlowReducer(createInitialAddProviderState(), {
          type: "select_provider",
          providerId: initialProviderId,
        })
      : createInitialAddProviderState(),
  );

  useEffect(() => {
    if (!open) return;
    discoverySeqRef.current += 1;
    if (initialProviderId) {
      dispatch({ type: "select_provider", providerId: initialProviderId });
    } else {
      dispatch({ type: "reset" });
    }
  }, [open, initialProviderId]);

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
      if (botId) {
        updateSlots.mutate(
          {
            botId,
            brain: {
              mode: row.credential.mode,
              provider: row.credential.provider,
              modelId: row.credential.modelId || getModelProvider(row.id).recommendedModel,
              credentialId: row.credential.id,
            },
          },
          {
            onSuccess: () => onOpenChange(false),
            onError: () => toast.error("Could not switch the Bot model."),
          },
        );
        return;
      }
      toast.info(`${row.name} is already connected on ${computerName}.`);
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
        />
      </DialogContent>
    </Dialog>
  );
}
