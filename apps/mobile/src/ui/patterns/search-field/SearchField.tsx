// Canonical SearchField implementation. Mirrors boxed inputs: outer metrics and slot layout live here, while the input itself is `Input`.
//
// Why search is a separate primitive rather than a boxed-field variant: a boxed field's floating label occupies the input area
// and conflicts with the "leading magnifying glass + live filtering" search pattern.
//
// Narrower contract than boxed fields:
//   - `placeholder` also serves as the accessibility label (no visible label), so callers do not repeat the string;
//   - the clear button calls `onChangeText("")` directly without an `onClear` prop;
//   - `autoCorrect` and `accessibilityRole="search"` are fixed internally.
import type { ReactNode } from "react";
import { Pressable, View, type TextInputProps } from "react-native";

import { iosMetrics } from "../../../platform/theme/shape.generated.ts";
import { useThemeColors } from "../../../platform/theme/useThemeColors.ts";
import { capsuleShape } from "../../foundation/radius.ts";
import { Icon } from "../../primitives/icon/Icon.tsx";
import { Input } from "../../primitives/input/Input.tsx";

// 44pt search box: capsule shape with height and radius from the same metric.
const SEARCH_BOX_SHAPE = capsuleShape(iosMetrics["search-field"]);

export interface SearchFieldProps {
  value: string;
  onChangeText: (text: string) => void;
  /** Placeholder text; also used as the accessibility label. */
  placeholder: string;
  /** Container classes passed through (flex sizing / outer margins). */
  className?: string;
  /** testID for the underlying input. */
  testID?: string;
  /** testID for the clear button. */
  clearTestID?: string;
  /** Defaults to "none". */
  autoCapitalize?: TextInputProps["autoCapitalize"];
  returnKeyType?: TextInputProps["returnKeyType"];
  onSubmitEditing?: () => void;
  /** Optional trailing element inside the box; the caller controls visibility, and this component handles placement. */
  trailing?: ReactNode;
  /** Focus and open keyboard on mount; leave off for persistent list-header search fields. */
  autoFocus?: boolean;
}

export function SearchField({
  value,
  onChangeText,
  placeholder,
  className,
  testID,
  clearTestID,
  autoCapitalize = "none",
  returnKeyType,
  onSubmitEditing,
  trailing,
  autoFocus,
}: SearchFieldProps) {
  const colors = useThemeColors();

  // Keep gap and padding constant: showing the clear button should only shrink the input width, not shift the icon or text horizontally.
  const box = ["flex-row items-center gap-[9px] bg-fill-regular px-[13px]", className]
    .filter(Boolean)
    .join(" ");

  return (
    <View className={box} style={SEARCH_BOX_SHAPE}>
      <Icon accessible={false} name="search" size={17} color={colors.fgSubtle} />
      <Input
        {...(testID === undefined ? {} : { testID })}
        accessibilityRole="search"
        accessibilityLabel={placeholder}
        value={value}
        onChangeText={onChangeText}
        placeholder={placeholder}
        autoCapitalize={autoCapitalize}
        autoCorrect={false}
        {...(returnKeyType === undefined ? {} : { returnKeyType })}
        {...(onSubmitEditing === undefined ? {} : { onSubmitEditing })}
        {...(autoFocus === true ? { autoFocus } : {})}
        className="min-w-0 flex-1 p-0 text-title text-fg"
      />
      {value.length > 0 && (
        <Pressable
          {...(clearTestID === undefined ? {} : { testID: clearTestID })}
          accessibilityRole="button"
          accessibilityLabel="Clear search"
          hitSlop={8}
          onPress={() => onChangeText("")}
        >
          <Icon accessible={false} name="close" size={15} color={colors.fgSubtle} />
        </Pressable>
      )}
      {trailing}
    </View>
  );
}
