import { ModelAccessRequestError } from "@sigo/model-access/client";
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
  credentialBalanceQueryOptions,
  effectiveCustomModelId,
  extractCustomEndpointError,
  extractProviderProbeErrorCode,
  useModelAccessMutations,
  type AddProviderFlowState,
  type AddProviderListRow,
  type ReplacementModelOption,
} from "@sigo/model-access/headless";
import type { TerminalReference } from "@sigo/terminals/contract";
import { useQuery } from "@tanstack/react-query";
import * as Clipboard from "expo-clipboard";
import { useEffect, useReducer, useRef, useState, type ReactNode } from "react";
import { Alert, Linking, Pressable, ScrollView, StyleSheet, Text, View } from "react-native";

import { createMobileBotTransport } from "../../environment-api.ts";
import { relayConnectionFor } from "../../environment/relay.ts";
import { useThemeColors } from "../../platform/theme/useThemeColors.ts";
import { Icon, Sheet, SheetScrollView, type SheetController } from "../../ui/index.ts";
import { AddProviderConnectStep } from "./connect-step.tsx";
import { AddProviderConnectedStep } from "./connected-step.tsx";
import { AddProviderCustomStep } from "./custom-step.tsx";
import { AddProviderDisconnectStep } from "./disconnect-step.tsx";
import { AddProviderListStep } from "./list-step.tsx";
import { AddProviderManageStep } from "./manage-step.tsx";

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
  // Custom endpoint (SIGO-806 / SIGO-809)
  readonly onCustomBaseUrlChange?: ((baseUrl: string) => void) | undefined;
  readonly onCustomBaseUrlBlur?: (() => void) | undefined;
  readonly onCustomProtocolChange?: ((protocol: ModelProviderProtocol) => void) | undefined;
  readonly onCustomApiKeyChange?: ((apiKey: string) => void) | undefined;
  readonly onCustomPasteApiKeyClick?: (() => void) | undefined;
  readonly onCustomManualModelChange?: ((modelId: string) => void) | undefined;
  readonly onCustomRefreshModels?: (() => void) | undefined;
  readonly onCustomSubmit?: (() => void) | undefined;
  // Credential management props (SIGO-805 / SIGO-809)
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
  /** Optional custom render overrides for `connect-custom`, `manage`, and `disconnect`. */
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
  renderCustomStep,
  renderManageStep,
  renderDisconnectStep,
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
            onPress={onBack}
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
            onPress={onClose}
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

        {state.step === "connect-custom" &&
          (renderCustomStep ? (
            renderCustomStep()
          ) : (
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
              onSubmit={onCustomSubmit}
            />
          ))}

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

        {state.step === "manage" &&
          (renderManageStep
            ? renderManageStep()
            : currentCredential && (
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
              ))}

        {state.step === "disconnect" &&
          (renderDisconnectStep
            ? renderDisconnectStep()
            : state.providerId && (
                <AddProviderDisconnectStep
                  providerName={getModelProvider(state.providerId).displayName}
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
              ))}
      </Container>
    </View>
  );
}

export type AddProviderInitialStep =
  | "list"
  | "connect"
  | "connect-custom"
  | "manage"
  | "replace"
  | "disconnect";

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
  readonly initialProviderId?: ListedModelProviderId | undefined;
  /** Optional credential ID when opening directly on `manage`, `replace`, or `disconnect`. */
  readonly initialCredentialId?: string | undefined;
  /** Legacy alias for opening directly in `replace` mode (`initialStep="replace"` + `initialCredentialId`). */
  readonly initialReplaceCredentialId?: string | undefined;
  /** Optional monotonic token incremented by callers so reopening with the same target always resets flow state. */
  readonly requestKey?: number | string | undefined;
  /** Opens a sign-in terminal on the Bot's computer when selecting a coding plan that needs sign-in. */
  readonly onOpenTerminal?: ((reference: TerminalReference, title?: string) => void) | undefined;
  /** Optional hook overriding the default inline Custom endpoint step. */
  readonly onSelectCustomEndpoint?: (() => void) | undefined;
  /** Optional hook overriding the default inline Manage step when tapping an already-connected provider. */
  readonly onManageCredential?: ((credential: ModelCredentialSummary) => void) | undefined;
}

