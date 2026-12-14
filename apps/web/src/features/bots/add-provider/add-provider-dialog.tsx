import {
  CODING_PLAN_SETUP,
  codingPlanTarget,
  getModelProvider,
  type CliSubscriptionKind,
  type CodingPlanReadiness,
  type ListedModelProviderId,
  type ModelCredentialSummary,
} from "@sigo/model-access/contract";
import {
  addProviderFlowReducer,
  addProviderStepTitle,
  buildAddProviderListGroups,
  createInitialAddProviderState,
  extractProviderProbeErrorCode,
  type AddProviderFlowState,
  type AddProviderListRow,
} from "@sigo/model-access/headless";
import { ChevronLeft, X } from "lucide-react";
import { useEffect, useReducer } from "react";

import { Dialog, DialogContent, DialogTitle, toast } from "../../../ui/index.ts";
import { useModelAccessMutations } from "../model-access-api.ts";
import { useCodingPlanSignIn } from "../use-coding-plan-sign-in.ts";
import { AddProviderConnectStep } from "./connect-step.tsx";
import { AddProviderConnectedStep } from "./connected-step.tsx";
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
}: AddProviderDialogSurfaceProps) {
  const title = addProviderStepTitle(state.step, state.providerId, state.mode);
  const provider = state.providerId ? getModelProvider(state.providerId) : null;
  const hasBack = state.step !== "list" && state.step !== "done";
  const hasHeadMark =
    state.providerId !== null &&
    (state.step === "connect" ||
      state.step === "verifying" ||
      state.step === "failed" ||
      state.step === "done" ||
      state.step === "manage" ||
      state.step === "replace");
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
            disabled={state.step === "verifying"}
            onClick={onBack}
            className="-ml-2 grid size-7 flex-none cursor-pointer place-items-center rounded-capsule border-0 bg-transparent text-fg-muted transition-colors outline-none hover:bg-fill-hover hover:text-fg focus-visible:ring-2 focus-visible:ring-line-focus disabled:cursor-default disabled:opacity-40"
          >
            <ChevronLeft aria-hidden="true" className="size-3.5" />
          </button>
        )}
        {hasHeadMark && state.providerId && provider && (
          <ProviderMarkTile markId={state.providerId} label={provider.displayName} />
        )}
        {asDialog ? (
          <h2 className="m-0 flex-1 text-title font-bold text-fg">{title}</h2>
        ) : (
          <DialogTitle className="m-0 flex-1 text-title font-bold text-fg">{title}</DialogTitle>
        )}
        <button
          type="button"
          aria-label="Close"
          disabled={state.step === "verifying"}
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

        {state.step === "done" && state.providerId && (
          <AddProviderConnectedStep
            providerId={state.providerId}
            computerName={computerName}
            botName={botName}
            selectedModelId={
              state.selectedModelId ?? getModelProvider(state.providerId).recommendedModel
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
  /** Optional hook for `Custom endpoint` until SIGO-806 mounts `connect-custom` inside the dialog. */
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
  onSelectCustomEndpoint,
  onManageCredential,
}: AddProviderDialogProps) {
  const { connectCredential, updateSlots } = useModelAccessMutations(environmentId);
  const signIn = useCodingPlanSignIn(environmentId);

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
    if (initialProviderId) {
      dispatch({ type: "select_provider", providerId: initialProviderId });
    } else {
      dispatch({ type: "reset" });
    }
  }, [open, initialProviderId]);

  function handleClose() {
    if (state.step === "verifying") return;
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
      if (onSelectCustomEndpoint) {
        onOpenChange(false);
        onSelectCustomEndpoint();
      } else {
        dispatch({ type: "select_custom" });
      }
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
          if (state.step === "verifying") event.preventDefault();
        }}
        onInteractOutside={(event) => {
          if (state.step === "verifying") event.preventDefault();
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
        />
      </DialogContent>
    </Dialog>
  );
}
