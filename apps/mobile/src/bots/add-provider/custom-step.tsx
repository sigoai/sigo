import type { ModelProviderProtocol } from "@sigo/model-access/contract";
import {
  CUSTOM_ENDPOINT_COPY,
  canSubmitCustomEndpoint,
  customEndpointModelCountLabel,
  effectiveCustomModelId,
  getCustomEndpointErrorPresentation,
  type AddProviderFlowState,
} from "@sigo/model-access/headless";
import { Pressable, StyleSheet, Text, TextInput, View } from "react-native";

import { useThemeColors } from "../../platform/theme/useThemeColors.ts";
import { Icon, Spinner } from "../../ui/index.ts";

function endpointHostOf(baseUrl: string): string {
  try {
    return new URL(baseUrl.trim()).host;
  } catch {
    return "this endpoint";
  }
}

export interface AddProviderCustomStepProps {
  readonly state: AddProviderFlowState;
  readonly computerName: string;
  readonly onBaseUrlChange: (baseUrl: string) => void;
  readonly onBaseUrlBlur: () => void;
  readonly onProtocolChange: (protocol: ModelProviderProtocol) => void;
  readonly onApiKeyChange: (apiKey: string) => void;
  readonly onPasteApiKeyClick: () => void;
  readonly onSelectModel: (modelId: string) => void;
  readonly onManualModelChange: (modelId: string) => void;
  readonly onRefreshModels: () => void;
  readonly onSubmit: () => void;
}

const PROTOCOL_OPTIONS: readonly {
  readonly value: ModelProviderProtocol;
  readonly label: string;
  readonly testID: string;
}[] = [
  {
    value: "openai-completions",
    label: CUSTOM_ENDPOINT_COPY.openAiOption,
    testID: "custom-endpoint-protocol-openai",
  },
  {
    value: "anthropic-messages",
    label: CUSTOM_ENDPOINT_COPY.anthropicOption,
    testID: "custom-endpoint-protocol-anthropic",
  },
];

/**
 * Step: `connect-custom` (`IOSAddProvider.dc.html` `step=custom`, Decision 0132).
 * Collects Base URL, optional API key, OpenAI/Anthropic API format, and live discovered models
 * (or manual model ID fallback) before verifying tool calls on the target computer.
 */
