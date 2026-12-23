import {
  CODING_PLAN_SETUP,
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
  credentialBalanceQueryOptions,
  useAddProviderFlow,
  useModelAccessMutations,
  type AddProviderCustomActions,
  type AddProviderFlowState,
  type AddProviderInitialStep,
  type AddProviderManageActions,
  type AddProviderManageState,
  type AddProviderSurfaceActions,
} from "@sigo/model-access/headless";
import type { TerminalReference } from "@sigo/terminals/contract";
import { useQuery } from "@tanstack/react-query";
import * as Clipboard from "expo-clipboard";
import { Alert, Pressable, ScrollView, StyleSheet, Text, View } from "react-native";

import { relayConnectionFor } from "../../environment/relay.ts";
import { openLink } from "../../platform/open-link.ts";
import { useThemeColors } from "../../platform/theme/useThemeColors.ts";
import { Icon, Sheet, SheetScrollView, type SheetController } from "../../ui/index.ts";
import { AddProviderConnectStep } from "./connect-step.tsx";
import { AddProviderConnectedStep } from "./connected-step.tsx";
import { AddProviderCustomStep } from "./custom-step.tsx";
import { AddProviderDisconnectStep } from "./disconnect-step.tsx";
import { AddProviderListStep } from "./list-step.tsx";
import { AddProviderManageStep } from "./manage-step.tsx";

export type { AddProviderInitialStep };

const EMPTY_BOT_NAMES: readonly string[] = [];
const NOOP = () => undefined;

/** Reads the key to paste. The flow ignores an empty result, so the reason is given here. */
async function readClipboardText(): Promise<string> {
  try {
    const text = await Clipboard.getStringAsync();
    if (!text.trim()) Alert.alert("Nothing to paste", "Copy the API key first.");
    return text;
  } catch {
    Alert.alert("Could not read the clipboard", "Paste into the field instead.");
    return "";
  }
}

export interface AddProviderSheetSurfaceProps {
  readonly state: AddProviderFlowState;
  readonly computerName: string;
  readonly botName?: string | undefined;
  readonly codingPlans: readonly CodingPlanReadiness[];
  readonly credentials: readonly ModelCredentialSummary[];
  readonly updatingModel?: boolean | undefined;
  /** True when hosted inside `<Sheet>` so scrollables register with the native sheet detent. */
  readonly inSheet?: boolean | undefined;
  /** Render the top grabber pill (used in standalone Gallery captures). */
  readonly showGrabber?: boolean | undefined;
  readonly actions: AddProviderSurfaceActions;
  readonly customActions?: AddProviderCustomActions | undefined;
  readonly manage?: Partial<AddProviderManageState> | undefined;
  readonly manageActions?: Partial<AddProviderManageActions> | undefined;
}

/**
 * Pure presentation surface of `IOSAddProvider` (header, step router, grouped surface).
 * Rendered both inside native `<Sheet>` and standalone in Mobile Gallery for visual conformance.
 */
export function AddProviderSheetSurface({
  state,
  computerName,
  botName,
  codingPlans,
  credentials,
  updatingModel = false,
  inSheet = false,
  showGrabber = false,
  actions,
  customActions,
  manage,
  manageActions,
}: AddProviderSheetSurfaceProps) {
  const colors = useThemeColors();
  const currentCredential =
    (state.connectedCredential?.id === state.credentialId
      ? state.connectedCredential
      : undefined) ??
    (state.credentialId ? credentials.find((item) => item.id === state.credentialId) : undefined);
  const customDisplayName =
    state.connectedCredential?.provider === "custom"
      ? getCredentialDisplayName(state.connectedCredential)
      : currentCredential?.provider === "custom"
        ? getCredentialDisplayName(currentCredential)
        : undefined;
  const providerDisplayName =
    state.providerId && state.providerId !== "custom"
      ? getModelProvider(state.providerId).displayName
      : (customDisplayName ?? "Custom endpoint");
  const title =
    state.step === "replace" || (state.mode === "replace" && state.step !== "manage")
      ? "Replace key"
      : addProviderStepTitle(state.step, state.providerId, state.mode, customDisplayName);
  const hasBack = state.step !== "list" && state.step !== "done";
  const isBusy = state.step === "verifying" || state.customVerifying;
  const groups = buildAddProviderListGroups({ codingPlans, credentials });

  const Container = inSheet ? SheetScrollView : ScrollView;

  return (
    <View testID="add-provider-surface" className="flex-1 bg-surface-grouped">
      {showGrabber && (
        <View className="items-center pt-1.5">
          <View style={styles.grabber} className="rounded-full bg-fill-strong" />
        </View>
      )}
      <View style={styles.header} className="flex-row items-center gap-2.5 px-4 pt-3">
        {hasBack ? (
          <Pressable
            testID="add-provider-back"
            accessibilityRole="button"
            accessibilityLabel="Back to providers"
            accessibilityState={{ disabled: isBusy }}
            disabled={isBusy}
            onPress={actions.onBack}
            style={[styles.circleButton, isBusy && styles.dimmed]}
            className="items-center justify-center rounded-full bg-fill-key"
          >
            <Icon accessible={false} name="chevron-back" size={18} color={colors.fg} />
          </Pressable>
        ) : (
          <Pressable
            testID="add-provider-close"
            accessibilityRole="button"
            accessibilityLabel="Close"
            accessibilityState={{ disabled: isBusy }}
            disabled={isBusy}
            onPress={actions.onClose}
            style={[styles.circleButton, isBusy && styles.dimmed]}
            className="items-center justify-center rounded-full bg-fill-key"
          >
            <Icon accessible={false} name="close" size={16} color={colors.fg} />
          </Pressable>
        )}
        <Text
          accessibilityRole="header"
          numberOfLines={1}
          className="min-w-0 flex-1 text-center text-title font-semibold text-fg"
        >
          {title}
        </Text>
        <View style={styles.headerSpacer} />
      </View>

      <Container
        style={styles.bodyScroll}
        contentContainerStyle={styles.bodyContent}
        keyboardShouldPersistTaps="handled"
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
      </Container>
    </View>
  );
}

