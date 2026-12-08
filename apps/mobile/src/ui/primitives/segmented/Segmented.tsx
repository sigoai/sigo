// Segmented control -- for mutually exclusive choices (time range, order type, form mode).
// Shared custom JS renderer for iOS and Android: filled active segment + equal-width segments; native SwiftUI segmented control is tracked in SIGO-20.
// Defaults to `radio` accessibility role (container radiogroup, state checked); pass `tab` when switching whole content blocks.
import { Pressable, Text, View } from "react-native";

type Option<Value extends string> = Value | { value: Value; label: string };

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
  /**
   * Per-segment test anchor prefix: attaches `${testID}-${value}` to each segment, plus `-checked-${value}` on the active segment.
   */
  testID?: string;
}

const SEGMENT_HIT_SLOP = { top: 6, bottom: 6 } as const;

const optValue = <Value extends string>(o: Option<Value>): Value =>
  typeof o === "string" ? o : o.value;
const optLabel = <Value extends string>(o: Option<Value>): string =>
  typeof o === "string" ? o : o.label;

export function Segmented<Value extends string>({
  options,
  value,
  onChange,
  small,
  testID,
  className,
  accessibilityRole = "radio",
}: SegmentedProps<Value>) {
  return (
    <View
      accessibilityRole={accessibilityRole === "tab" ? "tablist" : "radiogroup"}
      className={`flex-row gap-0.5 rounded-full bg-fill-regular p-[3px] ${className ?? ""}`}
    >
      {options.map((o) => {
        const val = optValue(o);
        const on = val === value;
        return (
          <Pressable
            key={val}
            testID={testID === undefined ? undefined : `${testID}-${val}`}
            accessibilityRole={accessibilityRole}
            accessibilityState={accessibilityRole === "tab" ? { selected: on } : { checked: on }}
            // Segment height is under 44pt: expand touch target vertically (horizontal edges meet adjacent segments, so do not expand horizontally).
            hitSlop={SEGMENT_HIT_SLOP}
            onPress={() => onChange(val)}
            className={`flex-1 items-center justify-center rounded-full ${small ? "px-1 py-1.5" : "px-1.5 py-2"} ${on ? "bg-fill-chip" : ""}`}
          >
            <Text
              testID={testID === undefined || !on ? undefined : `${testID}-checked-${val}`}
              className={`${small ? "text-label" : "text-body"} ${on ? "font-bold text-fg" : "font-medium text-fg-muted"}`}
            >
              {optLabel(o)}
            </Text>
          </Pressable>
        );
      })}
    </View>
  );
}
