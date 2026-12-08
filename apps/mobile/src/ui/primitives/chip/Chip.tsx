// Chip button -- on/off states for filters and quick suggestions.
// Three slots: `media` (leading media), `leftIcon` / `rightIcon` (colored by on-state, never caller-chosen).
// A filter pill with a down chevron uses `rightIcon="chevron-down"` instead of a separate FilterChip component.
// `variant`: `filter` (default, compact rounded on/off fill) or `suggestion` (card-surface pill with body text).
import type { ReactNode } from "react";
import { Pressable, Text } from "react-native";

import { useThemeColors } from "../../../platform/theme/useThemeColors.ts";
import { verticalHitSlop } from "../../foundation/hitTarget.ts";
import type { IconName } from "../../foundation/iconName.ts";
import { Icon } from "../icon/Icon.tsx";

type ChipVariant = "filter" | "suggestion";

interface ChipShape {
  /** Outer box classes (radius / vertical padding); horizontal padding varies depending on whether `media` is present. */
  readonly box: string;
  readonly pad: string;
  readonly fill: (active: boolean) => string;
  readonly text: (active: boolean) => string;
}

// Capsule shape; filter height is ~27pt, vertically padded via hitSlop to a 44pt hit target.
const CHIP_HIT_SLOP = verticalHitSlop(27);

const VARIANTS: Record<ChipVariant, ChipShape> = {
  filter: {
    box: "rounded-full py-1.5",
    pad: "px-3",
    fill: (active) => (active ? "bg-fill-strong" : "bg-fill-regular"),
    text: (active) => `text-label font-semibold ${active ? "text-fg" : "text-fg-muted"}`,
  },
  suggestion: {
    box: "rounded-full py-[10px]",
    pad: "px-[14px]",
    fill: () => "bg-surface-card",
    text: () => "text-body font-medium text-fg",
  },
};

interface ChipProps {
  children: ReactNode;
  /** Visual style: filter pill (default) or chat starter suggestion. */
  variant?: ChipVariant;
  on?: boolean;
  onPress?: () => void;
  testID?: string;
  /** Leading media; narrows left padding and aligns inline with text. */
  media?: ReactNode;
  /** Small icon before the label. */
  leftIcon?: IconName;
  /** Small icon after the label (e.g. down chevron for dropdown filters). */
  rightIcon?: IconName;
  /** Dimmed and non-interactive. */
  disabled?: boolean;
  /** Expands equally in a flex row with centered text; defaults to content width. */
  fill?: boolean;
  /**
   * Accessibility role: defaults to `button` (reports `selected` state); pass `checkbox` for toggle chips so `on` reports as `checked`.
   */
  role?: "button" | "checkbox";
  /** Accessibility label; required when visible text shows the current value rather than the axis name, paired with `accessibilityValue`. */
  accessibilityLabel?: string;
  /** Accessibility value (current value for dropdown filters). */
  accessibilityValue?: { readonly text: string };
}

export function Chip({
  children,
  variant = "filter",
  on,
  onPress,
  testID,
  media,
  leftIcon,
  rightIcon,
  disabled,
  fill,
  role = "button",
  accessibilityLabel,
  accessibilityValue,
}: ChipProps) {
  const colors = useThemeColors();
  const active = on === true;
  const iconColor = active ? colors.fg : colors.fgSubtle;
  const look = VARIANTS[variant];
  const shape = media === undefined ? `gap-1 ${look.pad}` : "gap-1.5 pl-1.5 pr-3";
  return (
    <Pressable
      onPress={onPress}
      testID={testID}
      disabled={disabled}
      hitSlop={CHIP_HIT_SLOP}
      accessibilityRole={role}
      accessibilityLabel={accessibilityLabel}
      accessibilityValue={accessibilityValue}
      accessibilityState={
        role === "checkbox"
          ? { checked: active, disabled: disabled === true }
          : { selected: active, disabled: disabled === true }
      }
      className={`flex-row items-center ${look.box} ${fill === true ? "flex-1 justify-center" : "self-start"} ${shape} ${look.fill(active)} ${disabled === true ? "opacity-40" : ""}`}
    >
      {media}
      {leftIcon === undefined ? null : (
        <Icon accessible={false} name={leftIcon} size={12} color={iconColor} />
      )}
      <Text className={look.text(active)}>{children}</Text>
      {rightIcon === undefined ? null : (
        <Icon accessible={false} name={rightIcon} size={12} color={iconColor} />
      )}
    </Pressable>
  );
}