export interface AddProviderSheetProps {
  readonly controller: SheetController<void>;
  readonly service: URL;
  readonly environmentId: string;
  readonly computerName: string;
  readonly botId?: string | undefined;
  readonly botName?: string | undefined;
  readonly codingPlans: readonly CodingPlanReadiness[];
  readonly credentials: readonly ModelCredentialSummary[];
  /** Bots on this computer, used to show human Bot names on Manage and Disconnect steps. */
  readonly bots?: readonly { readonly id: string; readonly name: string }[] | undefined;
  /** Saved Bot model selections on this computer, used to compute which Bots use each credential. */
  readonly botModels?: readonly ModelSlotConfig[] | undefined;
  /** Optional initial step when opening directly into a specific flow (`manage`, `replace`, `disconnect`, `connect-custom`). */
  readonly initialStep?: AddProviderInitialStep | undefined;
  /** Optional initial provider to open directly on `connect`, `manage`, `replace`, or `disconnect`. */
  readonly initialProviderId?: ByokProviderId | undefined;
  /** Optional credential ID when opening directly on `manage`, `replace`, or `disconnect`. */
  readonly initialCredentialId?: string | undefined;
  /** Optional monotonic token incremented by callers so reopening with the same target always resets flow state. */
  readonly requestKey?: number | string | undefined;
  /** Opens a sign-in terminal on the Bot's computer when selecting a coding plan that needs sign-in. */
  readonly onOpenTerminal?: ((reference: TerminalReference, title?: string) => void) | undefined;
  /** Optional hook overriding the default inline Manage step when tapping an already-connected provider. */
  readonly onManageCredential?: ((credential: ModelCredentialSummary) => void) | undefined;
}

/**
 * Stateful mobile `Add provider` sheet (`IOSAddProvider`, ADR-0070 / Decision 0132).
 * Driven by `@sigo/model-access/headless` and sends keys exclusively through the device's
 * E2E encrypted Relay channel  to the target computer.
 */
export function AddProviderSheet({
  controller,
  service,
  environmentId,
  computerName,
  botId,
  botName,
  codingPlans,
  credentials,
  bots,
  botModels,
  initialStep,
  initialProviderId,
  initialCredentialId,
  requestKey,
  onOpenTerminal,
  onManageCredential,
}: AddProviderSheetProps) {
  const connection = relayConnectionFor(service, environmentId);
  const mutations = useModelAccessMutations(connection.id, connection.rpc);

  function closeSheet() {
    controller.cancel();
  }

  const flow = useAddProviderFlow({
    open: true,
    mutations,
    botId,
    codingPlans,
    credentials,
    bots,
    botModels,
    initialStep,
    initialProviderId,
    initialCredentialId,
    requestKey,
    readClipboardText,
    onClose: closeSheet,
    onOpenExternalUrl: (url) => void openLink(url),
    onStartCodingPlanSignIn: (codingPlan) => {
      const { displayName } = CODING_PLAN_SETUP[codingPlan];
      mutations.signIn.mutate(codingPlan, {
        onSuccess: ({ terminal }) => {
          closeSheet();
          onOpenTerminal?.({ environmentId, ...terminal }, `Sign in to ${displayName}`);
        },
        onError: () =>
          Alert.alert(
            `Could not sign in to ${displayName}`,
            `Could not open a terminal on ${computerName}. Try again.`,
          ),
      });
    },
    onNotifyError: (message) => Alert.alert(message),
    onManageCredential,
  });

  const balanceQuery = useQuery(
    credentialBalanceQueryOptions(
      connection.id,
      connection.rpc,
      flow.balanceTarget.credentialId,
      flow.balanceTarget.enabled,
    ),
  );

  return (
    <Sheet
      controller={controller}
      size="large"
      surface="grouped"
      dismissible={!flow.isBusy}
      testID="add-provider-sheet"
    >
      <AddProviderSheetSurface
        inSheet
        state={flow.state}
        computerName={computerName}
        botName={botName}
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
    </Sheet>
  );
}

const styles = StyleSheet.create({
  grabber: {
    width: 36,
    height: 5,
  },
  header: {
    height: 64,
    flexShrink: 0,
  },
  circleButton: {
    width: 44,
    height: 44,
    flexShrink: 0,
  },
  dimmed: {
    opacity: 0.4,
  },
  headerSpacer: {
    width: 44,
    flexShrink: 0,
  },
  bodyScroll: {
    flex: 1,
  },
  bodyContent: {
    flexGrow: 1,
    paddingHorizontal: 16,
    paddingTop: 8,
    paddingBottom: 34,
  },
});
