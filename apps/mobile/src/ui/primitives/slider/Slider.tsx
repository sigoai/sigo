// Slider for a number with a small range (Android and tests), drawn as Material 3 does: a thick rail and a bar for a knob.
// iOS resolves to `Slider.ios.tsx`, the system's own slider.
import { useState } from "react";
import { View, type AccessibilityActionEvent, type GestureResponderEvent } from "react-native";

import { useThemeColors } from "../../../platform/theme/useThemeColors.ts";

const HEIGHT = 48;
const RAIL_HEIGHT = 16;
const KNOB_WIDTH = 4;
const KNOB_HEIGHT = 40;
/** The rail stops this far from the knob, on both sides. */
const KNOB_GAP = 5;

export interface SliderProps {
  readonly value: number;
  readonly min: number;
  readonly max: number;
  /** Called with whole numbers, and only when the number changes. */
  readonly onChange: (next: number) => void;
  readonly accessibilityLabel: string;
  readonly width?: number;
  readonly testID?: string;
}

const STEP_ACTIONS = [{ name: "increment" }, { name: "decrement" }];

export function Slider({
  value,
  min,
  max,
  onChange,
  accessibilityLabel,
  width = 150,
  testID,
}: SliderProps) {
  const colors = useThemeColors();
  const [dragged, setDragged] = useState<number>();
  const share = dragged ?? (Math.min(max, Math.max(min, value)) - min) / (max - min);
  const knob = share * (width - KNOB_WIDTH);

  function change(next: number) {
    const whole = Math.min(max, Math.max(min, Math.round(next)));
    if (whole !== value) onChange(whole);
  }

  function follow({ nativeEvent }: GestureResponderEvent) {
    const next = Math.min(1, Math.max(0, nativeEvent.locationX / width));
    setDragged(next);
    change(min + next * (max - min));
  }

  function step({ nativeEvent }: AccessibilityActionEvent) {
    change(value + (nativeEvent.actionName === "increment" ? 1 : -1));
  }

  return (
    <View
      {...(testID !== undefined && { testID })}
      accessible
      accessibilityRole="adjustable"
      accessibilityLabel={accessibilityLabel}
      accessibilityValue={{ min, max, now: value }}
      accessibilityActions={STEP_ACTIONS}
      onAccessibilityAction={step}
      onStartShouldSetResponder={() => true}
      onMoveShouldSetResponder={() => true}
      // The page scrolls up and down; a drag that began here stays here.
      onResponderTerminationRequest={() => false}
      onResponderGrant={follow}
      onResponderMove={follow}
      onResponderRelease={() => setDragged(undefined)}
      onResponderTerminate={() => setDragged(undefined)}
      className="justify-center"
      style={{ width, height: HEIGHT }}
    >
      {/* `locationX` is measured from the view that is touched, so the drawing takes no touches. */}
      <View pointerEvents="none" className="flex-row items-center" style={{ height: KNOB_HEIGHT }}>
        <View
          className="rounded-full"
          style={{
            width: Math.max(0, knob - KNOB_GAP),
            height: RAIL_HEIGHT,
            backgroundColor: colors.accent,
          }}
        />
        <View
          className="absolute rounded-full"
          style={{
            left: knob,
            width: KNOB_WIDTH,
            height: KNOB_HEIGHT,
            backgroundColor: colors.accent,
          }}
        />
        <View
          className="absolute right-0 rounded-full"
          style={{
            width: Math.max(0, width - knob - KNOB_WIDTH - KNOB_GAP),
            height: RAIL_HEIGHT,
            backgroundColor: colors.fillStrong,
          }}
        />
      </View>
    </View>
  );
}
