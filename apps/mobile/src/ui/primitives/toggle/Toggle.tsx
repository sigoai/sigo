// Toggle switch for boolean preference / setting items (Android and tests).
// iOS resolves to `Toggle.ios.tsx`, which renders the native UIKit UISwitch (Liquid Glass 63x28 capsule on iOS 26+, haptics, drag-to-toggle).
// Drawn as Material 3 does (decision 0236): a track of 52 by 32, a check on the thumb when on, a small thumb when off.
// Tap-triggered state A->B uses Reanimated 4 CSS transitions; colors go in style rather than className.
//
// Accessibility: purely graphical control with no child text, so it uses role `switch` + `accessibilityState.checked`,
// with the accessible name supplied by the caller (the setting row's title text and switch are siblings, not auto-associated).
import { useState } from "react";
import { Pressable } from "react-native";
import Animated from "react-native-reanimated";

import { useThemeColors } from "../../../platform/theme/useThemeColors.ts";
import { motionDurations, motionEasings } from "../../foundation/motionTokens.ts";
import { Icon } from "../icon/Icon.tsx";

// All geometry uses numeric style values instead of className scales: NativeWind defaults 1rem = 14px, so `w-10` is 35 rather than 40,
// which would push the thumb past the track if offsets used constants.
const TRACK_WIDTH = 52;
const TRACK_HEIGHT = 32;
const THUMB_ON = 24;
const THUMB_OFF = 16;
/** Thumb size while pressed. */
const THUMB_PRESSED = 28;
const CHECK_SIZE = 16;

export interface ToggleProps {
  on: boolean;
  onChange: (next: boolean) => void;
  /** Accessible name -- required because the control has no child text; otherwise screen readers only announce "switch". */
  accessibilityLabel: string;
  /** Non-interactive: suppresses dispatch, renders semi-transparent, and announces disabled to screen readers. */
  disabled?: boolean;
  testID?: string;
}

export function Toggle({ on, onChange, accessibilityLabel, disabled, testID }: ToggleProps) {
  const colors = useThemeColors();
  const [pressed, setPressed] = useState(false);
  // If disabled becomes true mid-press, onPressOut may not fire, so gate the grown state on !disabled as well.
  const thumbSize = pressed && disabled !== true ? THUMB_PRESSED : on ? THUMB_ON : THUMB_OFF;
  // The thumb's center is half a track height from the end it stands at, whatever its size.
  const thumbCenter = on ? TRACK_WIDTH - TRACK_HEIGHT / 2 : TRACK_HEIGHT / 2;
  const transition = {
    transitionDuration: motionDurations.toggle,
    transitionTimingFunction: motionEasings.toggle,
  };

  return (
    <Pressable
      {...(testID === undefined ? {} : { testID })}
      accessibilityRole="switch"
      accessibilityLabel={accessibilityLabel}
      accessibilityState={{ checked: on, disabled: disabled === true }}
      disabled={disabled}
      // The track is 32 high; hitSlop makes the target 48 without changing what is drawn.
      hitSlop={8}
      onPressIn={() => setPressed(true)}
      onPressOut={() => setPressed(false)}
      onPress={() => onChange(!on)}
      {...(disabled === true ? { className: "opacity-50" } : {})}
    >
      <Animated.View
        className="flex-row items-center rounded-full"
        style={{
          width: TRACK_WIDTH,
          height: TRACK_HEIGHT,
          backgroundColor: on ? colors.fillSwitchOn : colors.fillKeyActive,
          transitionProperty: "backgroundColor",
          ...transition,
        }}
      >
        {/* Thumb testID includes on/off suffix: purely graphical control has no text to assert on. */}
        <Animated.View
          {...(testID === undefined ? {} : { testID: `${testID}-${on ? "on" : "off"}` })}
          className="items-center justify-center rounded-full"
          style={{
            height: thumbSize,
            width: thumbSize,
            backgroundColor: on ? colors.fgOnAccent : colors.fgMuted,
            transform: [{ translateX: thumbCenter - thumbSize / 2 }],
            transitionProperty: ["width", "height", "transform", "backgroundColor"],
            ...transition,
          }}
        >
          {on && (
            <Icon accessible={false} name="checkmark" size={CHECK_SIZE} color={colors.accent} />
          )}
        </Animated.View>
      </Animated.View>
    </Pressable>
  );
}
