import {
  getCredentialDisplayName,
  getModelProvider,
  type ByokProviderId,
  type CodingPlanReadiness,
  type ModelCredentialSummary,
  type ModelSlotConfig,
} from "@sigo/model-access/contract";
import {
  addProviderStepTitle,
  buildAddProviderListGroups,
  useAddProviderFlow,
  type AddProviderCustomActions,
  type AddProviderFlowState,
  type AddProviderInitialStep,
  type AddProviderManageActions,
  type AddProviderManageState,
  type AddProviderSurfaceActions,
} from "@sigo/model-access/headless";
import { ChevronLeft, X } from "lucide-react";

import { Dialog, DialogContent, DialogTitle, thinScrollPointer, toast } from "../../../ui/index.ts";
import { useCredentialBalance, useModelAccessMutations } from "../model-access-api.ts";
import { useCodingPlanSignIn } from "../use-coding-plan-sign-in.ts";
import { AddProviderConnectStep } from "./connect-step.tsx";
import { AddProviderConnectedStep } from "./connected-step.tsx";
import { AddProviderCustomStep } from "./custom-step.tsx";
import { AddProviderDisconnectStep } from "./disconnect-step.tsx";
import { AddProviderListStep } from "./list-step.tsx";
import { AddProviderManageStep } from "./manage-step.tsx";
import { ProviderMarkTile } from "./provider-marks.tsx";

export interface AddProviderDialogSurfaceProps {
  readonly state: AddProviderFlowState;
  readonly computerName: string;
  readonly botName?: string | undefined;
  readonly customEndpoints?: boolean | undefined;
  readonly codingPlans: readonly CodingPlanReadiness[];
  readonly credentials: readonly ModelCredentialSummary[];
  readonly updatingModel?: boolean | undefined;
  /** Set false when hosted inside Radix `DialogContent` to avoid nested `role="dialog"`. */
  readonly asDialog?: boolean | undefined;
  readonly actions: AddProviderSurfaceActions;
  readonly customActions?: AddProviderCustomActions | undefined;
  readonly manage?: Partial<AddProviderManageState> | undefined;
  readonly manageActions?: Partial<AddProviderManageActions> | undefined;
}

const EMPTY_BOT_NAMES: readonly string[] = [];
const NOOP = () => undefined;

/**
 * Pure presentation surface of `DeskAddProvider` (520px panel, header, step router).
 * Rendered both inside Radix `<Dialog>` and standalone in the Gallery for visual conformance.
 */
