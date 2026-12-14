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
  useModelAccessMutations,
  type AddProviderFlowState,
  type AddProviderListRow,
} from "@sigo/model-access/headless";
import type { TerminalReference } from "@sigo/terminals/contract";
import * as Clipboard from "expo-clipboard";
import { useEffect, useReducer, type ReactNode } from "react";
import { Alert, Linking, Pressable, ScrollView, StyleSheet, Text, View } from "react-native";

import { createMobileBotTransport } from "../../environment-api.ts";
import { relayConnectionFor } from "../../environment/relay.ts";
import { useThemeColors } from "../../platform/theme/useThemeColors.ts";
import { Icon, Sheet, SheetScrollView, type SheetController } from "../../ui/index.ts";
import { AddProviderConnectStep } from "./connect-step.tsx";
import { AddProviderConnectedStep } from "./connected-step.tsx";
import { AddProviderListStep } from "./list-step.tsx";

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
  /** Extension slots for SIGO-809 (`manage`, `disconnect`, `connect-custom`). */
  readonly renderCustomStep?: (() => ReactNode) | undefined;
  readonly renderManageStep?: (() => ReactNode) | undefined;
  readonly renderDisconnectStep?: (() => ReactNode) | undefined;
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
  renderCustomStep,
  renderManageStep,
  renderDisconnectStep,
}: AddProviderSheetSurfaceProps) {
  const colors = useThemeColors();
  const title = addProviderStepTitle(state.step, state.providerId, state.mode);
  const hasBack = state.step !== "list" && state.step !== "done";
  const isVerifying = state.step === "verifying";
  const groups = buildAddProviderListGroups({ codingPlans, credentials });
  const currentCredential = state.credentialId
    ? credentials.find((item) => item.id === state.credentialId)
    : undefined;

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
            accessibilityState={{ disabled: isVerifying }}
            disabled={isVerifying}
            onPress={onBack}
            style={[styles.circleButton, isVerifying && styles.dimmed]}
            className="items-center justify-center rounded-full bg-fill-key"
          >
            <Icon accessible={false} name="chevron-back" size={18} color={colors.fg} />
          </Pressable>
        ) : (
          <Pressable
            testID="add-provider-close"
            accessibilityRole="button"
            accessibilityLabel="Close"
            accessibilityState={{ disabled: isVerifying }}
            disabled={isVerifying}
            onPress={onClose}
            style={[styles.circleButton, isVerifying && styles.dimmed]}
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

        {state.step === "connect-custom" && renderCustomStep?.()}
        {state.step === "manage" && renderManageStep?.()}
        {state.step === "disconnect" && renderDisconnectStep?.()}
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
  /** Optional initial provider to open directly on the `connect` step. */
  readonly initialProviderId?: ListedModelProviderId | undefined;
  /** Optional credential ID when opening directly in `replace` mode (used by SIGO-809). */
  readonly initialReplaceCredentialId?: string | undefined;
  /** Opens a sign-in terminal on the Bot's computer when selecting a coding plan that needs sign-in. */
  readonly onOpenTerminal?: ((reference: TerminalReference, title?: string) => void) | undefined;
  /** Extension hook when selecting Custom endpoint (for SIGO-809). */
  readonly onSelectCustomEndpoint?: (() => void) | undefined;
  /** Extension hook when tapping an already-connected provider (for SIGO-809 `manage` step). */
  readonly onManageCredential?: ((credential: ModelCredentialSummary) => void) | undefined;
}

function initialFlowState(
  initialProviderId: ListedModelProviderId | undefined,
  initialReplaceCredentialId: string | undefined,
): AddProviderFlowState {
  if (initialProviderId && initialReplaceCredentialId) {
    return addProviderFlowReducer(createInitialAddProviderState(), {
      type: "open_replace",
      providerId: initialProviderId,
      credentialId: initialReplaceCredentialId,
    });
  }
  if (initialProviderId) {
    return addProviderFlowReducer(createInitialAddProviderState(), {
      type: "select_provider",
      providerId: initialProviderId,
    });
  }
  return createInitialAddProviderState();
}

