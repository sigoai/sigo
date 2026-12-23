import {
  findCuratedModel,
  getModelProvider,
  type ByokProviderId,
} from "@sigo/model-access/contract";
import {
  addProviderFlowCopy,
  canSubmitAddProviderKey,
  getProviderProbeErrorPresentation,
  providerIndefiniteArticle,
  type AddProviderFlowState,
} from "@sigo/model-access/headless";
import { Pressable, StyleSheet, Text, TextInput, View } from "react-native";

import { openLink } from "../../platform/open-link.ts";
import { useThemeColors } from "../../platform/theme/useThemeColors.ts";
import { Icon, Spinner } from "../../ui/index.ts";
import { ProviderMarkTile } from "./provider-marks.tsx";

export interface AddProviderConnectStepProps {
  readonly state: AddProviderFlowState;
  readonly providerId: ByokProviderId;
  readonly computerName: string;
  readonly customDisplayName?: string | undefined;
  readonly customBaseUrl?: string | undefined;
  readonly currentKeyLast4?: string | undefined;
  readonly onApiKeyChange: (apiKey: string) => void;
  readonly onPasteClick: () => void;
  readonly onClearClick: () => void;
  readonly onSwitchProvider: () => void;
  readonly onOpenModelPicker: () => void;
  readonly onSelectModel: (modelId: string) => void;
  readonly onSubmit: () => void;
}

/**
 * Steps: `connect`, `filled`, `wrongProvider`, `verifying`, `failed` (all 6 probe errors),
 * and `replace` shell matching `IOSAddProvider.dc.html` and Decision 0132.
 */
