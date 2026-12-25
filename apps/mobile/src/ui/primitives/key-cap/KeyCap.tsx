// Terminal keycap (IOSTerminal key bar, decision 0200): a bare monospace glyph on the bar's glass, filled only while a
// modifier is latched or the key is pressed. Fills the slot its row gives it, 44pt tall.
import { useState } from "react";
import { Pressable, Text, View } from "react-native";

import { useThemeColors } from "../../../platform/theme/useThemeColors.ts";
import type { IconName } from "../../foundation/iconName.ts";
import { Icon } from "../icon/Icon.tsx";

interface KeyCapProps {
  /** Keycap glyph (esc, tab, ^C, ...); an icon takes its place when given. */
  readonly label: string;
  readonly icon?: IconName;
  /** Screen-reader label; required when the glyph alone is ambiguous (e.g. "Tab", "Control"). */
  readonly accessibilityLabel?: string;
  /** Latched modifier, or a key whose panel is open. */
  readonly active?: boolean;
  readonly disabled?: boolean;
  readonly onPress?: () => void;
  /** Starts hold-to-repeat; `onPress` does not follow a long press. */
  readonly onLongPress?: () => void;
  readonly onPressOut?: () => void;
  readonly testID?: string;
}

export function KeyCap({
  label,
  icon,
  accessibilityLabel,
  active = false,
  disabled = false,
  onPress,
  onLongPress,
  onPressOut,
  testID,
}: KeyCapProps) {
  const colors = useThemeColors();
  const [pressed, setPressed] = useState(false);
  return (
    <Pressable
      testID={testID}
      accessibilityRole="button"
      accessibilityLabel={accessibilityLabel ?? label}
      accessibilityState={{ disabled, selected: active }}
      disabled={disabled}
      onPress={onPress}
      onLongPress={onLongPress}
      onPressIn={() => setPressed(true)}
      onPressOut={() => {
        setPressed(false);
        onPressOut?.();
      }}
      delayLongPress={350}
      className={`h-[44px] flex-1 items-center justify-center ${disabled ? "opacity-40" : ""}`}
    >
      <View
        className={`h-[34px] w-full max-w-[40px] items-center justify-center rounded-full ${
          active ? "bg-accent-dim" : pressed ? "bg-fill-key-active" : ""
        }`}
      >
        {icon ? (
          <Icon
            accessible={false}
            name={icon}
            size={20}
            color={active ? colors.accent : colors.fg}
          />
        ) : (
          <Text
            numberOfLines={1}
            allowFontScaling={false}
            className={`font-mono text-keycap ${active ? "text-accent" : "text-fg"}`}
          >
            {label}
          </Text>
        )}
      </View>
    </Pressable>
  );
}