export function AddProviderCustomStep({
  state,
  computerName,
  onBaseUrlChange,
  onBaseUrlBlur,
  onProtocolChange,
  onApiKeyChange,
  onPasteApiKeyClick,
  onSelectModel,
  onManualModelChange,
  onRefreshModels,
  onSubmit,
}: AddProviderCustomStepProps) {
  const colors = useThemeColors();
  const activeModelId = effectiveCustomModelId(state);
  const canSubmit = canSubmitCustomEndpoint(state);
  const isVerifying = state.customVerifying;
  // Models load over HTTPS only; the shared flow ignores any other address.
  const canLoadModels = /^https:\/\/[^\s/]+/i.test(state.customBaseUrl.trim());
  const countLabel = customEndpointModelCountLabel(
    state.customDiscoveryStatus,
    state.customDiscoveredModels.length,
  );
  const hasDiscoveredModels = state.customDiscoveredModels.length > 0;
  const errorPresentation =
    state.customErrorCode !== null
      ? getCustomEndpointErrorPresentation({
          errorCode: state.customErrorCode,
          message: state.customErrorMessage,
          modelId: activeModelId,
          baseUrl: state.customBaseUrl,
          computerName,
        })
      : null;

  const errorColor = errorPresentation?.tone === "danger" ? colors.danger : colors.statusAttention;
  const errorTextClass =
    errorPresentation?.tone === "danger" ? "text-danger" : "text-status-attention";

  return (
    <View testID="add-provider-custom" className="flex-1 gap-3.5">
      <Text className="px-1 text-body text-fg-muted">{CUSTOM_ENDPOINT_COPY.lead}</Text>

      <View
        className="overflow-hidden rounded-grouped bg-surface-card"
        style={isVerifying ? styles.dimmed : undefined}
      >
        <View
          style={[
            styles.inputRow,
            errorPresentation?.outlineBaseUrl && {
              borderWidth: 1.5,
              borderColor: colors.danger,
            },
          ]}
        >
          <Text className="text-label text-fg-muted">{CUSTOM_ENDPOINT_COPY.baseUrlLabel}</Text>
          <TextInput
            testID="custom-endpoint-base-url"
            accessibilityLabel={CUSTOM_ENDPOINT_COPY.baseUrlLabel}
            value={state.customBaseUrl}
            onChangeText={onBaseUrlChange}
            onBlur={onBaseUrlBlur}
            editable={!isVerifying}
            autoCapitalize="none"
            autoCorrect={false}
            spellCheck={false}
            keyboardType="url"
            placeholder={CUSTOM_ENDPOINT_COPY.baseUrlPlaceholder}
            placeholderTextColor={colors.fgSubtle}
            className="font-mono text-body text-fg"
          />
        </View>

        <View
          style={[
            styles.apiKeyRow,
            {
              borderTopWidth: StyleSheet.hairlineWidth,
              borderTopColor: colors.lineHair,
            },
            errorPresentation?.outlineApiKey && {
              borderWidth: 1.5,
              borderColor: colors.danger,
            },
          ]}
        >
          <View className="min-w-0 flex-1">
            <Text className="text-label text-fg-muted">
              {`${CUSTOM_ENDPOINT_COPY.apiKeyLabel} ${CUSTOM_ENDPOINT_COPY.apiKeyOptional}`}
            </Text>
            <TextInput
              testID="custom-endpoint-api-key"
              accessibilityLabel={CUSTOM_ENDPOINT_COPY.apiKeyLabel}
              value={state.customApiKey}
              onChangeText={onApiKeyChange}
              editable={!isVerifying}
              secureTextEntry
              autoCapitalize="none"
              autoCorrect={false}
              spellCheck={false}
              placeholder="Paste your key"
              placeholderTextColor={colors.fgSubtle}
              className="font-mono text-body text-fg"
            />
          </View>
          <Pressable
            testID="custom-endpoint-paste"
            accessibilityRole="button"
            accessibilityLabel="Paste API key"
            disabled={isVerifying}
            onPress={onPasteApiKeyClick}
            style={styles.pasteButton}
            className="items-center justify-center rounded-full bg-fill-key px-3.5"
          >
            <Text className="text-body font-semibold text-fg">Paste</Text>
          </Pressable>
        </View>
      </View>

      <View
        testID="custom-endpoint-protocol"
        accessibilityRole="radiogroup"
        accessibilityLabel="API format"
        style={styles.segmentTrack}
        className="flex-row rounded-lg bg-fill-segment"
      >
        {PROTOCOL_OPTIONS.map((option) => {
          const checked = state.customProtocol === option.value;
          return (
            <Pressable
              key={option.value}
              testID={option.testID}
              accessibilityRole="radio"
              accessibilityState={{ checked, disabled: isVerifying }}
              disabled={isVerifying}
              onPress={() => onProtocolChange(option.value)}
              style={styles.segmentItem}
              className={`flex-1 items-center justify-center rounded-md ${checked ? "bg-fill-segment-on" : ""}`}
            >
              <Text
                className={
                  checked
                    ? "text-body font-semibold text-fg"
                    : "text-body font-medium text-fg-muted"
                }
              >
                {option.label}
              </Text>
            </Pressable>
          );
        })}
      </View>

      <View className="gap-1.5">
        <Text className="px-1 text-label font-semibold text-fg-muted">
          {countLabel
            ? `${CUSTOM_ENDPOINT_COPY.modelLabel} ${countLabel}`
            : CUSTOM_ENDPOINT_COPY.modelLabel}
        </Text>

        {hasDiscoveredModels ? (
          <View
            testID="custom-endpoint-models"
            accessibilityRole="radiogroup"
            accessibilityLabel={CUSTOM_ENDPOINT_COPY.modelLabel}
            className="overflow-hidden rounded-grouped bg-surface-card"
          >
            {state.customDiscoveredModels.map((modelId, index) => {
              const selected = modelId === activeModelId;
              return (
                <Pressable
                  key={modelId}
                  testID={`custom-endpoint-model-${modelId}`}
                  accessibilityRole="radio"
                  accessibilityState={{ checked: selected, disabled: isVerifying }}
                  disabled={isVerifying}
                  onPress={() => onSelectModel(modelId)}
                  style={[
                    styles.modelRow,
                    index > 0 && {
                      borderTopWidth: StyleSheet.hairlineWidth,
                      borderTopColor: colors.lineHair,
                    },
                  ]}
                >
                  <Text numberOfLines={1} className="min-w-0 flex-1 font-mono text-body text-fg">
                    {modelId}
                  </Text>
                  {selected && (
                    <Icon accessible={false} name="checkmark" size={16} color={colors.accent} />
                  )}
                </Pressable>
              );
            })}
          </View>
        ) : state.customDiscoveryStatus === "loading" ? (
          <View
            testID="custom-endpoint-loading-models"
            style={styles.modelRow}
            className="rounded-grouped bg-surface-card"
          >
            <Spinner tone="neutral" />
            <Text className="flex-1 text-body text-fg-muted">
              {`Fetching models from ${endpointHostOf(state.customBaseUrl)}…`}
            </Text>
          </View>
        ) : (
          <View className="gap-1.5">
            <View
              style={styles.manualRow}
              className="flex-row items-center gap-2 rounded-grouped bg-surface-card px-4"
            >
              <TextInput
                testID="custom-endpoint-manual-model"
                accessibilityLabel="Model ID"
                value={state.customManualModelId}
                onChangeText={onManualModelChange}
                editable={!isVerifying}
                autoCapitalize="none"
                autoCorrect={false}
                spellCheck={false}
                placeholder={CUSTOM_ENDPOINT_COPY.manualModelPlaceholder}
                placeholderTextColor={colors.fgSubtle}
                className="min-w-0 flex-1 font-mono text-body text-fg"
              />
              {state.customBaseUrl.trim().length > 0 && (
                <Pressable
                  testID="custom-endpoint-refresh"
                  accessibilityRole="button"
                  accessibilityLabel="Load models"
                  accessibilityState={{ disabled: isVerifying || !canLoadModels }}
                  disabled={isVerifying || !canLoadModels}
                  onPress={onRefreshModels}
                  style={styles.pasteButton}
                  className="items-center justify-center rounded-full bg-fill-key px-3.5"
                >
                  <Text
                    className={`text-body font-semibold ${canLoadModels ? "text-fg" : "text-fg-disabled"}`}
                  >
                    Load
                  </Text>
                </Pressable>
              )}
            </View>
            {state.customBaseUrl.trim().length > 0 && !canLoadModels && (
              <Text testID="custom-endpoint-https-note" className="px-1 text-label text-fg-muted">
                Enter an address that starts with https:// to load models.
              </Text>
            )}
            {state.customDiscoveryStatus === "error" && (
              <Text
                testID="custom-endpoint-discovery-note"
                className="px-1 text-label text-fg-muted"
              >
                {CUSTOM_ENDPOINT_COPY.manualFallbackNote}
              </Text>
            )}
          </View>
        )}
      </View>

      {isVerifying && (
        <View
          testID="custom-endpoint-verifying"
          accessibilityLiveRegion="polite"
          className="flex-row items-center gap-2 px-1"
        >
          <Spinner tone="neutral" />
          <Text className="flex-1 text-body text-fg-muted">
            {`${computerName} is testing tool calls on ${endpointHostOf(state.customBaseUrl)}…`}
          </Text>
        </View>
      )}

      {errorPresentation && (
        <View
          testID="custom-endpoint-error"
          accessibilityRole="alert"
          accessibilityLiveRegion="assertive"
          className="-mt-1 flex-row items-start gap-1.5 px-1"
        >
          <View style={styles.errorIconOffset}>
            <Icon accessible={false} name="alert-circle-outline" size={14} color={errorColor} />
          </View>
          <Text className="flex-1 text-label">
            <Text
              className={`font-semibold ${errorTextClass}`}
            >{`${errorPresentation.title}.`}</Text>{" "}
            <Text className="text-fg-muted">{errorPresentation.body}</Text>
          </Text>
        </View>
      )}

      <View className="flex-1" />

      <Pressable
        testID="custom-endpoint-submit"
        accessibilityRole="button"
        accessibilityLabel={isVerifying ? "Verifying…" : "Verify and connect"}
        accessibilityState={{ disabled: !canSubmit, busy: isVerifying }}
        disabled={!canSubmit}
        onPress={onSubmit}
        style={styles.submitButton}
        className={`w-full flex-row items-center justify-center gap-2 rounded-full ${canSubmit ? "bg-accent" : "bg-fill-faint"}`}
      >
        {isVerifying && <Spinner tone="neutral" />}
        <Text
          className={`text-title font-semibold ${canSubmit ? "text-fg-on-accent" : "text-fg-disabled"}`}
        >
          {isVerifying ? "Verifying…" : "Verify and connect"}
        </Text>
      </Pressable>
    </View>
  );
}

const styles = StyleSheet.create({
  dimmed: {
    opacity: 0.6,
  },
  inputRow: {
    minHeight: 52,
    justifyContent: "center",
    paddingHorizontal: 16,
    paddingVertical: 6,
  },
  apiKeyRow: {
    minHeight: 52,
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    paddingHorizontal: 16,
    paddingVertical: 6,
  },
  pasteButton: {
    height: 34,
    flexShrink: 0,
  },
  segmentTrack: {
    padding: 2,
  },
  segmentItem: {
    height: 32,
  },
  modelRow: {
    minHeight: 48,
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    paddingHorizontal: 16,
  },
  manualRow: {
    minHeight: 52,
  },
  errorIconOffset: {
    marginTop: 2,
  },
  submitButton: {
    height: 50,
    flexShrink: 0,
  },
});