export function AddProviderDialogSurface({
  state,
  computerName,
  botName,
  customEndpoints = true,
  codingPlans,
  credentials,
  updatingModel,
  asDialog = true,
  actions,
  customActions,
  manage,
  manageActions,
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
  const providerDisplayName =
    state.providerId === "custom"
      ? (customDisplayName ?? "Custom endpoint")
      : (provider?.displayName ?? customDisplayName ?? "Custom endpoint");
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
  const groups = buildAddProviderListGroups({ codingPlans, credentials }).filter(
    ({ id }) => customEndpoints || id !== "self_hosted",
  );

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
            onClick={actions.onBack}
            className="-ml-2 grid size-7 flex-none cursor-pointer place-items-center rounded-capsule border-0 bg-transparent text-fg-muted transition-colors outline-none hover:bg-fill-hover hover:text-fg focus-visible:ring-2 focus-visible:ring-line-focus disabled:cursor-default disabled:opacity-40"
          >
            <ChevronLeft aria-hidden="true" className="size-3.5" />
          </button>
        )}
        {hasHeadMark && state.providerId && (
          <ProviderMarkTile markId={state.providerId} label={providerDisplayName} />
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
          onClick={actions.onClose}
          className="grid size-7 flex-none cursor-pointer place-items-center rounded-capsule border-0 bg-transparent text-fg-muted transition-colors outline-none hover:bg-fill-hover hover:text-fg focus-visible:ring-2 focus-visible:ring-line-focus disabled:cursor-default disabled:opacity-40"
        >
          <X aria-hidden="true" className="size-3.5" />
        </button>
      </header>

      <div
        {...thinScrollPointer}
        className="thin-scroll flex min-h-0 flex-1 flex-col gap-3.5 overflow-y-auto px-5 pt-1 pb-5"
      >
        {state.step === "list" && (
          <AddProviderListStep
            computerName={computerName}
            groups={groups}
            onSelectRow={actions.onSelectRow}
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
              customDisplayName={customDisplayName}
              customBaseUrl={currentCredential?.baseUrl}
              currentKeyLast4={currentCredential?.keyLast4}
              onApiKeyChange={actions.onApiKeyChange}
              onPasteClick={actions.onPasteClick}
              onClearClick={actions.onClearClick}
              onSwitchProvider={actions.onSwitchProvider}
              onOpenModelPicker={actions.onOpenModelPicker}
              onSelectModel={actions.onSelectModel}
              onCancel={actions.onClose}
              onSubmit={actions.onSubmit}
            />
          )}

        {state.step === "connect-custom" && (
          <AddProviderCustomStep
            state={state}
            computerName={computerName}
            onBaseUrlChange={customActions?.onBaseUrlChange ?? NOOP}
            onBaseUrlBlur={customActions?.onBaseUrlBlur ?? NOOP}
            onProtocolChange={customActions?.onProtocolChange ?? NOOP}
            onApiKeyChange={customActions?.onApiKeyChange ?? NOOP}
            onPasteApiKeyClick={customActions?.onPasteApiKeyClick ?? NOOP}
            onSelectModel={actions.onSelectModel}
            onManualModelChange={customActions?.onManualModelChange ?? NOOP}
            onRefreshModels={customActions?.onRefreshModels ?? NOOP}
            onCancel={actions.onClose}
            onSubmit={customActions?.onSubmit ?? NOOP}
          />
        )}

        {state.step === "done" && (state.providerId || state.connectedCredential) && (
          <AddProviderConnectedStep
            providerId={state.providerId === "custom" ? null : state.providerId}
            customDisplayName={customDisplayName}
            customModels={state.customDiscoveredModels}
            computerName={computerName}
            botName={botName}
            selectedModelId={
              state.selectedModelId ??
              (state.providerId && state.providerId !== "custom"
                ? getModelProvider(state.providerId).recommendedModel
                : "")
            }
            updatingModel={updatingModel}
            onChangeModel={actions.onChangeConnectedModel}
            onDone={actions.onDone}
          />
        )}

        {state.step === "manage" && currentCredential && (
          <AddProviderManageStep
            credential={currentCredential}
            computerName={computerName}
            usedByBotNames={manage?.usedByBotNames ?? EMPTY_BOT_NAMES}
            balance={manage?.balance}
            balanceLoading={manage?.balanceLoading ?? false}
            rechecking={manage?.rechecking ?? false}
            recheckErrorCode={manage?.recheckErrorCode ?? null}
            now={manage?.now}
            onDisconnect={manageActions?.onOpenDisconnect ?? NOOP}
            onCheckAgain={manageActions?.onCheckAgain ?? NOOP}
            onReplaceKey={manageActions?.onOpenReplace ?? NOOP}
          />
        )}

        {state.step === "disconnect" && state.providerId && (
          <AddProviderDisconnectStep
            providerName={providerDisplayName}
            computerName={computerName}
            affectedBotNames={manage?.usedByBotNames ?? EMPTY_BOT_NAMES}
            replacementOptions={manage?.replacementOptions ?? []}
            selectedTarget={state.replacementTarget}
            disconnecting={manage?.disconnecting ?? false}
            errorMessage={state.disconnectError}
            onSelectReplacement={manageActions?.onSelectReplacement ?? NOOP}
            onCancel={actions.onBack}
            onConfirm={manageActions?.onConfirmDisconnect ?? NOOP}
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
  /** False where nobody can say which model of a custom endpoint to use: the Bot does not exist yet. */
  readonly customEndpoints?: boolean | undefined;
  readonly codingPlans: readonly CodingPlanReadiness[];
  readonly credentials: readonly ModelCredentialSummary[];
  /** Optional initial provider to open directly on `connect`, `manage`, `replace`, or `disconnect`. */
  readonly initialProviderId?: ByokProviderId | undefined;
  /** Optional initial step when opening the dialog directly on a specific credential flow. */
  readonly initialStep?: AddProviderInitialStep | undefined;
  /** Optional credential ID when opening directly on `manage`, `replace`, or `disconnect`. */
  readonly initialCredentialId?: string | undefined;
  /** Bots on this computer, used to display human Bot names on Manage and Disconnect steps. */
  readonly bots?: readonly { readonly id: string; readonly name: string }[] | undefined;
  /** Saved Bot model selections on this computer, used to compute which Bots use each credential. */
  readonly botModels?: readonly ModelSlotConfig[] | undefined;
  /** Optional hook when clicking an already-connected provider. */
  readonly onManageCredential?: ((credential: ModelCredentialSummary) => void) | undefined;
}

/**
 * Stateful Web/Desktop `Add provider` modal (`DeskAddProvider`, ADR-0070 / Decision 0132).
 * Driven by the shared `@sigo/model-access/headless` controller hook and probe-before-save API.
 */
export function AddProviderDialog({
  open,
  onOpenChange,
  environmentId,
  computerName,
  botId,
  botName,
  customEndpoints = true,
  codingPlans,
  credentials,
  initialProviderId,
  initialStep,
  initialCredentialId,
  bots,
  botModels,
  onManageCredential,
}: AddProviderDialogProps) {
  const mutations = useModelAccessMutations(environmentId);
  const signIn = useCodingPlanSignIn(environmentId);

  const flow = useAddProviderFlow({
    open,
    mutations,
    botId,
    codingPlans,
    credentials,
    bots,
    botModels,
    initialStep,
    initialProviderId,
    initialCredentialId,
    readClipboardText: () => navigator.clipboard?.readText() ?? Promise.resolve(undefined),
    onClose: () => onOpenChange(false),
    onOpenExternalUrl: (url) => window.open(url, "_blank", "noreferrer"),
    onStartCodingPlanSignIn: (codingPlan) => {
      signIn.start(codingPlan);
      onOpenChange(false);
    },
    onNotifyError: (message) => toast.error(message),
    onManageCredential,
  });

  const balanceQuery = useCredentialBalance(
    environmentId,
    flow.balanceTarget.credentialId,
    flow.balanceTarget.enabled,
  );

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => (next ? onOpenChange(true) : flow.actions.onClose())}
    >
      <DialogContent
        showCloseButton={false}
        aria-describedby={undefined}
        onEscapeKeyDown={(event) => {
          if (flow.isBusy) event.preventDefault();
        }}
        onInteractOutside={(event) => {
          if (flow.isBusy) event.preventDefault();
        }}
        className="gap-0 overflow-hidden bg-transparent p-0 shadow-none sm:max-w-130"
      >
        <AddProviderDialogSurface
          asDialog={false}
          state={flow.state}
          computerName={computerName}
          botName={botName}
          customEndpoints={customEndpoints}
          codingPlans={codingPlans}
          credentials={credentials}
          updatingModel={flow.updatingModel}
          actions={flow.actions}
          customActions={flow.customActions}
          manage={{
            ...flow.manage,
            balance: balanceQuery.data,
            balanceLoading: balanceQuery.isPending && flow.balanceTarget.supportsBalance,
          }}
          manageActions={flow.manageActions}
        />
      </DialogContent>
    </Dialog>
  );
}
