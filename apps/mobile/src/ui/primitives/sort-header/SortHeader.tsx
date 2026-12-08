// Sortable column header: a "column label + sort indicator" cell in a table header, clickable as a whole.
// Active sort column => highlighted label + asc/desc arrow; other sortable columns => muted label + bidirectional arrow.
// Sort rules on press belong to the caller; this component only consumes `direction` and `onPress`.
import { Pressable, Text, type Insets } from "react-native";

import { useTypeRamp } from "../../../platform/theme/typeRamp.ts";
import { useThemeColors } from "../../../platform/theme/useThemeColors.ts";
import { verticalHitSlop } from "../../foundation/hitTarget.ts";
import { Icon } from "../icon/Icon.tsx";
import {
  SORT_ARROW_ICON,
  sortDirectionLabel,
  type SortDirection,
} from "../sort-control/sortDirection.ts";

export type SortHeaderSize = "xs" | "sm";

/** Class name, icon size, and type scale step per size (hitSlop pads to 44 using that step's line height). */
const SIZE = {
  xs: { text: "text-caption", icon: 10, step: "caption" },
  sm: { text: "text-label", icon: 11, step: "label" },
} as const satisfies Readonly<
  Record<
    SortHeaderSize,
    { readonly text: string; readonly icon: number; readonly step: "caption" | "label" }
  >
>;

function hitSlopFor(lineHeight: number): Insets {
  return { ...verticalHitSlop(lineHeight), left: 6, right: 6 };
}

interface SortHeaderProps {
  /** Column label (visible copy and screen-reader label; active sort column also announces direction via accessibilityValue). */
  readonly label: string;
  /** Direction when this column is the active sort column; `null` = sortable but not currently sorted by this column. */
  readonly direction: SortDirection | null;
  readonly onPress: () => void;
  readonly testID: string;
  /** xs = caption (dense table headers), sm = label (default). */
  readonly size?: SortHeaderSize;
  readonly align?: "start" | "end";
  /** Layout classes only (width / flex / margin). */
  readonly className?: string;
}

export function SortHeader({
  label,
  direction,
  onPress,
  testID,
  size = "sm",
  align = "start",
  className,
}: SortHeaderProps) {
  const colors = useThemeColors();
  const active = direction !== null;
  const metrics = SIZE[size];
  const hitSlop = hitSlopFor(useTypeRamp()[metrics.step].lineHeight);
  return (
    <Pressable
      testID={testID}
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={{ selected: active }}
      accessibilityValue={direction === null ? undefined : { text: sortDirectionLabel(direction) }}
      hitSlop={hitSlop}
      onPress={onPress}
      className={`flex-row items-center gap-[3px] ${align === "end" ? "justify-end" : ""} ${className ?? ""}`}
    >
      <Text
        numberOfLines={1}
        className={`${metrics.text} font-medium ${active ? "text-fg" : "text-fg-muted"}`}
      >
        {label}
      </Text>
      <Icon
        name={active ? SORT_ARROW_ICON[direction] : "swap-vertical"}
        size={metrics.icon}
        color={active ? colors.fg : colors.fgSubtle}
      />
    </Pressable>
  );
}
