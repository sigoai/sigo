import type { ModelSlotTarget } from "@sigo/model-access/contract";
import {
  READINESS_DOT_CLASSES,
  buildDisconnectCopy,
  type ReplacementModelOption,
} from "@sigo/model-access/headless";
import { useState } from "react";
import { Pressable, StyleSheet, Text, View } from "react-native";

import { useThemeColors } from "../../platform/theme/useThemeColors.ts";
import { Icon, Spinner } from "../../ui/index.ts";

export interface AddProviderDisconnectStepProps {
  readonly providerName: string;
  readonly computerName: string;
  readonly affectedBotNames: readonly string[];
  readonly replacementOptions: readonly ReplacementModelOption[];
  readonly selectedTarget: ModelSlotTarget | null;
  readonly disconnecting?: boolean | undefined;
  readonly errorMessage?: string | null | undefined;
  readonly onSelectReplacement: (target: ModelSlotTarget) => void;
  readonly onCancel: () => void;
  readonly onConfirm: () => void;
}

function targetMatchesOption(
  option: ReplacementModelOption,
  target: ModelSlotTarget | null,
): boolean {
  if (!target) return false;
  if (option.target.mode !== target.mode) return false;
  if (target.mode === "subscription_cli") {
    return option.target.cliKind === target.cliKind;
  }
  return option.target.credentialId === target.credentialId;
}

function shortOptionLabel(option: ReplacementModelOption): string {
  const separator = option.label.indexOf(" · ");
  if (option.target.mode === "subscription_cli" && separator > 0) {
    return option.label.slice(0, separator);
  }
  return option.label;
}

/**
 * Step: `disconnect` — names affected Bots, requires choosing a replacement model before enabling
 * destructive confirmation, and deletes the key on the target computer (`IOSAddProvider.dc.html`, Decision 0132).
 */
export function AddProviderDisconnectStep({
  providerName,
  computerName,
  affectedBotNames,
  replacementOptions,
  selectedTarget,
  disconnecting = false,
  errorMessage = null,
  onSelectReplacement,
  onCancel,
  onConfirm,
}: AddProviderDisconnectStepProps) {
  const colors = useThemeColors();
  const [pickerExpanded, setPickerExpanded] = useState(false);

  const copy = buildDisconnectCopy({ providerName, computerName, affectedBotNames });
  const selectedOption =
    replacementOptions.find((option) => targetMatchesOption(option, selectedTarget)) ?? null;
  const needsReplacement = affectedBotNames.length > 0;
  const canConfirm = !disconnecting && (!needsReplacement || selectedOption !== null);

  return (
    <View testID="add-provider-disconnect" className="flex-1 gap-3.5">
      <Text className="px-1 text-body text-fg-muted">{copy.lead}</Text>

      {needsReplacement && (
        <View className="gap-2">
          {replacementOptions.length > 0 ? (
            <>
              <Pressable
                testID="add-provider-replacement-picker"
                accessibilityRole="button"
                accessibilityLabel={
                  selectedOption
                    ? `Switch to, ${selectedOption.label}`
                    : "Switch to, choose a model"
                }
                accessibilityState={{ expanded: pickerExpanded, disabled: disconnecting }}
                disabled={disconnecting}
                onPress={() => setPickerExpanded((current) => !current)}
                style={styles.pickerRow}
                className="flex-row items-center gap-2.5 rounded-grouped bg-surface-card px-4"
              >
                <Text className="flex-1 text-title text-fg-muted">Switch to</Text>
                {selectedOption ? (
                  <View className="flex-row items-center gap-2">
                    <View
                      className={`size-2 shrink-0 rounded-full ${READINESS_DOT_CLASSES[selectedOption.tone]}`}
                    />
                    <Text numberOfLines={1} className="text-title text-fg">
                      {shortOptionLabel(selectedOption)}
                    </Text>
                  </View>
                ) : (
                  <Text className="text-title text-fg-subtle">Choose a model</Text>
                )}
                <Icon accessible={false} name="chevron-expand" size={14} color={colors.fgSubtle} />
              </Pressable>

              {pickerExpanded && (
                <View
                  testID="add-provider-replacement-options"
                  accessibilityRole="radiogroup"
                  accessibilityLabel={copy.selectLabel ?? "Switch to"}
                  className="overflow-hidden rounded-grouped bg-surface-card"
                >
                  {replacementOptions.map((option, index) => {
                    const selected = selectedOption?.key === option.key;
                    return (
                      <Pressable
                        key={option.key}
                        testID={`add-provider-replacement-option-${option.key}`}
                        accessibilityRole="radio"
                        accessibilityState={{ checked: selected }}
                        onPress={() => {
                          onSelectReplacement(option.target);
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
                        <View
                          className={`size-2 shrink-0 rounded-full ${READINESS_DOT_CLASSES[option.tone]}`}
                        />
                        <Text numberOfLines={1} className="min-w-0 flex-1 text-body text-fg">
                          {option.label}
                        </Text>
                        {selected && (
                          <Icon
                            accessible={false}
                            name="checkmark"
                            size={16}
                            color={colors.accent}
                          />
                        )}
                      </Pressable>
                    );
                  })}
                </View>
              )}
            </>
          ) : (
            <View
              testID="add-provider-no-replacement"
              className="rounded-grouped bg-surface-card px-4 py-3.5"
            >
              <Text className="text-body text-fg-muted">
                {`Connect another provider or sign in to a coding plan on ${computerName} before disconnecting.`}
              </Text>
            </View>
          )}
        </View>
      )}

      {errorMessage && (
        <View
          testID="add-provider-disconnect-error"
          accessibilityRole="alert"
          accessibilityLiveRegion="assertive"
          className="-mt-1 flex-row items-start gap-1.5 px-1"
        >
          <View style={styles.errorIconOffset}>
            <Icon accessible={false} name="alert-circle-outline" size={14} color={colors.danger} />
          </View>
          <Text className="flex-1 text-label text-danger">{errorMessage}</Text>
        </View>
      )}

      <View className="flex-1" />

      <Pressable
        testID="add-provider-disconnect-confirm"
        accessibilityRole="button"
        accessibilityLabel={copy.confirmLabel}
        accessibilityState={{ disabled: !canConfirm, busy: disconnecting }}
        disabled={!canConfirm}
        onPress={onConfirm}
        style={styles.button}
        className={`w-full flex-row items-center justify-center gap-2 rounded-full ${canConfirm ? "bg-danger" : "bg-fill-faint"}`}
      >
        {disconnecting && <Spinner tone="neutral" />}
        <Text
          className={`text-title font-semibold ${canConfirm ? "text-fg-on-danger" : "text-fg-disabled"}`}
        >
          {copy.confirmLabel}
        </Text>
      </Pressable>

      <Pressable
        testID="add-provider-disconnect-cancel"
        accessibilityRole="button"
        accessibilityLabel="Cancel"
        accessibilityState={{ disabled: disconnecting }}
        disabled={disconnecting}
        onPress={onCancel}
        style={styles.button}
        className="w-full items-center justify-center rounded-full"
      >
        <Text className="text-title font-semibold text-fg">Cancel</Text>
      </Pressable>
    </View>
  );
}

const styles = StyleSheet.create({
  pickerRow: {
    minHeight: 52,
  },
  optionRow: {
    minHeight: 48,
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
    paddingHorizontal: 16,
  },
  errorIconOffset: {
    marginTop: 2,
  },
  button: {
    height: 50,
    flexShrink: 0,
  },
});