export function AddProviderConnectStep({
  state,
  providerId,
  computerName,
  customDisplayName,
  customBaseUrl,
  currentKeyLast4,
  onApiKeyChange,
  onPasteClick,
  onClearClick,
  onSwitchProvider,
  onOpenModelPicker,
  onSelectModel,
  onSubmit,
}: AddProviderConnectStepProps) {
  const colors = useThemeColors();
  const provider = getModelProvider(providerId);
  const activeModelId = state.selectedModelId ?? provider.recommendedModel;
  const activeModel =
    providerId === "custom"
      ? undefined
      : (findCuratedModel(providerId, activeModelId) ?? provider.models[0]);
  const modelDisplayName = activeModel?.displayName ?? activeModelId;
  const copy = addProviderFlowCopy({
    providerId,
    computerName,
    modelId: activeModelId,
    modelDisplayName,
    customDisplayName,
    customBaseUrl,
  });

  const isReplace = state.mode === "replace" || state.step === "replace";
  const isVerifying = state.step === "verifying";
  const isFailed = state.step === "failed" && state.errorCode !== null;
  const filled = state.apiKey.length > 0;
  const canSubmit = canSubmitAddProviderKey(state);
  const showPaste = !filled && !isVerifying;
  const showClear = filled && !isVerifying;
  const otherProvider = state.detectedOtherProvider
    ? getModelProvider(state.detectedOtherProvider)
    : null;
  const showHelp = !isFailed && !isVerifying && otherProvider === null;
  const fieldLabel = isReplace ? "New API key" : "API key";
  const submitLabel = isVerifying
    ? "Verifying…"
    : isReplace
      ? "Verify and replace"
      : "Verify and connect";

  const errorPresentation =
    isFailed && state.errorCode !== null
      ? getProviderProbeErrorPresentation({
          errorCode: state.errorCode,
          providerId,
          modelDisplayName,
          computerName,
          customDisplayName,
          customBaseUrl,
        })
      : null;

  const isDangerOutline = errorPresentation?.outlineInput === true;
  const errorColor = errorPresentation?.tone === "danger" ? colors.danger : colors.statusAttention;
  const errorTextClass =
    errorPresentation?.tone === "danger" ? "text-danger" : "text-status-attention";

  function handleErrorAction() {
    const action = errorPresentation?.action;
    if (!action) return;
    if (action.kind === "open_url") {
      void openLink(action.url);
    } else if (action.kind === "retry") {
      onSubmit();
    } else {
      onOpenModelPicker();
    }
  }

  return (
    <View testID="add-provider-connect" className="flex-1 gap-3.5">
      <View className="items-center gap-2.5 py-1">
        <ProviderMarkTile
          markId={providerId}
          label={
            providerId === "custom"
              ? (customDisplayName ?? provider.displayName)
              : provider.displayName
          }
          size="lg"
        />
        <Text className="px-2 text-center text-body text-fg-muted">
          {isReplace ? copy.replaceLead : copy.connectLead}
        </Text>
      </View>

      {isReplace && currentKeyLast4 && (
        <View
          style={styles.currentKeyRow}
          className="flex-row items-center rounded-card bg-surface-card px-4"
        >
          <Text className="flex-1 text-title text-fg-muted">Current key</Text>
          <Text className="font-mono text-body text-fg">{`••••${currentKeyLast4}`}</Text>
        </View>
      )}

      <View className="gap-1.5">
        <Text className="px-1 text-label font-semibold text-fg-muted">{fieldLabel}</Text>
        <View
          testID="add-provider-key-field"
          className="flex-row items-center gap-2 rounded-card bg-surface-card"
          style={[
            styles.inputShell,
            isDangerOutline
              ? { borderWidth: 1.5, borderColor: colors.danger }
              : isVerifying
                ? styles.dimmed
                : filled
                  ? { borderWidth: 1.5, borderColor: colors.accent }
                  : null,
          ]}
        >
          <TextInput
            testID="add-provider-key-input"
            accessibilityLabel={fieldLabel}
            value={state.apiKey}
            onChangeText={onApiKeyChange}
            secureTextEntry
            editable={!isVerifying}
            autoCapitalize="none"
            autoCorrect={false}
            spellCheck={false}
            placeholder="Paste your key"
            placeholderTextColor={colors.fgSubtle}
            returnKeyType="done"
            onSubmitEditing={() => {
              if (canSubmit) onSubmit();
            }}
            className="min-w-0 flex-1 font-mono text-body text-fg"
          />
          {showPaste && (
            <Pressable
              testID="add-provider-paste"
              accessibilityRole="button"
              accessibilityLabel="Paste API key"
              onPress={onPasteClick}
              style={styles.pasteButton}
              className="items-center justify-center rounded-full bg-fill-key px-3.5"
            >
              <Text className="text-body font-semibold text-fg">Paste</Text>
            </Pressable>
          )}
          {showClear && (
            <Pressable
              testID="add-provider-clear"
              accessibilityRole="button"
              accessibilityLabel="Clear key"
              hitSlop={8}
              onPress={onClearClick}
              style={styles.clearButton}
              className="items-center justify-center rounded-full bg-fill-key"
            >
              <Icon accessible={false} name="close" size={12} color={colors.fgMuted} />
            </Pressable>
          )}
        </View>
      </View>

      {otherProvider && state.detectedOtherProvider && (
        <View
          testID="add-provider-wrong-provider"
          accessibilityLiveRegion="polite"
          className="flex-row items-center gap-3 rounded-card bg-surface-card px-3.5 py-3"
        >
          <ProviderMarkTile
            markId={state.detectedOtherProvider}
            label={otherProvider.displayName}
          />
          <Text className="flex-1 text-body text-fg">
            {`This looks like ${providerIndefiniteArticle(state.detectedOtherProvider)} `}
            <Text className="font-semibold text-fg">{otherProvider.displayName}</Text>
            {" key."}
          </Text>
          <Pressable
            testID="add-provider-switch"
            accessibilityRole="button"
            accessibilityLabel={`Switch to ${otherProvider.displayName}`}
            onPress={onSwitchProvider}
            style={styles.pasteButton}
            className="items-center justify-center rounded-full bg-fill-key px-3.5"
          >
            <Text className="text-body font-semibold text-fg">Switch</Text>
          </Pressable>
        </View>
      )}

      {errorPresentation && (
        <View
          testID="add-provider-error"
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
            {errorPresentation.action && (
              <>
                {" "}
                <Text
                  testID="add-provider-error-action"
                  accessibilityRole={
                    errorPresentation.action.kind === "open_url" ? "link" : "button"
                  }
                  onPress={handleErrorAction}
                  className="font-medium text-accent underline"
                >
                  {errorPresentation.action.label}
                </Text>
              </>
            )}
          </Text>
        </View>
      )}

      {state.pickingFallbackModel && provider.models.length > 0 && (
        <View
          testID="add-provider-fallback-models"
          accessibilityRole="radiogroup"
          accessibilityLabel="Pick another model"
          className="overflow-hidden rounded-grouped bg-surface-card"
        >
          {provider.models.map((model, index) => {
            const selected = model.id === activeModelId;
            return (
              <Pressable
                key={model.id}
                testID={`add-provider-fallback-model-${model.id}`}
                accessibilityRole="radio"
                accessibilityState={{ checked: selected }}
                onPress={() => onSelectModel(model.id)}
                style={[
                  styles.modelOptionRow,
                  index > 0 && {
                    borderTopWidth: StyleSheet.hairlineWidth,
                    borderTopColor: colors.lineHair,
                  },
                ]}
              >
                <View className="min-w-0 flex-1">
                  <Text className="text-body font-medium text-fg">{model.displayName}</Text>
                  {model.description && (
                    <Text numberOfLines={1} className="text-label text-fg-muted">
                      {model.description}
                    </Text>
                  )}
                </View>
                {selected && (
                  <Icon accessible={false} name="checkmark" size={16} color={colors.accent} />
                )}
              </Pressable>
            );
          })}
        </View>
      )}

      {isVerifying && (
        <View
          testID="add-provider-verifying"
          accessibilityLiveRegion="polite"
          className="flex-row items-center gap-2 px-1"
        >
          <Spinner tone="neutral" />
          <Text className="flex-1 text-body text-fg-muted">{copy.verifyingStatus}</Text>
        </View>
      )}

      {showHelp && (
        <View className="gap-2">
          {copy.keyUrl && (
            <View className="overflow-hidden rounded-grouped bg-surface-card">
              <Pressable
                testID="add-provider-get-key"
                accessibilityRole="link"
                onPress={() => {
                  if (copy.keyUrl) void openLink(copy.keyUrl);
                }}
                style={styles.getKeyRow}
                className="flex-row items-center gap-2 px-4"
              >
                <Text className="text-title text-accent">{`Get a key on ${copy.keyHost}`}</Text>
                <Icon accessible={false} name="open-outline" size={14} color={colors.accent} />
              </Pressable>
            </View>
          )}
          <Text className="px-4 text-label text-fg-muted">{copy.storageFootnote}</Text>
        </View>
      )}

      <View className="flex-1" />

      <Pressable
        testID="add-provider-submit"
        accessibilityRole="button"
        accessibilityLabel={submitLabel}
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
          {submitLabel}
        </Text>
      </Pressable>
    </View>
  );
}

const styles = StyleSheet.create({
  currentKeyRow: {
    minHeight: 48,
  },
  inputShell: {
    height: 52,
    paddingLeft: 16,
    paddingRight: 8,
  },
  dimmed: {
    opacity: 0.6,
  },
  pasteButton: {
    height: 34,
    flexShrink: 0,
  },
  clearButton: {
    width: 28,
    height: 28,
    flexShrink: 0,
  },
  errorIconOffset: {
    marginTop: 2,
  },
  getKeyRow: {
    minHeight: 48,
  },
  modelOptionRow: {
    minHeight: 48,
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
    paddingHorizontal: 16,
    paddingVertical: 10,
  },
  submitButton: {
    height: 50,
    flexShrink: 0,
  },
});
