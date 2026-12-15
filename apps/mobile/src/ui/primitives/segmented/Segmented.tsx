// Segmented control -- for mutually exclusive choices (time range, order type, form mode).
// Shared custom JS renderer for iOS and Android: filled active segment + equal-width segments; native SwiftUI segmented control is tracked in SIGO-20.
// Defaults to `radio` accessibility role (container radiogroup, state checked); pass `tab` when switching whole content blocks.
import { Pressable, Text, View } from "react-native";

import { useThemeColors } from "../../../platform/theme/useThemeColors.ts";
import type { IconName } from "../../foundation/iconName.ts";
import { Icon } from "../icon/Icon.tsx";

type Option<Value extends string> = Value | { value: Value; label: string; icon?: IconName };

interface SegmentedProps<Value extends string> {
  options: readonly Option<Value>[];
  value: Value;
  onChange: (value: Value) => void;
  /** Compact size (custom JS control; iOS system segmented control has uniform height). */
  small?: boolean;
  /** Layout classes only (margin / flex / width); never override track background, radius, or padding. */
  className?: string;
  /**
   * A11y role, defaults to `radio` (selecting a parameter value: radiogroup + checked);
   * pass `tab` when switching an entire content block below (tablist + selected).
   */
  accessibilityRole?: "radio" | "tab";
  accessibilityLabel?: string;
  /**
   * Per-segment test anchor prefix: attaches `${testID}-${value}` to each segment, plus `-checked-${value}` on the active segment.
   */
  testID?: string;
}

const SMALL_SEGMENT_HIT_SLOP = { top: 6, bottom: 6 } as const;
const REGULAR_SEGMENT_STYLE = { minHeight: 44 } as const;

export function Segmented<Value extends string>({
  options,
  value,
  onChange,
  small,
  testID,
  className,
  accessibilityRole = "radio",
  accessibilityLabel,
}: SegmentedProps<Value>) {
  const colors = useThemeColors();
  return (
    <View
      accessibilityRole={accessibilityRole === "tab" ? "tablist" : "radiogroup"}
      accessibilityLabel={accessibilityLabel}
      className={`flex-row gap-0.5 rounded-full bg-fill-segment p-[3px] ${className ?? ""}`}
    >
      {options.map((option) => {
        const {
          value: val,
          label,
          icon,
        } = typeof option === "string" ? { value: option, label: option } : option;
        const on = val === value;
        return (
          <Pressable
            key={val}
            testID={testID === undefined ? undefined : `${testID}-${val}`}
            accessibilityRole={accessibilityRole}
            accessibilityLabel={label}
            accessibilityState={accessibilityRole === "tab" ? { selected: on } : { checked: on }}
            hitSlop={small ? SMALL_SEGMENT_HIT_SLOP : undefined}
            style={small ? undefined : REGULAR_SEGMENT_STYLE}
            onPress={() => onChange(val)}
            className={`flex-1 flex-row items-center justify-center gap-2 rounded-full ${small ? "px-1 py-1.5" : "px-1.5 py-2"} ${on ? "bg-fill-segment-on" : ""}`}
          >
            {icon && (
              <Icon name={icon} size={small ? 14 : 18} color={on ? colors.fg : colors.fgMuted} />
            )}
            <Text
              testID={testID === undefined || !on ? undefined : `${testID}-checked-${val}`}
              className={`shrink ${small ? "text-label" : "text-body"} ${on ? "font-bold text-fg" : "font-medium text-fg-muted"}`}
            >
              {label}
            </Text>
          </Pressable>
        );
      })}
    </View>
  );
}
