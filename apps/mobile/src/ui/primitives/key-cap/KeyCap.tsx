// Terminal keycap (for IOSTerminal control-mode key bar): key fill, key-active when pressed or latched (e.g. Ctrl held), monospace font.
import { Pressable, Text } from "react-native";

import { hitSlopFor } from "../../foundation/hitTarget.ts";

const KEY_HEIGHT = 36;

interface KeyCapProps {
  /** Keycap glyph (esc, tab, ^C, ...). */
  label: string;
  /** Screen-reader label; required when the glyph alone is ambiguous (e.g. "Tab", "Control"). */
  accessibilityLabel?: string;
  /** Latched state: modifier key is held. */
  active?: boolean;
  disabled?: boolean;
  onPress?: () => void;
  /** Press-and-hold repeat: starts on press in, stops on press out. */
  onPressIn?: () => void;
  onPressOut?: () => void;
  testID?: string;
}

export function KeyCap({
  label,
  accessibilityLabel,
  active = false,
  disabled = false,
  onPress,
  onPressIn,
  onPressOut,
  testID,
}: KeyCapProps) {
  return (
    <Pressable
      testID={testID}
      accessibilityRole="button"
      accessibilityLabel={accessibilityLabel ?? label}
      accessibilityState={{ disabled, selected: active }}
      disabled={disabled}
      onPress={onPress}
      onPressIn={onPressIn}
      onPressOut={onPressOut}
      hitSlop={hitSlopFor(KEY_HEIGHT)}
      className={`h-[36px] min-w-[36px] items-center justify-center rounded-md px-[6px] ${
        active ? "bg-fill-key-active" : "bg-fill-key active:bg-fill-key-active"
      } ${disabled ? "opacity-40" : ""}`}
    >
      <Text className="font-mono text-keycap text-fg">{label}</Text>
    </Pressable>
  );
}
