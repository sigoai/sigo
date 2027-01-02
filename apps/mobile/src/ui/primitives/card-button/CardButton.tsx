// In-card action button: fill-2 background, 700 weight, muted text color; `tone="destructive"` renders in danger color.
// Two `size` options: md = full-width bottom action row (split evenly inside a flex-row container); sm = small card-header button.
import { Text } from "react-native";

import type { ThemePalette } from "../../../platform/theme/palette.ts";
import { useThemeColors } from "../../../platform/theme/useThemeColors.ts";
import { BUTTON_SIZE_HEIGHT } from "../../foundation/buttonSize.ts";
import { verticalHitSlop } from "../../foundation/hitTarget.ts";
import type { IconName } from "../../foundation/iconName.ts";
import { capsuleShape } from "../../foundation/radius.ts";
import { Icon } from "../icon/Icon.tsx";
import { Press } from "../press/Press.tsx";
import { OnFillSpinner } from "../spinner/Spinner.tsx";

export type CardButtonSize = "md" | "sm";
/** Omitted = muted text color; `destructive` = delete / terminate actions. */
export type CardButtonTone = "destructive";

interface CardButtonProps {
  /** Visible label; include in-flight progress text directly. */
  readonly label: string;
  /** Leading 16px icon before label; color follows tone. */
  readonly icon?: IconName;
  readonly onPress: () => void;
  readonly size?: CardButtonSize;
  readonly tone?: CardButtonTone;
  readonly disabled?: boolean;
  /** Async action in flight: shows spinner before label, disables presses, reports busy to screen readers. */
  readonly loading?: boolean;
  readonly testID?: string;
  /** Pass only when the screen reader label differs from the visible label. */
  readonly accessibilityLabel?: string;
}

const SIZE_BOX: Record<CardButtonSize, string> = {
  md: "flex-1",
  sm: "px-[12px]",
};
const SHAPE = capsuleShape(BUTTON_SIZE_HEIGHT.regular);
const HIT_SLOP = verticalHitSlop(SHAPE.height);

interface Foreground {
  readonly text: string;
  readonly spinner: keyof ThemePalette;
}
const DEFAULT_FOREGROUND: Foreground = {
  text: "text-fg-muted",
  spinner: "fgMuted",
};
const TONE_FOREGROUND: Record<CardButtonTone, Foreground> = {
  destructive: { text: "text-danger", spinner: "danger" },
};

export function CardButton({
  label,
  icon,
  onPress,
  size = "md",
  tone,
  disabled = false,
  loading = false,
  testID,
  accessibilityLabel,
}: CardButtonProps) {
  const colors = useThemeColors();
  const dimmed = disabled && !loading;
  const inert = disabled || loading;
  const foreground = tone === undefined ? DEFAULT_FOREGROUND : TONE_FOREGROUND[tone];
  const iconColor = dimmed
    ? colors.fgDisabled
    : tone === "destructive"
      ? colors.danger
      : colors.fgMuted;

  return (
    <Press
      testID={testID}
      accessibilityRole="button"
      accessibilityLabel={accessibilityLabel}
      accessibilityState={{ disabled: inert, busy: loading }}
      onPress={onPress}
      disabled={inert}
      className={`flex-row items-center justify-center gap-[6px] bg-fill-regular ${SIZE_BOX[size]}`}
      hitSlop={HIT_SLOP}
      style={SHAPE}
    >
      {loading ? <OnFillSpinner foreground={foreground.spinner} /> : null}
      {icon !== undefined && !loading ? (
        <Icon accessible={false} name={icon} size={16} color={iconColor} />
      ) : null}
      <Text
        className={`text-body font-bold ${dimmed ? "text-fg-disabled" : foreground.text}`}
        numberOfLines={1}
      >
        {label}
      </Text>
    </Press>
  );
}
