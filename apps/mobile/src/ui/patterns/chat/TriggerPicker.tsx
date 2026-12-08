// Unified trigger candidate picker: shared list for @mentions, /skills, etc. Renders only host-provided options;
// empty state, loading state, and disabled hints are purely presentational.
import type { ReactNode } from "react";
import { Pressable, ScrollView, Text, View } from "react-native";

import { useThemeColors } from "../../../platform/theme/useThemeColors.ts";
import { Icon } from "../../primitives/icon/Icon.tsx";

export interface TriggerPickerOption {
  readonly id: string;
  readonly label: string;
  /** Muted one-line hint shown on the right side of the row. */
  readonly hint?: string;
  readonly disabled?: boolean;
  readonly selected?: boolean;
  /** Optional plain-text note rendered below the row. */
  readonly note?: string;
}

export function TriggerPicker({
  testID,
  title,
  options,
  emptyText,
  loading = false,
  footer,
  onPick,
}: {
  readonly testID: string;
  readonly title?: string;
  readonly options: readonly TriggerPickerOption[];
  readonly emptyText?: string;
  readonly loading?: boolean;
  readonly footer?: ReactNode;
  readonly onPick: (option: TriggerPickerOption) => void;
}) {
  const colors = useThemeColors();
  return (
    <View
      testID={testID}
      accessibilityLabel={title}
      className="mx-gutter max-h-[260px] overflow-hidden rounded-lg border border-line bg-surface-float"
    >
      <ScrollView keyboardShouldPersistTaps="always" contentContainerClassName="gap-[2px] p-[10px]">
        {title !== undefined && <Text className="text-caption text-fg-subtle">{title}</Text>}
        {loading ? (
          <Text testID={`${testID}-loading`} className="text-label text-fg-subtle">
            Loading…
          </Text>
        ) : options.length === 0 ? (
          <Text testID={`${testID}-empty`} className="text-label text-fg-subtle">
            {emptyText ?? ""}
          </Text>
        ) : (
          options.map((option) => (
            <Pressable
              key={option.id}
              testID={`${testID}-option-${option.id}`}
              accessibilityRole="button"
              accessibilityState={{ disabled: option.disabled === true, selected: option.selected }}
              disabled={option.disabled === true}
              onPress={() => onPick(option)}
              className={`min-h-[36px] gap-[2px] rounded-md px-[6px] py-[4px] ${
                option.disabled === true ? "opacity-50" : "active:bg-fill-strong"
              }`}
            >
              <View className="flex-row items-center gap-[8px]">
                <Text className="shrink-0 text-body font-semibold text-fg">{option.label}</Text>
                {option.hint !== undefined && option.hint !== "" && (
                  <Text className="min-w-0 flex-1 text-label text-fg-subtle" numberOfLines={1}>
                    {option.hint}
                  </Text>
                )}
                {option.selected === true && (
                  <Icon name="checkmark" size={14} color={colors.fgSubtle} />
                )}
              </View>
              {option.note !== undefined && (
                <Text className="pl-[2px] text-caption text-fg-subtle">{option.note}</Text>
              )}
            </Pressable>
          ))
        )}
        {footer}
      </ScrollView>
    </View>
  );
}