function initialFlowState(input: {
  readonly initialStep?: AddProviderInitialStep | undefined;
  readonly initialProviderId?: ListedModelProviderId | undefined;
  readonly initialCredentialId?: string | undefined;
  readonly initialReplaceCredentialId?: string | undefined;
}): AddProviderFlowState {
  const base = createInitialAddProviderState();
  const credentialId = input.initialCredentialId ?? input.initialReplaceCredentialId;
  const effectiveStep =
    input.initialStep ?? (input.initialReplaceCredentialId ? "replace" : undefined);

  if (effectiveStep === "connect-custom") {
    return addProviderFlowReducer(base, { type: "select_custom" });
  }
  if (input.initialProviderId && credentialId) {
    if (effectiveStep === "replace") {
      return addProviderFlowReducer(base, {
        type: "open_replace",
        providerId: input.initialProviderId,
        credentialId,
      });
    }
    if (effectiveStep === "disconnect") {
      return addProviderFlowReducer(base, {
        type: "open_disconnect",
        providerId: input.initialProviderId,
        credentialId,
      });
    }
    if (effectiveStep === "manage") {
      return addProviderFlowReducer(base, {
        type: "open_manage",
        providerId: input.initialProviderId,
        credentialId,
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
  bots = EMPTY_BOTS,
  botModels,
  initialStep,
  initialProviderId,
  initialCredentialId,
  initialReplaceCredentialId,
  requestKey,
  onOpenTerminal,
  onSelectCustomEndpoint,
  onManageCredential,
}: AddProviderSheetProps) {
  const connection = relayConnectionFor(service, environmentId);
  const transport = createMobileBotTransport(connection);
  const {
    connectCredential,
    discoverCustomModels,
    connectCustomEndpoint,
    replaceCredential,
    recheckCredential,
    disconnectCredential,
    updateSlots,
    signIn,
  } = useModelAccessMutations(connection.id, transport);

  const discoverySeqRef = useRef(0);
  const [recheckError, setRecheckError] = useState<{
    readonly credentialId: string;
    readonly errorCode: ProviderProbeErrorCode;
  } | null>(null);

  const resolvedCredentialId = initialCredentialId ?? initialReplaceCredentialId;
  const resolvedStep = initialStep ?? (initialReplaceCredentialId ? "replace" : undefined);

  const [state, dispatch] = useReducer(addProviderFlowReducer, undefined, () =>
    initialFlowState({
      initialStep: resolvedStep,
      initialProviderId,
      initialCredentialId: resolvedCredentialId,
    }),
  );

  useEffect(() => {
    discoverySeqRef.current += 1;
    if (resolvedStep === "connect-custom") {
      dispatch({ type: "select_custom" });
    } else if (initialProviderId && resolvedCredentialId && resolvedStep === "replace") {
      dispatch({
        type: "open_replace",
        providerId: initialProviderId,
        credentialId: resolvedCredentialId,
      });
    } else if (initialProviderId && resolvedCredentialId && resolvedStep === "disconnect") {
      dispatch({
        type: "open_disconnect",
        providerId: initialProviderId,
        credentialId: resolvedCredentialId,
      });
    } else if (initialProviderId && resolvedCredentialId && resolvedStep === "manage") {
      dispatch({
        type: "open_manage",
        providerId: initialProviderId,
        credentialId: resolvedCredentialId,
      });
    } else if (initialProviderId) {
      dispatch({ type: "select_provider", providerId: initialProviderId });
    } else {
      dispatch({ type: "reset" });
    }
  }, [resolvedStep, initialProviderId, resolvedCredentialId, requestKey]);

  const currentCredential =
    (state.connectedCredential?.id === state.credentialId
      ? state.connectedCredential
      : undefined) ??
    (state.credentialId ? credentials.find((item) => item.id === state.credentialId) : undefined);

  const supportsBalance =
    currentCredential !== undefined && getModelProvider(currentCredential.provider).supportsBalance;

  const balanceQuery = useQuery(
    credentialBalanceQueryOptions(
      connection.id,
      transport,
      currentCredential?.id ?? "",
      state.step === "manage" && supportsBalance && Boolean(currentCredential?.id),
    ),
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

  const recheckErrorCode =
    state.step === "manage" && recheckError?.credentialId === state.credentialId
      ? recheckError.errorCode
      : null;

  const isBusy = state.step === "verifying" || state.customVerifying;

  function closeSheet() {
    if (isBusy) return;
    controller.cancel();
    dispatch({ type: "reset" });
  }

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
        dispatch({ type: "select_custom" });
      }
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
      const text = await Clipboard.getStringAsync();
      if (text && text.trim().length > 0) {
        dispatch({ type: "set_api_key", apiKey: text.trim() });
      }
    } catch {
      // Clipboard read may be unavailable or denied; user can paste directly into the field.
    }
  }

  async function handleCustomPasteClick() {
    try {
      const text = await Clipboard.getStringAsync();
      if (text && text.trim().length > 0) {
        const nextKey = text.trim();
        dispatch({ type: "set_custom_api_key", apiKey: nextKey });
        runCustomDiscovery(state.customBaseUrl, state.customProtocol, nextKey);
      }
    } catch {
      // Clipboard read may be unavailable or denied; user can paste directly into the field.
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
          closeSheet();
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
      { onError: () => Alert.alert("Could not change the Bot model.") },
    );
  }

  return (
    <Sheet
      controller={controller}
      size="large"
      surface="grouped"
      dismissible={!isBusy}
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
        usedByBotNames={usedByBotNames}
        balance={balanceQuery.data}
        balanceLoading={balanceQuery.isPending && supportsBalance}
        rechecking={recheckCredential.isPending}
        recheckErrorCode={recheckErrorCode}
        disconnecting={disconnectCredential.isPending}
        replacementOptions={replacementOptions}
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
        onOpenDisconnect={handleOpenDisconnect}
        onCheckAgain={handleCheckAgain}
        onOpenReplace={handleOpenReplace}
        onSelectReplacement={(target) => dispatch({ type: "set_replacement_target", target })}
        onConfirmDisconnect={handleConfirmDisconnect}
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
