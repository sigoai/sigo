// Sort control: "current sort column + asc/desc arrow" on the right side of a list header.
// Pressing the column label opens the caller's sort sheet to switch columns; pressing the arrow flips direction on the same column. Both targets are independently pressable with separate a11y labels.
import { Pressable, Text, View } from "react-native";

import { useThemeColors } from "../../../platform/theme/useThemeColors.ts";
import { Icon } from "../icon/Icon.tsx";
import { SORT_ARROW_ICON, sortDirectionLabel, type SortDirection } from "./sortDirection.ts";

interface SortControlProps {
  /** Current sort column name (visible copy); screen reader announces "Sort by {label}". */
  readonly label: string;
  readonly direction: SortDirection;
  /** Press label: open sort sheet to switch columns. */
  readonly onPressLabel: () => void;
  /** Press arrow: toggle asc/desc on the current column. */
  readonly onToggleDirection: () => void;
  /** Prefix: label target = `${testID}-trigger`, arrow target = `${testID}-direction`. */
  readonly testID: string;
  /** Layout classes only (margin / flex / width / positioning). */
  readonly className?: string;
}

export function SortControl({
  label,
  direction,
  onPressLabel,
  onToggleDirection,
  testID,
  className,
}: SortControlProps) {
  const colors = useThemeColors();
  return (
    <View className={`shrink-0 flex-row items-center gap-[3px] ${className ?? ""}`}>
      <Pressable
        testID={`${testID}-trigger`}
        accessibilityRole="button"
        accessibilityLabel={`Sort by ${label}`}
        hitSlop={8}
        onPress={onPressLabel}
      >
        <Text numberOfLines={1} className="text-label font-medium text-fg">
          {label}
        </Text>
      </Pressable>
      <Pressable
        testID={`${testID}-direction`}
        accessibilityRole="button"
        accessibilityLabel={sortDirectionLabel(direction)}
        hitSlop={8}
        onPress={onToggleDirection}
      >
        <Icon name={SORT_ARROW_ICON[direction]} size={11} color={colors.fg} />
      </Pressable>
    </View>
  );
}
