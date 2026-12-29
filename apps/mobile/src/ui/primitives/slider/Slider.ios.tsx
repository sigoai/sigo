// Slider (iOS): the system's own, by SwiftUI. Android and tests resolve to `Slider.tsx`.
import { Slider as SwiftSlider } from "@expo/ui/swift-ui";
import {
  accessibilityIdentifier,
  frame,
  accessibilityLabel as swiftAccessibilityLabel,
  tint,
} from "@expo/ui/swift-ui/modifiers";

import { useThemeColors } from "../../../platform/theme/useThemeColors.ts";
import { SwiftUIHost } from "../../infra/swift-ui-host/SwiftUIHost.tsx";
import type { SliderProps } from "./Slider.tsx";

export type { SliderProps };

const HEIGHT = 44;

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
  return (
    <SwiftUIHost style={{ width, height: HEIGHT }}>
      {/* No `step`: iOS 26 would draw a mark for each one. */}
      <SwiftSlider
        value={value}
        min={min}
        max={max}
        onValueChange={(next) => {
          const whole = Math.round(next);
          if (whole !== value) onChange(whole);
        }}
        modifiers={[
          tint(colors.fg),
          // Without a frame of its own the slider stands at the top of the host.
          frame({ width, height: HEIGHT }),
          swiftAccessibilityLabel(accessibilityLabel),
          ...(testID === undefined ? [] : [accessibilityIdentifier(testID)]),
        ]}
      />
    </SwiftUIHost>
  );
}