/**
 * Stateful mobile `Add provider` sheet (`IOSAddProvider`, ADR-0070 / Decision 0132).
 * Driven by `@sigo/model-access/headless` and sends keys exclusively through the device's
 * E2E encrypted Relay channel (`createMobileBotTransport`) to the target computer.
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
  initialProviderId,
  initialReplaceCredentialId,
  onOpenTerminal,
  onSelectCustomEndpoint,
  onManageCredential,
}: AddProviderSheetProps) {
  const connection = relayConnectionFor(service, environmentId);
  const transport = createMobileBotTransport(connection);
  const { connectCredential, updateSlots, signIn } = useModelAccessMutations(
    connection.id,
    transport,
  );

  const [state, dispatch] = useReducer(addProviderFlowReducer, undefined, () =>
    initialFlowState(initialProviderId, initialReplaceCredentialId),
  );

  useEffect(() => {
    if (initialProviderId && initialReplaceCredentialId) {
      dispatch({
        type: "open_replace",
        providerId: initialProviderId,
        credentialId: initialReplaceCredentialId,
      });
    } else if (initialProviderId) {
      dispatch({ type: "select_provider", providerId: initialProviderId });
    } else {
      dispatch({ type: "reset" });
    }
  }, [initialProviderId, initialReplaceCredentialId]);

  function closeSheet() {
    if (state.step === "verifying") return;
    controller.cancel();
    dispatch({ type: "reset" });
  }

  function handleSelectCodingPlan(codingPlan: CliSubscriptionKind, plan?: CodingPlanReadiness) {
    if (plan?.readiness.state === "sign_in_required") {
      const { displayName } = CODING_PLAN_SETUP[codingPlan];
      signIn.mutate(codingPlan, {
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
      return;
    }
    if (plan?.readiness.state === "not_found") {
      void Linking.openURL(CODING_PLAN_SETUP[codingPlan].installGuideUrl);
      return;
    }
    if (botId) {
      updateSlots.mutate(
        { botId, brain: codingPlanTarget(codingPlan) },
        {
          onSuccess: () => closeSheet(),
          onError: () => Alert.alert("Could not switch the Bot model."),
        },
      );
      return;
    }
    closeSheet();
  }

  function handleSelectRow(row: AddProviderListRow) {
    if (row.kind === "coding_plan") {
      handleSelectCodingPlan(row.id, row.plan);
      return;
    }
    if (row.kind === "custom") {
      if (onSelectCustomEndpoint) {
        closeSheet();
        onSelectCustomEndpoint();
      } else {
        Alert.alert(
          "Custom endpoint",
          "Connect a custom OpenAI- or Anthropic-compatible server in Settings > Models.",
        );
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
            onSuccess: () => closeSheet(),
            onError: () => Alert.alert("Could not switch the Bot model."),
          },
        );
        return;
      }
      Alert.alert(row.name, `${row.name} is already connected on ${computerName}.`);
      return;
    }
    dispatch({ type: "select_provider", providerId: row.id });
  }

  async function handlePasteClick() {
    try {
      const text = await Clipboard.getStringAsync();
      if (text && text.trim().length > 0) {
        dispatch({ type: "set_api_key", apiKey: text.trim() });
      }
    } catch {
      // Clipboard read may be unavailable or denied; user can paste directly into the field.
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
      { onError: () => Alert.alert("Could not change the Bot model.") },
    );
  }

  return (
    <Sheet
      controller={controller}
      size="large"
      surface="grouped"
      dismissible={state.step !== "verifying"}
      testID="add-provider-sheet"
    >
      <AddProviderSheetSurface
        inSheet
        state={state}
        computerName={computerName}
        botName={botName}
        codingPlans={codingPlans}
        credentials={credentials}
        updatingModel={updateSlots.isPending}
        onBack={() => dispatch({ type: "back" })}
        onClose={closeSheet}
        onSelectRow={handleSelectRow}
        onApiKeyChange={(apiKey) => dispatch({ type: "set_api_key", apiKey })}
        onPasteClick={() => void handlePasteClick()}
        onClearClick={() => dispatch({ type: "clear_api_key" })}
        onSwitchProvider={() => dispatch({ type: "switch_to_detected_provider" })}
        onOpenModelPicker={() => dispatch({ type: "open_model_picker" })}
        onSelectModel={(modelId) => dispatch({ type: "select_model", modelId })}
        onSubmit={handleSubmit}
        onChangeConnectedModel={handleChangeConnectedModel}
        onDone={closeSheet}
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
