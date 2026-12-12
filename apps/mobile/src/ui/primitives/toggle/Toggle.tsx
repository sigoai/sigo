// Toggle switch for boolean preference / setting items (Android and tests).
// iOS resolves to `Toggle.ios.tsx`, which renders the native UIKit UISwitch (Liquid Glass 63x28 capsule on iOS 26+, haptics, drag-to-toggle).
// On state = fillSwitchOn track + fillSwitchThumb thumb; Off state = fillSwitchOff track + fillSwitchThumb thumb.
// Tap-triggered state A->B uses Reanimated 4 CSS transitions; colors go in style rather than className.
//
// Accessibility: purely graphical control with no child text, so it uses role `switch` + `accessibilityState.checked`,
// with the accessible name supplied by the caller (the setting row's title text and switch are siblings, not auto-associated).
import { useState } from "react";
import { Pressable } from "react-native";
import Animated from "react-native-reanimated";

import { useThemeColors } from "../../../platform/theme/useThemeColors.ts";
import { motionDurations, motionEasings } from "../../foundation/motionTokens.ts";

// All geometry uses numeric style values instead of className scales: NativeWind defaults 1rem = 14px, so `w-10` is 35 rather than 40,
// which would push the thumb past the track if offsets used constants. Thumb offset = inner track width - current thumb width.
const TRACK_WIDTH = 40;
const TRACK_HEIGHT = 24;
const TRACK_PADDING = 2;
const THUMB_SIZE = 20;
/** Thumb width while pressed (switch thumb stretches by roughly 1/3 on press). */
const THUMB_PRESSED_WIDTH = 26;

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
  // If disabled becomes true mid-press, onPressOut may not fire, so gate the stretched state on !disabled as well.
  const thumbWidth = pressed && disabled !== true ? THUMB_PRESSED_WIDTH : THUMB_SIZE;
  // When on, anchored right: stretching expands leftward toward track center; when off, anchored left and expands right.
  const thumbOffset = on ? TRACK_WIDTH - TRACK_PADDING * 2 - thumbWidth : 0;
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
      // Track is 40x24, below the 44pt touch target minimum; pad hitSlop around it without changing visual size.
      hitSlop={10}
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
          padding: TRACK_PADDING,
          backgroundColor: on ? colors.fillSwitchOn : colors.fillSwitchOff,
          transitionProperty: "backgroundColor",
          ...transition,
        }}
      >
        {/* Thumb testID includes on/off suffix: purely graphical control has no text to assert on. */}
        <Animated.View
          {...(testID === undefined ? {} : { testID: `${testID}-${on ? "on" : "off"}` })}
          className="rounded-full"
          style={{
            height: THUMB_SIZE,
            width: thumbWidth,
            backgroundColor: colors.fillSwitchThumb,
            transform: [{ translateX: thumbOffset }],
            transitionProperty: ["width", "transform", "backgroundColor"],
            ...transition,
          }}
        />
      </Animated.View>
    </Pressable>
  );
}
