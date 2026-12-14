import {
  findCuratedModel,
  getModelProvider,
  type ListedModelProviderId,
} from "@sigo/model-access/contract";
import { addProviderFlowCopy } from "@sigo/model-access/headless";
import { useState } from "react";
import { Pressable, StyleSheet, Text, View } from "react-native";

import { useThemeColors } from "../../platform/theme/useThemeColors.ts";
import { Icon } from "../../ui/index.ts";

export interface AddProviderConnectedStepProps {
  readonly providerId: ListedModelProviderId | null;
  readonly customDisplayName?: string | undefined;
  readonly customModels?: readonly string[] | undefined;
  readonly computerName: string;
  readonly botName?: string | undefined;
  readonly selectedModelId: string;
  readonly updatingModel?: boolean | undefined;
  readonly onChangeModel: (modelId: string) => void;
  readonly onDone: () => void;
}

/**
 * Step: `done` (`connected`) — confirmation showing the Bot and inline curated model picker
 * (`IOSAddProvider.dc.html`, Decision 0132).
 */
export function AddProviderConnectedStep({
  providerId,
  customDisplayName,
  customModels,
  computerName,
  botName,
  selectedModelId,
  updatingModel = false,
  onChangeModel,
  onDone,
}: AddProviderConnectedStepProps) {
  const colors = useThemeColors();
  const [pickerExpanded, setPickerExpanded] = useState(false);

  const provider = providerId ? getModelProvider(providerId) : null;
  const activeModel =
    providerId && provider
      ? (findCuratedModel(providerId, selectedModelId) ?? provider.models[0])
      : undefined;
  const modelDisplayName = activeModel?.displayName ?? selectedModelId;
  const listedCopy = providerId
    ? addProviderFlowCopy({
        providerId,
        computerName,
        botName,
        modelId: activeModel?.id ?? selectedModelId,
        modelDisplayName,
      })
    : null;
  const connectedSummary =
    listedCopy?.connectedSummary ??
    (botName
      ? `${customDisplayName ?? "Custom endpoint"} works on ${computerName}. ${botName} now thinks with ${modelDisplayName}.`
      : `${customDisplayName ?? "Custom endpoint"} works on ${computerName}. Bots on that computer can use it right away.`);
  const modelRowTitle = listedCopy?.modelRowTitle ?? (botName ? `Model for ${botName}` : "Model");
  const modelRowSubtitle =
    listedCopy?.modelRowSubtitle ?? `Served by ${customDisplayName ?? "custom endpoint"}.`;
  const customPickerModels = customModels && customModels.length > 0 ? customModels : [];

  return (
    <View testID="add-provider-connected" className="flex-1 gap-3.5">
      <View className="items-center gap-3 px-2 pb-2 pt-8">
        <View
          style={styles.checkCircle}
          className="items-center justify-center rounded-full bg-status-done-dim"
        >
          <Icon accessible={false} name="checkmark" size={30} color={colors.statusDone} />
        </View>
        <Text className="text-center text-title text-fg-muted">{connectedSummary}</Text>
      </View>

      {botName && provider && provider.models.length > 0 && (
        <View className="gap-2">
          <Pressable
            testID="add-provider-model-picker"
            accessibilityRole="button"
            accessibilityLabel={`${modelRowTitle}, ${modelDisplayName}`}
            accessibilityState={{ expanded: pickerExpanded, disabled: updatingModel }}
            disabled={updatingModel}
            onPress={() => setPickerExpanded((current) => !current)}
            style={styles.modelRow}
            className="flex-row items-center gap-3 rounded-grouped bg-surface-card px-4 py-2"
          >
            <View className="min-w-0 flex-1">
              <Text className="text-title text-fg">{modelRowTitle}</Text>
              <Text className="text-label text-fg-muted">{modelRowSubtitle}</Text>
            </View>
            <Text className="text-title text-fg-muted">{modelDisplayName}</Text>
            <Icon accessible={false} name="chevron-expand" size={14} color={colors.fgSubtle} />
          </Pressable>

          {pickerExpanded && (
            <View
              testID="add-provider-model-options"
              accessibilityRole="radiogroup"
              accessibilityLabel={modelRowTitle}
              className="overflow-hidden rounded-grouped bg-surface-card"
            >
              {provider.models.map((model, index) => {
                const selected = model.id === (activeModel?.id ?? selectedModelId);
                return (
                  <Pressable
                    key={model.id}
                    testID={`add-provider-model-option-${model.id}`}
                    accessibilityRole="radio"
                    accessibilityState={{ checked: selected }}
                    onPress={() => {
                      onChangeModel(model.id);
                      setPickerExpanded(false);
                    }}
                    style={[
                      styles.optionRow,
                      index > 0 && {
                        borderTopWidth: StyleSheet.hairlineWidth,
                        borderTopColor: colors.lineHair,
                      },
                    ]}
                  >
                    <View className="min-w-0 flex-1">
                      <Text className="text-body font-medium text-fg">
                        {model.displayName}
                        {model.recommended ? " · Recommended" : ""}
                      </Text>
                      <Text className="text-caption text-fg-muted">
                        {`${Math.round(model.contextWindow / 1000)}k context`}
                        {model.priceSummary ? ` · ${model.priceSummary}` : ""}
                      </Text>
                    </View>
                    {selected && (
                      <Icon accessible={false} name="checkmark" size={16} color={colors.accent} />
                    )}
                  </Pressable>
                );
              })}
            </View>
          )}
        </View>
      )}

      {botName && !provider && (
        <View className="gap-2">
          <Pressable
            testID="add-provider-model-picker"
            accessibilityRole="button"
            accessibilityLabel={`${modelRowTitle}, ${selectedModelId}`}
            accessibilityState={{
              expanded: pickerExpanded,
              disabled: updatingModel || customPickerModels.length <= 1,
            }}
            disabled={updatingModel || customPickerModels.length <= 1}
            onPress={() => setPickerExpanded((current) => !current)}
            style={styles.modelRow}
            className="flex-row items-center gap-3 rounded-grouped bg-surface-card px-4 py-2"
          >
            <View className="min-w-0 flex-1">
              <Text className="text-title text-fg">{modelRowTitle}</Text>
              <Text className="text-label text-fg-muted">{modelRowSubtitle}</Text>
            </View>
            <Text numberOfLines={1} className="font-mono text-body text-fg-muted">
              {selectedModelId}
            </Text>
            {customPickerModels.length > 1 && (
              <Icon accessible={false} name="chevron-expand" size={14} color={colors.fgSubtle} />
            )}
          </Pressable>

          {pickerExpanded && customPickerModels.length > 1 && (
            <View
              testID="add-provider-model-options"
              accessibilityRole="radiogroup"
              accessibilityLabel={modelRowTitle}
              className="overflow-hidden rounded-grouped bg-surface-card"
            >
              {customPickerModels.map((modelId, index) => {
                const selected = modelId === selectedModelId;
                return (
                  <Pressable
                    key={modelId}
                    testID={`add-provider-model-option-${modelId}`}
                    accessibilityRole="radio"
                    accessibilityState={{ checked: selected }}
                    onPress={() => {
                      onChangeModel(modelId);
                      setPickerExpanded(false);
                    }}
                    style={[
                      styles.optionRow,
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
          )}
        </View>
      )}

      <View className="flex-1" />

      <Pressable
        testID="add-provider-done"
        accessibilityRole="button"
        accessibilityLabel="Done"
        onPress={onDone}
        style={styles.doneButton}
        className="w-full items-center justify-center rounded-full bg-accent"
      >
        <Text className="text-title font-semibold text-fg-on-accent">Done</Text>
      </Pressable>
    </View>
  );
}

const styles = StyleSheet.create({
  checkCircle: {
    width: 64,
    height: 64,
  },
  modelRow: {
    minHeight: 60,
  },
  optionRow: {
    minHeight: 52,
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
    paddingHorizontal: 16,
    paddingVertical: 10,
  },
  doneButton: {
    height: 50,
    flexShrink: 0,
  },
});
